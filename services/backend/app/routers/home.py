import re
from pathlib import Path

from fastapi import APIRouter, status
from fastapi.responses import HTMLResponse, JSONResponse

from app.templates import render_template
from config import dashboard_settings, template_settings

DASHBOARD_ROUTE = dashboard_settings.path.rstrip("/")
router = APIRouter()


@router.get("/", response_class=HTMLResponse)
async def base():
    return render_template(template_settings.home_page_template)


@router.get("/health", response_model=dict, status_code=status.HTTP_200_OK)
async def health():
    return {"status": "ok"}


BUILD_REVISION_FILE = Path(__file__).resolve().parents[2] / ".waylane-build-revision"


def _build_revision() -> str | None:
    try:
        with BUILD_REVISION_FILE.open("rb") as source:
            revision = source.read(42).removesuffix(b"\n")
    except OSError:
        return None
    return revision.decode("ascii") if re.fullmatch(rb"[0-9a-f]{40}", revision) else None


@router.get("/api/build-info", include_in_schema=False)
def build_info() -> JSONResponse:
    return JSONResponse(
        {"component": "backend", "revision": _build_revision()},
        headers={"Cache-Control": "no-store"},
    )
