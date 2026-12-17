"""Admin CRUD for named Xray client-side host balancer subscriptions."""

from enum import Enum

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.host_catalog.adapters import SqlHostBalancerStore, read_balancers
from app.host_catalog.application import HostBalancerChanges
from app.host_catalog.domain import (
    HostBalancerConflict,
    HostBalancerDetails,
    HostBalancerDraft,
    HostBalancerMembersMissing,
    HostBalancerMissing,
    normalize_balancer_name,
)
from app.models.admin import AdminDetails
from app.subscription.adapters.config_cache import clear_sub_config_cache

from .authentication import require_permission

router = APIRouter(prefix="/api/host-balancers", tags=["Host Balancers"])


class BalancerStrategy(str, Enum):
    roundRobin = "roundRobin"
    random = "random"
    leastPing = "leastPing"
    leastLoad = "leastLoad"


class BalancerInput(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    host_ids: list[int] = Field(min_length=2, max_length=32)
    strategy: BalancerStrategy = BalancerStrategy.roundRobin
    probe_interval: int = Field(default=60, ge=30, le=3600)
    hide_members: bool = False
    is_disabled: bool = False

    @model_validator(mode="after")
    def validate_members(self):
        self.name = normalize_balancer_name(self.name, self.host_ids)
        return self


class BalancerDetails(BalancerInput):
    id: int


def _commands(db: AsyncSession) -> HostBalancerChanges:
    return HostBalancerChanges(SqlHostBalancerStore(db), clear_sub_config_cache)


def _draft(body: BalancerInput) -> HostBalancerDraft:
    return HostBalancerDraft(
        body.name, tuple(body.host_ids), body.strategy.value, body.probe_interval, body.hide_members, body.is_disabled
    )


def _response(result: HostBalancerDetails) -> BalancerDetails:
    draft = result.draft
    return BalancerDetails(
        id=result.id,
        name=draft.name,
        host_ids=list(draft.host_ids),
        strategy=draft.strategy,
        probe_interval=draft.probe_interval,
        hide_members=draft.hide_members,
        is_disabled=draft.is_disabled,
    )


@router.get("", response_model=list[BalancerDetails])
async def list_balancers(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("hosts", "read")),
):
    return [_response(result).model_dump() for result in await read_balancers(db)]


@router.post("", response_model=BalancerDetails, status_code=201)
async def create_balancer(
    body: BalancerInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("hosts", "create")),
):
    try:
        return _response(await _commands(db).create(_draft(body)))
    except HostBalancerMembersMissing as exc:
        raise HTTPException(422, "Selected member hosts must all exist") from exc
    except HostBalancerConflict as exc:
        raise HTTPException(409, "Balancer name already exists or member host disappeared") from exc


@router.put("/{balancer_id}", response_model=BalancerDetails)
async def update_balancer(
    balancer_id: int,
    body: BalancerInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("hosts", "update")),
):
    try:
        return _response(await _commands(db).update(balancer_id, _draft(body)))
    except HostBalancerMembersMissing as exc:
        raise HTTPException(422, "Selected member hosts must all exist") from exc
    except HostBalancerMissing as exc:
        raise HTTPException(404, "Host balancer not found") from exc
    except HostBalancerConflict as exc:
        raise HTTPException(409, "Balancer name already exists") from exc


@router.delete("/{balancer_id}", status_code=204)
async def delete_balancer(
    balancer_id: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("hosts", "update")),
):
    try:
        await _commands(db).delete(balancer_id)
    except HostBalancerMissing as exc:
        raise HTTPException(404, "Host balancer not found") from exc
