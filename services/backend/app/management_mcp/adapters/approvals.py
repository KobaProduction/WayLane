"""One SQL transaction for the operator's decision, saved revision and history receipt."""

import logging
from collections.abc import Callable
from uuid import UUID, uuid4

from sqlalchemy import case, func, insert, select, update

from app.core_configs_catalog.domain import SavedConfigurationError
from app.core_editor_draft import application as drafts
from app.core_editor_draft.adapters import CatalogDraftReader, CatalogDraftWriter
from app.core_editor_draft.domain import DraftConflict
from app.db.base import begin_immediate_if_sqlite
from app.db.models import blazecore_saved_configs, management_mcp_proposals as proposals

from ..domain.access import Principal, ToolRejected
from ..domain.approvals import (
    ACTIVE_REVIEW_LIMIT,
    RETAINED_ACTOR_LIMIT,
    RETAINED_CONFIG_LIMIT,
    Receipt,
    Review,
    ReviewCapacity,
    ReviewConflict,
    State,
    identity_tag,
)
from ..domain.changes import GraceChange, GraceValue
from .changes import SqlChangePreview, grace_draft

logger = logging.getLogger("waylane.management_mcp.stage")


def _receipt(row) -> Receipt:
    review = Review(UUID(row["proposal_id"]), row["actor"], UUID(row["config_id"]), row["revision"],
                    GraceValue(row["before_mode"], row["before_seconds"]),
                    GraceValue(row["after_mode"], row["after_seconds"]), row["expires"])
    if not review.matches(row["fingerprint"]):
        raise ReviewConflict("Stored review integrity does not match")
    return Receipt(review, row["state"], row["applied_revision"])


class SqlReviews:
    def __init__(self, db):
        self.db = db

    async def offer(self, review: Review, clock: Callable[[], int]) -> Receipt:
        # One source row serializes duplicate/cap checks across all workers and both DB engines.
        await begin_immediate_if_sqlite(self.db)
        source = blazecore_saved_configs
        revision = await self.db.scalar(select(source.c.revision).where(
            source.c.id == str(review.config_id),
        ).with_for_update())
        now = clock()
        if revision != review.revision or review.expires <= now:
            raise ToolRejected("stage_conflict")
        existing = await self._exact_pending(review, now)
        if existing is None:
            await self._enforce_capacity(review, now)
            await self._insert(review)
        await self.db.commit()
        return existing if existing is not None else Receipt(review, "pending")

    async def _exact_pending(self, review: Review, now: int) -> Receipt | None:
        c = proposals.c
        query = select(proposals).where(
            c.config_id == str(review.config_id), c.actor == review.actor, c.revision == review.revision,
            c.before_mode == review.current.mode, c.before_seconds == review.current.seconds,
            c.after_mode == review.proposed.mode, c.after_seconds == review.proposed.seconds,
            c.state == "pending", c.expires > now,
        ).order_by(c.expires.desc(), c.proposal_id).limit(1)
        row = (await self.db.execute(query)).mappings().one_or_none()
        return _receipt(row) if row is not None else None

    async def _enforce_capacity(self, review: Review, now: int) -> None:
        c = proposals.c
        fresh = _pending_review(now)
        query = select(func.count(), func.sum(case((c.actor == review.actor, 1), else_=0)),
                       func.sum(case((fresh, 1), else_=0))).where(c.config_id == str(review.config_id))
        retained, per_actor, active = (await self.db.execute(query)).one()
        if (
            retained >= RETAINED_CONFIG_LIMIT
            or (per_actor or 0) >= RETAINED_ACTOR_LIMIT
            or (active or 0) >= ACTIVE_REVIEW_LIMIT
        ):
            raise ToolRejected("not_available")

    async def _insert(self, review: Review) -> None:
        await self.db.execute(insert(proposals).values(
            proposal_id=str(review.id), actor=review.actor, config_id=str(review.config_id), revision=review.revision,
            before_mode=review.current.mode, before_seconds=review.current.seconds,
            after_mode=review.proposed.mode, after_seconds=review.proposed.seconds,
            fingerprint=review.fingerprint(), expires=review.expires, state="pending",
        ))

    async def get(self, proposal_id: UUID) -> Receipt | None:
        row = (await self.db.execute(_for_id(proposal_id))).mappings().one_or_none()
        return _receipt(row) if row is not None else None

    async def list(self, now: int) -> list[Receipt]:
        actionable = _pending_review(now)
        query = select(proposals).order_by(case((actionable, 0), else_=1), proposals.c.expires.desc(),
                                           proposals.c.proposal_id).limit(50)
        return [_receipt(row) for row in (await self.db.execute(query)).mappings()]

    async def owner_capacities(self, listed: list[Receipt], now: int) -> list[ReviewCapacity]:
        ids = sorted({str(entry.review.config_id) for entry in listed})
        if not ids:
            return []
        c = proposals.c
        query = select(c.config_id, func.count(), func.sum(case((_pending_review(now), 1), else_=0))).where(
            c.config_id.in_(ids)
        ).group_by(c.config_id).order_by(c.config_id)
        return [
            ReviewCapacity(UUID(config_id), active or 0, retained)
            for config_id, retained, active in await self.db.execute(query)
        ]

    async def lock(self, proposal_id: UUID) -> Receipt | None:
        await begin_immediate_if_sqlite(self.db)
        row = (await self.db.execute(_for_id(proposal_id).with_for_update())).mappings().one_or_none()
        return _receipt(row) if row is not None else None

    async def finish(self, review: Review, state: State, operator: str,
                     now: int, revision: int | None = None) -> None:
        result = await self.db.execute(update(proposals).where(
            proposals.c.proposal_id == str(review.id), proposals.c.state == "pending",
            proposals.c.fingerprint == review.fingerprint(),
        ).values(state=state, operator=operator, decided_at=now, applied_revision=revision))
        if result.rowcount != 1:
            raise ReviewConflict("Review changed or was already decided")


def _pending_review(now: int):
    return (proposals.c.state == "pending") & (proposals.c.expires > now)


def _for_id(proposal_id: UUID):
    return select(proposals).where(proposals.c.proposal_id == str(proposal_id))


class SqlReviewedEditor:
    def __init__(self, db):
        self.db = db

    async def save(self, review: Review) -> int | None:
        seconds = review.proposed.seconds if review.proposed.mode == "explicit" else None
        change = GraceChange(review.config_id, review.revision, seconds)
        try:
            if await SqlChangePreview(self.db).grace(change) != (review.current, review.proposed):
                return None
        except ValueError:
            return None
        try:
            async with self.db.begin_nested():
                result = await drafts.save(CatalogDraftReader(self.db), CatalogDraftWriter(self.db, commit=False),
                                           grace_draft(change))
                if result["revision"] != review.revision + 1:
                    raise DraftConflict("Expected exactly one saved version")
        except (DraftConflict, SavedConfigurationError):
            return None
        return result["revision"]


async def persist_grace_proposal(db, actor: Principal, result: dict, clock: Callable[[], int]) -> dict:
    if not result["changed"]:
        return result
    review = Review(
        uuid4(), identity_tag("mcp", actor.issuer, actor.subject, actor.client_id),
        UUID(result["config_id"]), result["expected_revision"], GraceValue(**result["current"]),
        GraceValue(**result["proposed"]), result["expires_at_unix"],
    )
    receipt = await SqlReviews(db).offer(review, clock)
    logger.info("MCP stage id=%s actor=%s config=%s revision=%s outcome=pending",
                receipt.review.id, review.actor, review.config_id, review.revision)
    return {**result, **receipt.view(clock()), "panel_route": "/#/nodes/cores/approvals",
            "operator_handoff": "Open the proposal in the WayLane owner panel and review the exact saved edit."}
