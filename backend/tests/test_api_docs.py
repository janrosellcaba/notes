"""Public API guide for agents and the OpenAPI auth hint."""

import re

from httpx import AsyncClient


async def test_guide_is_public_markdown(client: tuple[object, AsyncClient]) -> None:
    _app, http = client
    for path in ("/api/docs", "/llms.txt"):
        response = await http.get(path)
        assert response.status_code == 200, path
        assert response.headers["content-type"].startswith("text/markdown")
        assert "Authorization: Bearer" in response.text


async def test_guide_only_names_real_endpoints(client: tuple[object, AsyncClient]) -> None:
    _app, http = client
    guide = (await http.get("/api/docs")).text
    schema = (await http.get("/openapi.json")).json()
    templates = [re.compile("^" + re.sub(r"\{[^}]+\}", "[^/]+", path) + "$") for path in schema["paths"]]
    mentioned = set(re.findall(r"(?:GET|POST|PATCH|DELETE) (/api/[^\s?`]+)", guide))
    assert mentioned
    for path in mentioned:
        assert any(template.match(path) for template in templates), path


async def test_openapi_advertises_bearer_auth(client: tuple[object, AsyncClient]) -> None:
    _app, http = client
    schema = (await http.get("/openapi.json")).json()
    assert schema["components"]["securitySchemes"]["bearerAuth"]["scheme"] == "bearer"
    assert schema["security"] == [{"bearerAuth": []}]


async def test_swagger_ui_may_load_its_assets(client: tuple[object, AsyncClient]) -> None:
    _app, http = client
    docs = await http.get("/docs")
    assert docs.status_code == 200
    assert "cdn.jsdelivr.net" in docs.headers["content-security-policy"]
    api = await http.get("/api/health")
    assert "cdn.jsdelivr.net" not in api.headers["content-security-policy"]
