"""TLS certificate presets, scoped webhook rotation and explicit node bindings."""

from collections.abc import Awaitable

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models.admin import AdminDetails
from app.tls_preset_management.adapters import tls_preset_management
from app.tls_preset_management.domain import CertificateMaterial, ManagementError, RotationResult

from .authentication import require_permission
from .node_xray_resources import queue_xray_refresh

router = APIRouter(tags=["TLS Presets"], prefix="/api/tls-presets")
ERROR_STATUS = {"absent": 404, "invalid_pair": 422, "conflict": 409, "invalid_token": 401}


class CertificateInput(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    certificate: str = Field(min_length=30, max_length=65536)
    private_key: str = Field(min_length=30, max_length=16384)


class CertificateRotation(BaseModel):
    certificate: str = Field(min_length=30, max_length=65536)
    private_key: str = Field(min_length=30, max_length=16384)


class PresetRename(BaseModel):
    name: str = Field(min_length=1, max_length=120)


async def _http[T](operation: Awaitable[T]) -> T:
    try:
        return await operation
    except ManagementError as exc:
        raise HTTPException(ERROR_STATUS[exc.kind], str(exc)) from exc


def _rotation_response(result: RotationResult) -> dict:
    return {
        "revision": result.revision, "agent_count": result.agent_count,
        "dependent_block_count": result.dependent_block_count, "dependent_blocks_runtime_state": "not_queued",
    }


@router.get("")
async def get_tls_presets(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    return await tls_preset_management(db, queue_xray_refresh).summaries()


@router.get("/metadata")
async def list_tls_preset_metadata(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    """Credential- and certificate-body-free TLS resource choices for editors."""
    return await tls_preset_management(db, queue_xray_refresh).metadata()


@router.post("", status_code=201)
async def create_tls_preset(
    body: CertificateInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "create")),
):
    use_case = tls_preset_management(db, queue_xray_refresh)
    return await _http(use_case.create(body.name, CertificateMaterial(body.certificate, body.private_key)))


@router.patch("/{preset_id}/name")
async def rename_tls_preset(
    preset_id: str,
    body: PresetRename,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    use_case = tls_preset_management(db, queue_xray_refresh)
    return await _http(use_case.rename(preset_id, body.name))


@router.delete("/{preset_id}", status_code=204)
async def remove_tls_preset(
    preset_id: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "delete")),
):
    use_case = tls_preset_management(db, queue_xray_refresh)
    await _http(use_case.delete(preset_id))


async def _rotate(db: AsyncSession, preset_id: str, body: CertificateRotation) -> dict:
    """Rotate secrets and queue only UUID-first autonomous Node bindings."""
    use_case = tls_preset_management(db, queue_xray_refresh)
    result = await _http(use_case.rotate(preset_id, CertificateMaterial(body.certificate, body.private_key)))
    return _rotation_response(result)


@router.put("/{preset_id}")
async def rotate_certificate(
    preset_id: str,
    body: CertificateRotation,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    return await _rotate(db, preset_id, body)


@router.post("/{preset_id}/webhook-token")
async def rotate_webhook_token(
    preset_id: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    use_case = tls_preset_management(db, queue_xray_refresh)
    token = await _http(use_case.roll_webhook_token(preset_id))
    return {"token": token, "webhook_path": f"/api/tls-presets/{preset_id}/webhook"}


@router.post("/{preset_id}/webhook")
async def webhook_certificate_update(
    preset_id: str,
    body: CertificateRotation,
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    use_case = tls_preset_management(db, queue_xray_refresh)
    material = CertificateMaterial(body.certificate, body.private_key)
    return _rotation_response(await _http(use_case.webhook_update(preset_id, authorization, material)))
