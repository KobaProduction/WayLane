"""TLS preset lifecycle and transactional rotation."""

from collections.abc import Callable, Sequence
from datetime import datetime

from .domain import CertificateMaterial, ManagementError, PresetControlState, RotationResult, bearer_value
from .ports import AgentRefresh, CertificateProtection, PresetStore


class TlsPresetManagement:
    def __init__(
        self, store: PresetStore, protection: CertificateProtection, refresh: AgentRefresh,
        *, now: Callable[[], datetime], new_id: Callable[[], str],
    ):
        self.store = store
        self.protection = protection
        self.refresh = refresh
        self.now = now
        self.new_id = new_id

    async def summaries(self) -> Sequence[dict[str, object]]:
        return await self.store.summaries()

    async def metadata(self) -> Sequence[dict[str, object]]:
        return await self.store.metadata()

    async def _require(self, preset_id: str) -> PresetControlState:
        row = await self.store.control_state(preset_id)
        if row is None:
            raise ManagementError("absent", "TLS preset not found")
        return row

    async def create(self, name: str, material: CertificateMaterial) -> dict[str, object]:
        certificate = self.protection.protect(material)
        preset_id, name = self.new_id(), name.strip()
        await self.store.create_unique(preset_id, name, certificate)
        return {
            "id": preset_id, "name": name, **certificate.public_values(), "revision": 1, "updated_at": self.now(),
        }

    async def rename(self, preset_id: str, name: str) -> dict[str, str]:
        await self._require(preset_id)
        name = name.strip()
        await self.store.rename_unique(preset_id, name, self.now())
        return {"id": preset_id, "name": name}

    async def delete(self, preset_id: str) -> None:
        try:
            if not await self.store.lock_for_delete(preset_id):
                raise ManagementError("absent", "TLS preset not found")
            await self._check_delete_references(preset_id)
            await self.store.delete(preset_id)
            await self.store.commit()
        except ManagementError:
            await self.store.rollback()
            raise

    async def _check_delete_references(self, preset_id: str) -> None:
        if await self.store.has_classic_bindings(preset_id):
            raise ManagementError("conflict", "Unbind nodes before deleting this TLS preset")
        if await self.store.dependent_block_count(preset_id):
            raise ManagementError("conflict", "Remove dependent protected TLS blocks and saved-Core bindings first")
        if await self.store.has_agent_bindings(preset_id):
            raise ManagementError("conflict", "Unbind autonomous Agents before deleting this TLS preset")
        if await self.store.has_blazecore_profiles(preset_id):
            raise ManagementError("conflict", "Unbind BlazeCore profiles before deleting this TLS preset")

    async def rotate(
        self, preset_id: str, material: CertificateMaterial, *, expected_revision: int | None = None,
    ) -> RotationResult:
        state = await self._require(preset_id)
        if expected_revision is not None and state.revision != expected_revision:
            raise ManagementError("conflict", "TLS certificate revision changed; reload and review the current certificate")
        return await self._rotate(preset_id, state, material)

    async def _rotate(
        self, preset_id: str, state: PresetControlState, material: CertificateMaterial,
        *, authorized_digest: str | None = None,
    ) -> RotationResult:
        certificate = self.protection.protect(material)
        now = self.now()
        try:
            await self.store.lock_rotation(preset_id)
            block_count = await self.store.dependent_block_count(preset_id)
            if not await self.store.replace_certificate(
                preset_id, state.revision, certificate, now, authorized_digest=authorized_digest,
            ):
                raise ManagementError("conflict", "TLS certificate changed during rotation")
            result = await self.refresh.stage(preset_id, now)
            await self.store.commit()
        except Exception:
            await self.store.rollback()
            raise
        return RotationResult(state.revision + 1, result.queued, block_count, result.bound, result.deferred)

    async def roll_webhook_token(self, preset_id: str) -> str:
        await self._require(preset_id)
        token, digest = self.protection.new_webhook_credentials()
        await self.store.store_webhook_digest(preset_id, digest)
        await self.store.commit()
        return token

    async def webhook_update(
        self, preset_id: str, authorization: str | None, material: CertificateMaterial
    ) -> RotationResult:
        state = await self._require(preset_id)
        digest = state.webhook_digest
        if digest is None or not self.protection.token_matches(bearer_value(authorization), digest):
            raise ManagementError("invalid_token", "Invalid certificate update token")
        return await self._rotate(preset_id, state, material, authorized_digest=digest)
