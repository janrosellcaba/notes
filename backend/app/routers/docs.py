"""Public, agent-friendly API guide. Holds no data and needs no auth."""

from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import PlainTextResponse

GUIDE_PATH = Path(__file__).resolve().parent.parent / "agent_guide.md"
GUIDE_MEDIA_TYPE = "text/markdown; charset=utf-8"

router = APIRouter(tags=["docs"])


def _guide() -> PlainTextResponse:
    return PlainTextResponse(GUIDE_PATH.read_text(encoding="utf-8"), media_type=GUIDE_MEDIA_TYPE)


@router.get("/api/docs", response_class=PlainTextResponse, summary="API guide for agents (Markdown)")
async def api_guide() -> PlainTextResponse:
    return _guide()


@router.get("/llms.txt", response_class=PlainTextResponse, include_in_schema=False)
async def llms_txt() -> PlainTextResponse:
    return _guide()
