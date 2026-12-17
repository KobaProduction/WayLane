"""Binary-only Protobuf control over a single Node-initiated WebSocket.

The wire never carries JSON/text/SSE frames. All database operations use a
short-lived AsyncSession; message framing and authentication are common.
"""

import asyncio
import hashlib
import hmac
import json
import logging
import time
import uuid
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from sqlite3 import SQLITE_BUSY, SQLITE_LOCKED, OperationalError as SQLiteOperationalError

from fastapi import HTTPException
from google.protobuf.json_format import MessageToDict, ParseDict
from sqlalchemy import case, select, update
from sqlalchemy.exc import DBAPIError, SQLAlchemyError, TimeoutError as SQLAlchemyTimeoutError

from app.controlpb import control_pb2 as pb
from app.db.base import SessionLocal
from app.db.models import (
    node_agent_awg_desired,
    node_agent_blazecore_desired,
    node_agent_blazecore_profiles,
    node_agent_operations,
    node_agent_registrations,
    node_agent_xray_desired,
)
from app.db.tls import tls_presets
from app.node_awg_contract import AWG_ENDPOINT_CAPABILITY, requires_peer_endpoint
from app.node_blazecore_access import (
    BLAZE_ACCESS_CAPABILITY,
    RENEW_SECONDS,
    BlazeAccessReport,
    BlazeAccountingError,
    build_blaze_grants,
    invalidate_blaze_billing,
    lock_running_blaze,
    record_blaze_report,
    remember_issued_grants,
)
from app.node_blazecore_contract import (
    BLAZE_CAPABILITY,
    BLAZE_CORE_ID,
    BLAZE_ERROR_CODES,
    BLAZE_MANAGEMENT_CAPABILITY,
    BLAZE_MAX_GENERATION,
    BLAZE_RELEASE_SELECTION_CAPABILITY,
    BLAZE_STABLE_IMAGE,
    blaze_pilot_config,
    valid_blaze_image,
)
from app.node_blazecore_native import BLAZE_DOCUMENT_CAPABILITY, BLAZE_NATIVE_CAPABILITY
from app.node_blazecore_profile import (
    BLAZE_PROFILE_CAPABILITY,
    BLAZE_SWAP_CAPABILITY,
    BlazeProfileResult,
    document_profile_payload,
    mark_profile_error,
    profile_payload,
)
from app.node_core_results.adapters import SQLResultStore
from app.node_core_results.application import accept_result
from app.node_core_results.domain import CoreResult
from app.node_enrollment.domain import classic_hostname_adoption
from app.observability.operations import emit
from app.xray_control.domain import AgentDesired
from app.xray_control.ports import AgentExchange

PROTOCOL_VERSION = 1
MAX_BINARY_FRAME = 2_000_000
CORE_ID = "xray/default"
_DOCUMENT_CAPABILITIES = frozenset({BLAZE_DOCUMENT_CAPABILITY, BLAZE_SWAP_CAPABILITY})
logger = logging.getLogger(__name__)


def new_message(
    kind: str,
    node_uuid: str,
    *,
    generation: int = 0,
    operation: str = "",
    status: str = "",
    error_code: str = "",
    payload: dict | None = None,
    core_id: str = "",
) -> pb.Envelope:
    message = pb.Envelope(
        protocol_version=PROTOCOL_VERSION,
        node_uuid=node_uuid,
        message_id=str(uuid.uuid4()),
        kind=kind,
        core_id=core_id,
        generation=generation,
        operation=operation,
        status=status,
        error_code=error_code,
    )
    if payload is not None:
        ParseDict(payload, message.payload)
    return message


def decode_frame(frame: bytes) -> pb.Envelope:
    if not isinstance(frame, bytes) or not frame or len(frame) > MAX_BINARY_FRAME:
        raise ValueError("invalid binary frame size")
    message = pb.Envelope()
    message.ParseFromString(frame)
    if message.protocol_version != PROTOCOL_VERSION or not message.kind or not message.node_uuid:
        raise ValueError("unsupported binary control message")
    if len(message.message_id) > 64 or len(message.core_id) > 128:
        raise ValueError("invalid message identity")
    return message


def _retryable_xray_preparation_error(error: Exception, dialect: str) -> bool:
    if isinstance(error, SQLAlchemyTimeoutError):
        return True
    if not isinstance(error, DBAPIError):
        return False
    if error.connection_invalidated:
        return True
    if dialect == "postgresql":
        state = getattr(error.orig, "sqlstate", None) or getattr(error.orig, "pgcode", None)
        return state in {"40001", "40P01", "55P03"}
    if dialect == "sqlite" and isinstance(error.orig, SQLiteOperationalError):
        code = getattr(error.orig, "sqlite_errorcode", None)
        return isinstance(code, int) and (code & 0xFF) in {SQLITE_BUSY, SQLITE_LOCKED}
    return False


async def check_agent(node_uuid: str, secret: str) -> None:
    if not secret or len(secret) > 128 or secret.startswith("wl_agent_"):
        raise HTTPException(401, "Invalid node credential")
    try:
        uuid.UUID(node_uuid)
    except (ValueError, TypeError) as exc:
        raise HTTPException(401, "Invalid node identity") from exc
    async with SessionLocal() as db:
        row = (
            await db.execute(
                select(node_agent_registrations.c.secret_hash, node_agent_registrations.c.status,
                       node_agent_registrations.c.invitation_id).where(
                    node_agent_registrations.c.node_uuid == node_uuid
                )
            )
        ).one_or_none()
        if (not row or (row[2] is None and not secret.startswith(f"wl_node_{node_uuid}_"))
                or not hmac.compare_digest(row[0], hashlib.sha256(secret.encode()).hexdigest())):
            raise HTTPException(401, "Invalid node credential")
        if row[1] != "approved":
            raise HTTPException(403, "Node not approved")


@dataclass(frozen=True, slots=True)
class BlazeSyncAttempt:
    key: tuple[int, str, str]
    revision: str
    sent_at: float
    sync_id: str | None


class AgentBinarySession:
    def __init__(
        self, node_uuid: str, secret: str, *, xray_exchange: Callable[..., AgentExchange] | None = None,
    ):
        if xray_exchange is None:
            # Keep internal direct-session callers working without importing the router package.
            from app.xray_resources.adapters import sql_agent_exchange

            xray_exchange = sql_agent_exchange
        self._xray_exchange = xray_exchange
        self.node_uuid = node_uuid
        self._secret = secret
        self._started = False
        self._report_xray_state = True
        self._last_xray_state = None
        self._last_sent_generation = 0
        self._xray_preparation_retry_generation: int | None = None
        self._last_sent_awg_generation = 0
        self._last_sent_blaze_generation = 0
        self._blaze_report: tuple[int, BlazeAccessReport, float] | None = None
        self._blaze_sync: BlazeSyncAttempt | None = None
        self._blaze_retired_epochs: set[str] = set()
        self._blaze_profile_sent: tuple[int, int, str] | None = None
        self._plan_sent: str | None = None
        self._last_sent_operation_generation = 0
        self._last_sent_operation_at = 0.0
        self._session_capabilities: set[str] = set()
        self._last_seen_ids: set[str] = set()
        self.outgoing: asyncio.Queue[pb.Envelope | None] = asyncio.Queue(maxsize=8)
        self.stopped = asyncio.Event()

    async def receive(self, message: pb.Envelope):
        if message.protocol_version != PROTOCOL_VERSION or message.node_uuid != self.node_uuid:
            raise ValueError("binary control identity/version mismatch")
        if not message.message_id or len(message.message_id) > 64:
            raise ValueError("invalid message ID")
        if message.message_id in self._last_seen_ids:
            return
        if len(self._last_seen_ids) > 512:
            self._last_seen_ids.clear()
        self._last_seen_ids.add(message.message_id)
        if not self._started:
            if message.kind != "hello":
                raise ValueError("hello required before control traffic")
            await check_agent(self.node_uuid, self._secret)
            self._started = True
            # A new authenticated session after a reconnect command confirms
            # that the Node itself re-established control without a restart.
            from app.node_operations import complete_node_reconnect
            async with SessionLocal() as db:
                await complete_node_reconnect(db, self.node_uuid)
            await self.outgoing.put(
                new_message(
                    "hello_ack", self.node_uuid, payload={
                        "transport_protocol": "protobuf-v1", "binary_only": True,
                        "server_capabilities": [BLAZE_ACCESS_CAPABILITY, BLAZE_PROFILE_CAPABILITY,
                                                BLAZE_NATIVE_CAPABILITY, BLAZE_DOCUMENT_CAPABILITY,
                                                BLAZE_SWAP_CAPABILITY],
                    }
                )
            )
            return
        await check_agent(self.node_uuid, self._secret)
        if message.kind == "telemetry":
            payload = MessageToDict(message.payload, preserving_proto_field_name=True)
            from app.routers.node_registry import Heartbeat

            body = Heartbeat(node_uuid=uuid.UUID(self.node_uuid), **payload)
            # Desired AWG updates are gated by CURRENT-session telemetry, not
            # a possibly stale capability from a previous Node deployment.
            self._session_capabilities = set(body.capabilities)
            changes = {
                "agent_version": body.node_version,
                "capabilities": body.capabilities,
                "node_image": body.node_image,
                "last_seen_at": datetime.now(UTC),
            }
            if body.machine_metrics:
                changes["machine_metrics"] = body.machine_metrics.model_dump()
                adoption = classic_hostname_adoption(self.node_uuid, body.machine_metrics.hostname)
                if adoption is not None:
                    # Test the expected name in the write so a concurrent operator rename wins.
                    changes["display_name"] = case(
                        (node_agent_registrations.c.display_name == adoption.expected_name, adoption.replacement),
                        else_=node_agent_registrations.c.display_name,
                    )
            if body.reported_ipv4:
                changes["reported_ipv4"] = body.reported_ipv4
            if body.reported_ipv6:
                changes["reported_ipv6"] = body.reported_ipv6
            async with SessionLocal() as db:
                await db.execute(
                    update(node_agent_registrations)
                    .where(node_agent_registrations.c.node_uuid == self.node_uuid)
                    .values(**changes)
                )
                await db.commit()
            emit("node.heartbeat", node_uuid=self.node_uuid,
                 stats_readonly="xray.stats.readonly" in self._session_capabilities,
                 xray_supported="xray.protobuf.binary" in self._session_capabilities)
            self._report_xray_state = True
        elif message.kind == "blazecore_plan_result":
            if message.core_id != BLAZE_CORE_ID or not _DOCUMENT_CAPABILITIES <= self._session_capabilities:
                return
            from app.core_configs_catalog.apply_plan import receive

            data = MessageToDict(message.payload, preserving_proto_field_name=True)
            if not self._plan_sent or data.get("operation_id") != self._plan_sent:
                return
            async with SessionLocal() as db:
                await receive(db, self.node_uuid, message.generation, data)
        elif message.kind == "blazecore_config_result":
            if (message.core_id != BLAZE_CORE_ID or self._blaze_profile_sent is None
                    or not {BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY,
                            BLAZE_PROFILE_CAPABILITY} <= self._session_capabilities):
                raise ValueError("BlazeCore profile was not negotiated")
            from pydantic import ValidationError
            try:
                receipt = BlazeProfileResult.model_validate(
                    MessageToDict(message.payload, preserving_proto_field_name=True))
            except ValidationError as exc:
                raise ValueError("Invalid BlazeCore profile receipt") from exc
            if (message.generation, receipt.revision) != self._blaze_profile_sent[:2]:
                return
            async with SessionLocal() as db:
                if await lock_running_blaze(db, self.node_uuid, message.generation) is None:
                    return
                from app.core_configs_catalog.apply_plan import finish, pending
                from app.core_configs_catalog.document import is_document_source

                table = node_agent_blazecore_profiles
                ciphertext = await db.scalar(select(table.c.encrypted_native_config).where(
                    table.c.node_uuid == self.node_uuid, table.c.generation == message.generation,
                    table.c.revision == receipt.revision,
                ))
                if is_document_source(ciphertext):
                    plan = await pending(db, self.node_uuid, message.generation)
                    if (not _DOCUMENT_CAPABILITIES <= self._session_capabilities or not plan
                            or plan["status"] != "queued" or plan["profile_revision"] + 1 != receipt.revision):
                        return
                    if receipt.status == "applied":
                        pin = plan["receipt"] or {}
                        mode = pin.get("mode")
                        previous = int(pin.get("native_generation") or 0)
                        current = int(receipt.native_generation)
                        if (not previous or str(receipt.epoch) != pin.get("epoch")
                                or not ((mode == "swap" and current > previous)
                                        or (mode == "unchanged" and current == previous))):
                            return
                    await finish(db, self.node_uuid, message.generation, receipt.revision,
                                 receipt.status, receipt.error_code, epoch=receipt.epoch,
                                 native_generation=receipt.native_generation)
                await db.execute(update(table).where(
                    table.c.node_uuid == self.node_uuid,
                    table.c.generation == message.generation,
                    table.c.revision == receipt.revision,
                ).values(status=receipt.status, last_error=receipt.error_code,
                         reported_at=datetime.now(UTC),
                         **({"applied_revision": receipt.revision, "epoch": str(receipt.epoch),
                             "native_generation": receipt.native_generation}
                            if receipt.status == "applied" else {})))
                await db.commit()
        elif message.kind == "blazecore_access":
            if (message.core_id != BLAZE_CORE_ID or message.generation <= 0
                    or message.generation > self._last_sent_blaze_generation
                    or not {BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY}
                    <= self._session_capabilities):
                raise ValueError("BlazeCore access was not negotiated")
            from pydantic import ValidationError

            try:
                report = BlazeAccessReport.model_validate(
                    MessageToDict(message.payload, preserving_proto_field_name=True))
            except ValidationError as exc:
                raise ValueError("invalid BlazeCore access snapshot") from exc
            prior = self._blaze_report
            if str(report.epoch) in self._blaze_retired_epochs:
                return
            if (prior and prior[0] == message.generation and prior[1].epoch == report.epoch
                    and (int(report.revision) < int(prior[1].revision)
                         or int(report.runtime_generation) < int(prior[1].runtime_generation))):
                return
            try:
                async with SessionLocal() as db:
                    accepted = await record_blaze_report(db, self.node_uuid, message.generation, report)
            except (SQLAlchemyError, BlazeAccountingError) as exc:
                # A failed optional diagnostic/accounting write must stop lease renewal,
                # not terminate otherwise healthy Xray/AWG control.
                self._blaze_report = None
                logger.warning("BlazeCore access observation unavailable (%s)", type(exc).__name__)
                return
            if accepted:
                if prior and prior[1].epoch != report.epoch:
                    if len(self._blaze_retired_epochs) >= 64:
                        raise ValueError("too many BlazeCore runtime epochs in this session")
                    self._blaze_retired_epochs.add(str(prior[1].epoch))
                self._blaze_report = (message.generation, report, time.monotonic())
        elif message.kind == "usage":
            # Strict binary WSS only; a Node lacking current-session Xray
            # capability cannot create even read-only traffic observations.
            if (message.core_id != CORE_ID or message.generation != 0
                    or "xray.protobuf.binary" not in self._session_capabilities
                    or "xray.stats.readonly" not in self._session_capabilities):
                raise ValueError("Xray usage report was not negotiated")
            from pydantic import ValidationError

            from app.node_traffic_reporting import XrayTrafficSnapshot, record_xray_traffic

            try:
                snapshot = XrayTrafficSnapshot.model_validate(
                    MessageToDict(message.payload, preserving_proto_field_name=True)
                )
            except ValidationError as exc:
                raise ValueError("invalid Xray traffic observation") from exc
            async with SessionLocal() as db:
                await record_xray_traffic(db, self.node_uuid, snapshot)
        elif message.kind == "node_action_report":
            if message.core_id != "node/runtime" or not (
                {"node.release.v1", "node.reconnect.v1"} & self._session_capabilities
            ):
                raise ValueError("Node lifecycle report was not negotiated")
            from pydantic import ValidationError

            from app.node_operations import NodeOperationReport, accept_node_operation_report
            try:
                report = NodeOperationReport.model_validate(
                    MessageToDict(message.payload, preserving_proto_field_name=True)
                )
            except ValidationError as exc:
                raise ValueError("Invalid private Node release report") from exc
            async with SessionLocal() as db:
                await accept_node_operation_report(db, self.node_uuid, message.generation, report)
        elif message.kind == "result":
            if message.core_id not in (CORE_ID, "awg/default", BLAZE_CORE_ID) or message.generation <= 0:
                raise ValueError("unknown core result")
            if message.status not in {"running", "stopped", "error", "requires_restart"}:
                raise ValueError("invalid core status")
            if message.core_id == BLAZE_CORE_ID and (
                BLAZE_CAPABILITY not in self._session_capabilities
                or message.generation > BLAZE_MAX_GENERATION
                or message.generation > self._last_sent_blaze_generation
                or message.status not in {"running", "stopped", "error"}
                or (message.status == "error" and message.error_code not in BLAZE_ERROR_CODES)
                or (message.status != "error" and message.error_code)
            ):
                raise ValueError("BlazeCore result was not negotiated or is invalid")
            core_name = {CORE_ID: "xray", "awg/default": "awg", BLAZE_CORE_ID: "blazecore"}[message.core_id]
            result = CoreResult(self.node_uuid, core_name, message.core_id, message.generation,
                                message.status, message.error_code)
            async with SessionLocal() as db:
                if not await accept_result(SQLResultStore(db), result):
                    emit("node.core.result", node_uuid=self.node_uuid,
                         core=core_name,
                         generation=message.generation, outcome="stale")
                    await self.outgoing.put(
                        new_message("ack", self.node_uuid, generation=message.generation,
                                    core_id=message.core_id, status="stale")
                    )
                    return
            emit("node.core.result", node_uuid=self.node_uuid,
                 core=core_name,
                 generation=message.generation, outcome=message.status)
            await self.outgoing.put(
                new_message("ack", self.node_uuid, generation=message.generation,
                            core_id=message.core_id, status="accepted")
            )
        elif message.kind == "ping":
            await self.outgoing.put(new_message("pong", self.node_uuid))
        elif message.kind == "pong":
            pass
        else:
            raise ValueError("unsupported Agent message")

    async def _push_blaze_profile(self) -> None:
        if not {BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY,
                BLAZE_PROFILE_CAPABILITY} <= self._session_capabilities:
            return
        modern = _DOCUMENT_CAPABILITIES <= self._session_capabilities
        if not modern and BLAZE_NATIVE_CAPABILITY not in self._session_capabilities:
            return
        current = self._blaze_report
        if current is None or time.monotonic() - current[2] > 35:
            return
        generation, report, _ = current
        async with SessionLocal() as db:
            if await lock_running_blaze(db, self.node_uuid, generation) is None:
                return
            table = node_agent_blazecore_profiles
            profile = (await db.execute(select(table).where(
                table.c.node_uuid == self.node_uuid, table.c.generation == generation,
            ).with_for_update())).mappings().one_or_none()
            from app.core_configs_catalog.apply_plan import finish, pending
            from app.core_configs_catalog.document import is_document_source
            from app.operation.tls_presets import decrypt_private_key

            plan = await pending(db, self.node_uuid, generation)
            if modern and plan and plan["status"] == "checking" and plan["operation_id"] != self._plan_sent:
                request = json.loads(decrypt_private_key(plan["candidate"]))
                request["operation_id"] = plan["operation_id"]
                request["allow_swap"] = True
                await db.commit()
                await self.outgoing.put(new_message(
                    "blazecore_config", self.node_uuid, core_id=BLAZE_CORE_ID, generation=generation,
                    operation="check", payload=request,
                ))
                self._plan_sent = plan["operation_id"]
                return
            queued = bool(plan and plan["status"] == "queued")
            if queued and (profile is None or profile["status"] != "pending"
                           or plan["profile_revision"] + 1 != profile["revision"]):
                # The confirmed revision was superseded or lost; never send an
                # unbound reload of another pending revision as its replacement.
                await finish(db, self.node_uuid, generation, plan["profile_revision"] + 1, "error", "stale_profile")
                if profile is not None and profile["status"] == "pending":
                    await mark_profile_error(db, profile, "stale_profile")
                else:
                    await db.commit()
                return
            if profile is None:
                await db.commit()
                return
            profile = dict(profile)
            tagged = is_document_source(profile.get("encrypted_native_config"))
            if queued and (not tagged or not modern):
                await finish(db, self.node_uuid, generation, profile["revision"], "error", "profile_restart_required")
                await mark_profile_error(db, profile, "profile_restart_required")
                return
            if (tagged and not queued) or (not queued and BLAZE_NATIVE_CAPABILITY not in self._session_capabilities):
                # No implicit rerender, replay or legacy conversion after a document result.
                return
            if profile["ports"]:
                revision = await db.scalar(select(tls_presets.c.revision).where(
                    tls_presets.c.id == profile["preset_id"]))
                if revision is not None and revision != profile["certificate_revision"]:
                    if queued:
                        await finish(db, self.node_uuid, generation, profile["revision"], "error", "stale_profile")
                        await mark_profile_error(db, profile, "stale_profile")
                        return
                    if profile["revision"] >= BLAZE_MAX_GENERATION:
                        await mark_profile_error(db, profile, "profile_unavailable")
                        return
                    await db.execute(update(table).where(table.c.node_uuid == self.node_uuid).values(
                        revision=profile["revision"] + 1, certificate_revision=revision,
                        status="pending", last_error=None, epoch=None, native_generation=None,
                        reported_at=None, updated_at=datetime.now(UTC)))
                    await invalidate_blaze_billing(db, self.node_uuid)
                    profile.update(revision=profile["revision"] + 1, certificate_revision=revision,
                                   status="pending", epoch=None, native_generation=None)
            if profile["status"] == "error":
                return
            key = (generation, profile["revision"], str(report.epoch))
            if self._blaze_profile_sent == key:
                return
            try:
                payload = await (document_profile_payload if queued else profile_payload)(db, profile)
                if queued:
                    receipt = plan["receipt"] or {}
                    mode = receipt.get("mode")
                    if (not plan["candidate"] or payload != json.loads(decrypt_private_key(plan["candidate"]))
                            or mode not in {"unchanged", "swap"}
                            or not receipt.get("epoch") or not receipt.get("native_generation")):
                        raise ValueError("Invalid or changed confirmed candidate")
                    payload.update(operation_id=plan["operation_id"], expected_mode=mode,
                                   expected_epoch=receipt["epoch"], expected_runtime=receipt["native_generation"])
            except ValueError:
                if queued:
                    await finish(db, self.node_uuid, generation, profile["revision"], "error", "profile_preflight")
                await mark_profile_error(db, profile, "profile_preflight")
                return
            await db.commit()
        if self._blaze_report is not current:
            return
        await self.outgoing.put(new_message(
            "blazecore_config", self.node_uuid, core_id=BLAZE_CORE_ID,
            generation=generation, operation="reload", payload=payload,
        ))
        self._blaze_profile_sent = key

    async def _push_blaze_access(self) -> None:
        """Use the existing desired publisher for lease renewal, not a second worker."""
        if not {BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY} <= self._session_capabilities:
            return
        current = self._blaze_report
        if current is None or time.monotonic() - current[2] > 35:
            return  # Do not renew against a stale runtime snapshot.
        generation, report, _ = current
        now = datetime.now(UTC)
        async with SessionLocal() as db:
            if await lock_running_blaze(db, self.node_uuid, generation) is None:
                return
            profile = (await db.execute(select(node_agent_blazecore_profiles).where(
                node_agent_blazecore_profiles.c.node_uuid == self.node_uuid,
                node_agent_blazecore_profiles.c.generation == generation,
            ))).mappings().one_or_none()
            profile_ready = profile is None or (
                BLAZE_PROFILE_CAPABILITY in self._session_capabilities
                and profile["status"] == "applied"
                and profile["applied_revision"] == profile["revision"]
                and profile["epoch"] == str(report.epoch)
                and profile["native_generation"] == report.runtime_generation
            )
            if profile_ready and profile and profile["ports"]:
                certificate = (await db.execute(select(
                    tls_presets.c.revision, tls_presets.c.not_after,
                ).where(tls_presets.c.id == profile["preset_id"]))).one_or_none()
                expiry = certificate.not_after if certificate else None
                if expiry is not None and expiry.tzinfo is None:
                    expiry = expiry.replace(tzinfo=UTC)
                profile_ready = bool(certificate and certificate.revision == profile["certificate_revision"]
                                     and expiry is not None and expiry > now)
            grants = await build_blaze_grants(db, self.node_uuid, generation, now,
                protocols=set(profile["ports"]) if profile else set()) if profile_ready else []
            profile_revision = str(profile["revision"]) if profile and profile_ready else None
            active = {str(s.subscription_uuid): int(s.expires_at) for s in report.subjects
                      if s.expires_at is not None and int(s.expires_at) > int(now.timestamp())}
            if not grants and not active:
                return
            fingerprint = hashlib.sha256(json.dumps(
                [profile_revision, [(g["subscription_uuid"], g["credential_uuid"], g.get("credentials", [])) for g in grants]],
                separators=(",", ":")).encode()).hexdigest()
            key = (generation, str(report.epoch), fingerprint)
            last = self._blaze_sync
            # Reconcile a changed set or shortened expiry immediately. Refresh
            # unchanged grants every 30s; an unconfirmed revision gets a bounded
            # retry only after observing a still-fresh report.
            shortened = any(active.get(g["subscription_uuid"], 0) > int(g["expires_at"]) for g in grants)
            mismatch = set(active) != {g["subscription_uuid"] for g in grants}
            if last and last.key == key:
                if last.revision == report.revision:
                    interval = 10
                else:
                    # Matching subjects alone cannot confirm a rotated credential.
                    # If a competing CAS won, reconcile on the new revision now.
                    wrong_receipt = (
                        last.sync_id is not None
                        and str(report.applied_sync_id) != last.sync_id
                    )
                    interval = 0 if mismatch or shortened or wrong_receipt else RENEW_SECONDS
                if time.monotonic() - last.sent_at < interval:
                    return
            sync_id = str(uuid.uuid4()) if profile_revision else None
            if not await remember_issued_grants(
                    db, self.node_uuid, generation, report.epoch, grants, now,
                    access_revision=report.revision, profile_revision=profile_revision, sync_id=sync_id):
                # Native admission retains at most 4096 subject identities
                # per epoch. Never send a truncated or over-capacity set.
                grants = []
                key = (generation, str(report.epoch), hashlib.sha256(json.dumps(
                    [profile_revision, []], separators=(",", ":")).encode()).hexdigest())
                emit("node.blazecore.admission", node_uuid=self.node_uuid, outcome="epoch_capacity")
                if not active:
                    return
            await db.commit()
        # A concurrent reader may have observed a newer epoch while the DB was
        # queried. Do not send an obsolete set. CAS still protects the child.
        if self._blaze_report is not current:
            return
        await self.outgoing.put(new_message(
            "blazecore_sync", self.node_uuid, core_id=BLAZE_CORE_ID,
            generation=generation, operation="replace",
            payload={"epoch": str(report.epoch), "revision": report.revision, "grants": grants,
                     **({"profile_revision": profile_revision, "sync_id": sync_id} if profile_revision else {})},
        ))
        self._blaze_sync = BlazeSyncAttempt(key, report.revision, time.monotonic(), sync_id)

    async def _xray_retry_is_current(self, generation: int, action: str) -> bool:
        # A retry must not reuse the previous poll's transaction or authorization
        # if a newer generation or revocation landed while preparing this one.
        fields = node_agent_xray_desired.c
        async with SessionLocal() as db:
            current = (await db.execute(select(fields.generation, fields.action).where(
                fields.node_uuid == self.node_uuid,
            ))).one_or_none()
        if current is None or tuple(current) != (generation, action):
            return False
        await check_agent(self.node_uuid, self._secret)
        return True

    async def push_desired(self) -> None:
        if not self._started:
            return
        await check_agent(self.node_uuid, self._secret)
        try:
            await self._push_blaze_profile()
            await self._push_blaze_access()
        except SQLAlchemyError as exc:
            self._blaze_report = None
            logger.warning("BlazeCore lease reconciliation unavailable (%s)", type(exc).__name__)
        async with SessionLocal() as db:
            node_capabilities = (await db.execute(select(
                node_agent_registrations.c.capabilities,
            ).where(node_agent_registrations.c.node_uuid == self.node_uuid))).scalar_one_or_none() or []
            xray = (
                (await db.execute(select(node_agent_xray_desired).where(
                    node_agent_xray_desired.c.node_uuid == self.node_uuid
                ))).mappings().one_or_none()
            )
            state = (xray["generation"], xray["applied_generation"], xray["runtime_status"]) if xray else (0, 0, "unconfigured")
            # Reuse the existing publisher read; refresh on an actual heartbeat
            # or a state transition. No additional polling or database query.
            if self._report_xray_state or state != self._last_xray_state:
                emit("node.xray.state", node_uuid=self.node_uuid,
                     desired_generation=state[0], applied_generation=state[1], runtime_status=state[2])
                self._last_xray_state = state
                self._report_xray_state = False
            generation = int(xray["generation"]) if xray else 0
            retrying = generation == self._xray_preparation_retry_generation
            if not retrying:
                self._xray_preparation_retry_generation = None
            if xray and generation > self._last_sent_generation:
                retry_later = False
                # Decrypt managed presets only into this authenticated WSS frame.
                # Fail closed and report a sanitized error if a stored binding
                # becomes inconsistent; never send half-hydrated credentials.
                prepared = None
                try:
                    exchange = self._xray_exchange(db)
                    desired = AgentDesired(
                        xray["generation"], xray["applied_generation"], xray["action"], xray["image_version"],
                        xray["region"], xray["source_core_id"], xray["config"],
                    )
                    runtime_config = await exchange.compose_config(self.node_uuid, desired)
                    prepared = {
                        "configured": True,
                        "generation": xray["generation"],
                        "applied_generation": xray["applied_generation"],
                        "action": xray["action"],
                        "image_version": xray["image_version"],
                        "region": xray["region"] or "",
                        "config": runtime_config,
                        "tls_certificates": await exchange.certificates(self.node_uuid),
                    }
                except Exception as exc:
                    logger.warning(
                        "Cannot prepare Xray desired generation %s for Node %s (%s)",
                        xray["generation"], self.node_uuid, type(exc).__name__,
                    )
                    # PostgreSQL aborts the transaction after a failed SQL
                    # statement. A status update without rollback raises a
                    # second exception and tears down the WSS publisher.
                    await db.rollback()
                    dialect = db.bind.dialect.name if db.bind is not None else ""
                    retry_later = not retrying and _retryable_xray_preparation_error(exc, dialect)
                    if retry_later:
                        # One retry on the next authenticated poll. Keep no private
                        # payload and do not claim this generation was queued.
                        self._xray_preparation_retry_generation = generation
                    else:
                        changed = await SQLResultStore(db).fail_xray_preparation(
                            self.node_uuid, generation, xray["runtime_status"],
                        )
                        if changed:
                            await db.commit()
                            emit("node.xray.delivery", node_uuid=self.node_uuid,
                                 generation=generation, outcome="prepare_failed")
                        else:
                            await db.rollback()
                frame = None
                if prepared is not None:
                    frame = new_message(
                        "desired", self.node_uuid, core_id=CORE_ID,
                        generation=generation, operation=xray["action"], payload=prepared,
                    )
                    if retrying:
                        # Materialization above is read-only. Return its connection
                        # before the fresh fence, including with a one-slot pool.
                        await db.rollback()
                        if not await self._xray_retry_is_current(generation, xray["action"]):
                            frame = None
                if frame is not None:
                    await self.outgoing.put(frame)
                if not retry_later:
                    self._last_sent_generation = generation
                    self._xray_preparation_retry_generation = None
                if frame is not None:
                    emit("node.xray.delivery", node_uuid=self.node_uuid, generation=generation, outcome="queued")

            # Replaceable Node lifecycle is an independent operator-owned lane.
            # Never re-install the outer stable Agent or restart Xray siblings.
            from app.node_operations import expire_stale_node_operation
            await expire_stale_node_operation(db, self.node_uuid)
            operation = (await db.execute(select(node_agent_operations).where(
                node_agent_operations.c.node_uuid == self.node_uuid
            ))).mappings().one_or_none()
            should_retry = (operation is not None
                            and operation["phase"] in {"queued", "request"}
                            and time.monotonic() - self._last_sent_operation_at >= 30)
            if (operation and operation["status"] in {"pending", "queued", "running"}
                    and (operation["generation"] > self._last_sent_operation_generation or should_retry)
                    and ("node.release.v1" if operation["action"] == "update"
                         else "node.reconnect.v1") in self._session_capabilities
                    and not (operation["action"] == "reconnect" and operation["status"] == "running")):
                credential = {}
                if operation["action"] == "update":
                    from app.node_registry_settings import transport_registry
                    try:
                        credential = await transport_registry(db, self.node_uuid, operation["image"])
                    except ValueError:
                        # This saved per-Node repository is no longer approved;
                        # never send a partially authorized pull target.
                        credential = None
                if credential is not None:
                    await self.outgoing.put(new_message(
                        "node_action", self.node_uuid, core_id="node/runtime",
                        generation=operation["generation"], operation=operation["action"],
                        payload={"operation_id": operation["operation_id"],
                                 "action": operation["action"], "image": operation["image"] or "",
                                 **credential},
                    ))
                    self._last_sent_operation_generation = operation["generation"]
                    self._last_sent_operation_at = time.monotonic()

            # The experimental Core does not depend on either AWG or Xray
            # capabilities. Only the exact private pilot can be delivered.
            if BLAZE_CAPABILITY in node_capabilities and BLAZE_CAPABILITY in self._session_capabilities:
                table = node_agent_blazecore_desired
                blaze = (await db.execute(select(table).where(
                    table.c.node_uuid == self.node_uuid))).mappings().one_or_none()
                compatible = (not blaze or blaze["action"] != "deploy" or not valid_blaze_image(blaze["image"])
                              or (BLAZE_MANAGEMENT_CAPABILITY in node_capabilities
                                  and BLAZE_MANAGEMENT_CAPABILITY in self._session_capabilities
                                  and (blaze["image"] == BLAZE_STABLE_IMAGE
                                       or (BLAZE_RELEASE_SELECTION_CAPABILITY in node_capabilities
                                           and BLAZE_RELEASE_SELECTION_CAPABILITY in self._session_capabilities))))
                if blaze and compatible and blaze["generation"] > self._last_sent_blaze_generation:
                    payload = {"configured": True, "generation": blaze["generation"], "action": blaze["action"]}
                    if (blaze["action"] == "deploy" and valid_blaze_image(blaze["image"])
                            and blaze["config"] == blaze_pilot_config(blaze["image"])):
                        payload.update(image=blaze["image"], config=blaze["config"])
                    elif blaze["action"] != "stop" or blaze["config"] is not None or blaze["image"] is not None:
                        # Stored state may be corrupt or from an unsupported version.
                        payload = None
                    if payload is not None:
                        await self.outgoing.put(new_message(
                            "desired", self.node_uuid, core_id=BLAZE_CORE_ID,
                            generation=int(blaze["generation"]), operation=blaze["action"], payload=payload,
                        ))
                        self._last_sent_blaze_generation = int(blaze["generation"])
                    else:
                        await db.execute(update(table).where(
                            table.c.node_uuid == self.node_uuid,
                            table.c.generation == blaze["generation"],
                        ).values(runtime_status="error", last_error="blazecore_invalid_config",
                                 reported_at=datetime.now(UTC)))
                        await db.commit()
                        self._last_sent_blaze_generation = int(blaze["generation"])

            # AWG is independent from Xray and sent only to an approved Node
            # that has explicitly advertised an accepted AWG capability.
            if ("awg.protobuf.binary" not in node_capabilities or
                    "awg.protobuf.binary" not in self._session_capabilities):
                return
            awg = (
                (await db.execute(select(node_agent_awg_desired).where(
                    node_agent_awg_desired.c.node_uuid == self.node_uuid
                ))).mappings().one_or_none()
            )
            if not awg or awg["generation"] <= self._last_sent_awg_generation:
                return
            if requires_peer_endpoint(awg["config"]) and (
                AWG_ENDPOINT_CAPABILITY not in node_capabilities
                or AWG_ENDPOINT_CAPABILITY not in self._session_capabilities
            ):
                return
            await self.outgoing.put(new_message(
                "desired", self.node_uuid, core_id="awg/default",
                generation=int(awg["generation"]), operation=awg["action"],
                payload={
                    "configured": True,
                    "generation": awg["generation"],
                    "action": awg["action"],
                    "config": awg["config"],
                },
            ))
            self._last_sent_awg_generation = int(awg["generation"])

    async def publisher(self) -> None:
        """Send desired changes and bounded protobuf heartbeats (no text ping)."""
        elapsed = 0
        try:
            while not self.stopped.is_set():
                if self._started:
                    await self.push_desired()
                    if elapsed >= 12 and not self.outgoing.full():
                        await self.outgoing.put(new_message("ping", self.node_uuid))
                        elapsed = 0
                try:
                    await asyncio.wait_for(self.stopped.wait(), timeout=4)
                except TimeoutError:
                    elapsed += 4
        except (HTTPException, ValueError):
            self.stopped.set()
        except Exception as exc:
            # Never include payloads, credentials or subscription tokens in
            # transport logs. The exception class is enough to investigate.
            emit("node.wss", node_uuid=self.node_uuid, outcome="publisher_error")
            logger.error("Node WSS publisher stopped unexpectedly (%s)", type(exc).__name__)
            self.stopped.set()

    async def outputs(self) -> AsyncIterator[pb.Envelope]:
        while not self.stopped.is_set():
            try:
                message = await asyncio.wait_for(self.outgoing.get(), timeout=3)
            except TimeoutError:
                continue
            if message is None:
                return
            yield message

    async def close(self) -> None:
        self.stopped.set()
