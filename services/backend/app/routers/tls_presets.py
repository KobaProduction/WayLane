"""TLS certificate presets, scoped webhook rotation and explicit node bindings."""

from collections.abc import Awaitable

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models.admin import AdminDetails
from app.tls_preset_management.adapters import tls_preset_management
from app.tls_preset_management.domain import CertificateMaterial, ManagementError, RotationResult
from app.xray_tls_refresh.adapters import certificate_refresh

from .authentication import require_permission

router = APIRouter(tags=["TLS Presets"], prefix="/api/tls-presets")
ERROR_STATUS = {"absent": 404, "invalid_pair": 422, "conflict": 409, "invalid_token": 401}


class CertificateInput(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    certificate: str = Field(min_length=30, max_length=65536)
    private_key: str = Field(min_length=30, max_length=16384)


class CertificateRotation(BaseModel):
    certificate: str = Field(min_length=30, max_length=65536)
    private_key: str = Field(min_length=30, max_length=16384)


class ManualCertificateRotation(CertificateRotation):
    expected_revision: int | None = Field(default=None, strict=True, ge=1)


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
        "bound_agent_count": result.bound_agent_count, "deferred_agent_count": result.deferred_agent_count,
        "dependent_block_count": result.dependent_block_count, "dependent_blocks_runtime_state": "not_queued",
    }


def _management(db: AsyncSession):
    return tls_preset_management(db, certificate_refresh(db))


@router.get("")
async def get_tls_presets(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    return await _management(db).summaries()


@router.get("/metadata")
async def list_tls_preset_metadata(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "read")),
):
    """Credential- and certificate-body-free TLS resource choices for editors."""
    return await _management(db).metadata()


@router.post("", status_code=201)
async def create_tls_preset(
    body: CertificateInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "create")),
):
    use_case = _management(db)
    return await _http(use_case.create(body.name, CertificateMaterial(body.certificate, body.private_key)))


@router.patch("/{preset_id}/name")
async def rename_tls_preset(
    preset_id: str,
    body: PresetRename,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    use_case = _management(db)
    return await _http(use_case.rename(preset_id, body.name))


@router.delete("/{preset_id}", status_code=204)
async def remove_tls_preset(
    preset_id: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "delete")),
):
    use_case = _management(db)
    await _http(use_case.delete(preset_id))


async def _rotate(
    db: AsyncSession, preset_id: str, body: CertificateRotation, *, expected_revision: int | None = None,
) -> dict:
    """Rotate secrets and queue only UUID-first autonomous Node bindings."""
    material = CertificateMaterial(body.certificate, body.private_key)
    result = await _http(_management(db).rotate(preset_id, material, expected_revision=expected_revision))
    return _rotation_response(result)


@router.put("/{preset_id}")
async def rotate_certificate(
    preset_id: str,
    body: ManualCertificateRotation,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    return await _rotate(db, preset_id, body, expected_revision=body.expected_revision)


@router.post("/{preset_id}/webhook-token")
async def rotate_webhook_token(
    preset_id: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("cores", "update")),
):
    use_case = _management(db)
    token = await _http(use_case.roll_webhook_token(preset_id))
    return {"token": token, "webhook_path": f"/api/tls-presets/{preset_id}/webhook"}


@router.post("/{preset_id}/webhook")
async def webhook_certificate_update(
    preset_id: str,
    body: CertificateRotation,
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    use_case = _management(db)
    material = CertificateMaterial(body.certificate, body.private_key)
    return _rotation_response(await _http(use_case.webhook_update(preset_id, authorization, material)))
