"""The WayLane panel owner, not the MCP credential, decides the exact saved edit."""

import logging
import time
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from app.db import AsyncSession, get_db
from app.management_mcp.adapters.approvals import SqlReviewedEditor, SqlReviews
from app.management_mcp.application.approvals import make_decision
from app.management_mcp.domain.approvals import Decision, ReviewConflict, identity_tag
from app.models.admin import AdminDetails
from app.utils.responses import prevent_credential_caching
from config import auth_settings

from .authentication import get_current_session

router = APIRouter(prefix="/api/management-approvals", tags=["Management approvals"],
                   dependencies=[Depends(prevent_credential_caching)])
capabilities = APIRouter(prefix="/api/management-capabilities", tags=["Management approvals"],
                         dependencies=[Depends(prevent_credential_caching)])
logger = logging.getLogger("waylane.management_mcp.approval")


async def require_review_owner(admin: AdminDetails = Depends(get_current_session)) -> AdminDetails:
    if not admin.is_owner:
        raise HTTPException(403, "Panel owner required")
    return admin


@capabilities.get("")
async def review_capability(request: Request, _: AdminDetails = Depends(require_review_owner)):
    return {"proposal_review": bool(getattr(request.app.state, "management_review_enabled", False))}


async def require_panel_origin(request: Request, x_waylane_approval: str = Header(default="")) -> None:
    origin = request.headers.get("origin", "")
    trusted = {f"{request.url.scheme}://{request.url.netloc}", auth_settings.passkey_origin.rstrip("/")}
    if not origin or origin not in trusted or request.headers.get("sec-fetch-site") == "cross-site":
        raise HTTPException(403, "Use the panel origin for approvals")
    if x_waylane_approval != "confirm":
        raise HTTPException(403, "Explicit approval header required")


class ReviewDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Decision
    fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$", min_length=64, max_length=64)


@router.get("")
async def list_reviews(db: AsyncSession = Depends(get_db), _: AdminDetails = Depends(require_review_owner)):
    now = int(time.time())
    store = SqlReviews(db)
    listed = await store.list(now)
    capacity = await store.owner_capacities(listed, now)
    return {
        "items": [receipt.view(now) for receipt in listed],
        "capacity": [config.owner_view() for config in capacity],
    }


@router.get("/{proposal_id}")
async def view_review(proposal_id: UUID, db: AsyncSession = Depends(get_db),
                      _: AdminDetails = Depends(require_review_owner)):
    receipt = await SqlReviews(db).get(proposal_id)
    if receipt is None:
        raise HTTPException(404, "Proposal not found")
    return receipt.view(int(time.time()))


@router.post("/{proposal_id}/decision", dependencies=[Depends(require_panel_origin)])
async def decide_review(proposal_id: UUID, body: ReviewDecision, db: AsyncSession = Depends(get_db),
                        admin: AdminDetails = Depends(require_review_owner)):
    operator = identity_tag("operator", str(admin.id), admin.username)
    try:
        receipt = await make_decision(SqlReviews(db), SqlReviewedEditor(db), proposal_id, body.fingerprint,
                                      body.decision, operator, lambda: int(time.time()))
    except ReviewConflict:
        logger.info("MCP approval id=%s operator=%s outcome=conflict", proposal_id, operator)
        raise HTTPException(409, "Proposal changed or was already decided; read its receipt") from None
    if receipt is None:
        raise HTTPException(404, "Proposal not found")
    await db.commit()
    logger.info("MCP approval id=%s operator=%s config=%s revision=%s decision=%s outcome=%s",
                proposal_id, operator, receipt.review.config_id, receipt.review.revision, body.decision, receipt.state)
    return receipt.view(int(time.time()))
