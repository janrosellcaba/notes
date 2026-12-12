"""Application factory. Uvicorn loads ``app`` lazily so imports stay side-effect free."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from uuid import uuid4

import httpx

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException
from starlette.types import Scope

from app.config import Settings, validate_startup
from app.db import Database
from app.errors import register_exception_handlers
from app.routers import auth, backup, calendar, capture, contexts, docs, health, home, integrations, items, projects, search, summary
from app.routers import settings as settings_router
from app.routers.auth import ensure_admin_user
from app.services.items import purge_expired_trash
from app.security import (
    LoginRateLimiter,
    apply_docs_security_headers,
    apply_security_headers,
    origin_is_allowed,
    resolve_password_hash,
)

STATIC_DIR = Path("/app/static")
NO_CACHE_NAMES = frozenset({"sw.js", "registerSW.js", "manifest.webmanifest", "index.html"})
IMMUTABLE_CACHE = "public, max-age=31536000, immutable"


class SPAStaticFiles(StaticFiles):
    """Serve the built SPA. Unknown GET paths fall back to index.html, never /api."""

    async def get_response(self, path: str, scope: Scope):
        try:
            response = await super().get_response(path, scope)
            served = path
        except HTTPException as exc:
            if exc.status_code != 404 or path == "api" or path.startswith("api/"):
                raise
            response = await super().get_response("index.html", scope)
            served = "index.html"
        name = served.rsplit("/", 1)[-1]
        if served in {"", "."} or name in NO_CACHE_NAMES:
            response.headers["Cache-Control"] = "no-cache"
        elif served.startswith("assets/"):
            response.headers["Cache-Control"] = IMMUTABLE_CACHE
        return response


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings: Settings = app.state.settings
    app.state.password_hash = resolve_password_hash(settings)
    database = Database(settings.database_path, settings.user_timezone)
    await database.connect()
    app.state.db = database
    await ensure_admin_user(database, settings.admin_username.strip(), app.state.password_hash)
    from app import tenancy

    admin = await database.fetchone(
        "SELECT id FROM users WHERE username = ?",
        (settings.admin_username.strip(),),
    )
    if admin is not None:
        await tenancy.claim_unowned(database, str(admin["id"]))
        await tenancy.ensure_user_contexts(database, str(admin["id"]))
    await tenancy.purge_legacy_shared_demo(database)
    await purge_expired_trash(database)
    app.state.http = httpx.AsyncClient(timeout=httpx.Timeout(15.0))
    background: asyncio.Task | None = None
    if settings.telegram_ready:
        from app.services import telegram

        background = asyncio.create_task(telegram.run(app))
    try:
        yield
    finally:
        if background is not None:
            background.cancel()
            with suppress(asyncio.CancelledError):
                await background
        await app.state.http.aclose()
        await database.close()


async def security_middleware(request: Request, call_next):
    request.state.request_id = uuid4().hex
    settings: Settings = request.app.state.settings
    if origin_is_allowed(request.method, request.headers.get("origin"), settings.allowed_origin_list):
        response = await call_next(request)
    else:
        response = JSONResponse(
            status_code=403,
            content={"detail": "Origin is not allowed", "code": "bad_origin"},
        )
    response.headers["X-Request-ID"] = request.state.request_id
    if request.url.path == "/docs":
        apply_docs_security_headers(response)
    else:
        apply_security_headers(response)
    return response


API_DESCRIPTION = (
    "Personal tasks and notes. Authenticate with `Authorization: Bearer <API_TOKEN>`. "
    "A short Markdown guide with recipes lives at `/api/docs` (also `/llms.txt`)."
)


def _install_openapi(app: FastAPI) -> None:
    """Advertise Bearer auth so clients and Swagger UI know how to call the API."""
    default_openapi = app.openapi

    def openapi() -> dict:
        if app.openapi_schema is not None:
            return app.openapi_schema
        schema = default_openapi()
        schema.setdefault("components", {}).setdefault("securitySchemes", {})["bearerAuth"] = {
            "type": "http",
            "scheme": "bearer",
            "description": "The API_TOKEN configured on the server.",
        }
        schema["security"] = [{"bearerAuth": []}]
        app.openapi_schema = schema
        return schema

    app.openapi = openapi  # type: ignore[method-assign]


def create_app(settings: Settings | None = None) -> FastAPI:
    resolved = settings if settings is not None else Settings()
    validate_startup(resolved)
    app = FastAPI(title="Notes", description=API_DESCRIPTION, redoc_url=None, lifespan=lifespan)
    _install_openapi(app)
    app.state.settings = resolved
    app.state.rate_limiter = LoginRateLimiter()
    register_exception_handlers(app)
    app.middleware("http")(security_middleware)
    app.include_router(health.router)
    app.include_router(docs.router)
    app.include_router(auth.router)
    app.include_router(contexts.router)
    app.include_router(projects.router)
    app.include_router(items.router)
    app.include_router(search.router)
    app.include_router(home.router)
    app.include_router(settings_router.router)
    app.include_router(backup.router)
    app.include_router(integrations.router)
    app.include_router(calendar.router)
    app.include_router(capture.router)
    app.include_router(summary.router)
    if STATIC_DIR.is_dir():
        app.mount("/", SPAStaticFiles(directory=STATIC_DIR, html=True), name="spa")
    return app


def __getattr__(name: str) -> FastAPI:
    if name == "app":
        application = create_app()
        globals()["app"] = application
        return application
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
