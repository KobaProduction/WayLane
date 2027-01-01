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
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import UTC, datetime

from fastapi import HTTPException
from google.protobuf.json_format import MessageToDict, ParseDict
from pydantic import ValidationError as ReplacementValidationError
from sqlalchemy import case, select, update
from sqlalchemy.exc import DBAPIError, SQLAlchemyError, TimeoutError as SQLAlchemyTimeoutError

from app.blazecore_control.domain.archive import decode_archive_config
from app.blazecore_control.domain.official import (
    OFFICIAL_IMAGE_CAPABILITY,
    decode_official_config,
    is_official_namespace,
    official_seed,
)
from app.blazecore_control.domain.release import (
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
from app.blazecore_grants.application import RENEW_SECONDS, BlazeSyncAttempt, BlazeSyncKey
from app.blazecore_native_gate.adapters.document import BLAZE_DOCUMENT_CAPABILITY, BLAZE_NATIVE_CAPABILITY
from app.blazecore_peer_usage.domain import PeerReceipt, confirmed_samples
from app.blazecore_profile.adapters import document_profile_payload, mark_profile_error, profile_payload
from app.blazecore_profile.domain import BLAZE_PROFILE_CAPABILITY, BLAZE_SWAP_CAPABILITY
from app.blazecore_replacement.adapters import SqlReplacement
from app.blazecore_replacement.adapters.grant_reconciliation import GrantObservation, observe_grants
from app.blazecore_replacement.adapters.guard import replacement_switching
from app.blazecore_replacement.domain import (
    ACTIVATION as BLAZE_REPLACE_ACTIVATION,
    ARCHIVE_CAPABILITY as BLAZE_ARCHIVE_CAPABILITY,
    Conflict as ReplacementConflict,
)
from app.blazecore_usage.adapters import (
    BLAZE_ACCESS_CAPABILITY,
    SCOPED_USAGE,
    BlazeAccessReport,
    BlazeAccountingError,
    blaze_credential_digest,
    build_blaze_grants,
    invalidate_blaze_billing,
    lock_running_blaze,
    record_blaze_report,
    remember_issued_grants,
)
from app.controlpb import control_pb2 as pb
from app.core_configs_catalog.adapters.scoped_grants import (
    REALITY_XHTTP_CAPABILITY,
    TAGGED_CAPABILITY,
    requires_scopes,
    scoped_grants,
    scoped_request,
    supports_reality_xhttp,
)
from app.core_configs_catalog.adapters.tunnel_grants import tunnel_grants
from app.core_configs_catalog.adapters.wireguard_inventory import (
    PEER_CAPABILITIES,
    native_interfaces,
    previous_interfaces,
)
from app.core_runtime.adapters import connections, node_commands as core_commands, switching
from app.core_wireguard_deployment.adapters import SqlWireGuardSubnetInventory
from app.core_wireguard_deployment.domain import PEER_CAPABILITY, PEER_REPORT_TTL, PEER_USAGE
from app.db.base import SessionLocal
from app.db.core_occupancy import power_in_flight, switching as switch_pending
from app.db.crud.wireguard import reconcile_wireguard_subnets
from app.db.models import (
    node_agent_blazecore_desired,
    node_agent_blazecore_profiles,
    node_agent_operations,
    node_agent_registrations,
    node_agent_xray_desired,
)
from app.db.node_machine_metrics import stored_machine_metrics
from app.db.tls import tls_presets
from app.models.blazecore_profile import BlazeProfileResult
from app.models.node_telemetry import Heartbeat
from app.nats.node_presence import core_progress, registration_changed
from app.node_core_results.adapters import SQLResultStore
from app.node_core_results.application import accept_result
from app.node_core_results.domain import CoreResult, VerifiedBlazeRelease
from app.node_enrollment.domain import active_capabilities, classic_hostname_adoption
from app.node_oci_settings.adapters.ghcr import AGENT_PULL_CAPABILITY, PULL_CAPABILITY, pull_grant
from app.node_subscription_sync.domain import MANUAL_SYNC_ACTION, MANUAL_SYNC_CAPABILITY
from app.observability.operations import emit
from app.tls_material.adapters.xray import PRIVATE_TLS_CAPABILITY, supports_private_tls
from app.xray_admission_projection.adapters import MAX_MANAGED_INBOUNDS, managed_inbound_tags
from app.xray_control.domain import AgentDesired
from app.xray_control.ports import AgentExchange
from app.xray_release_install.adapters import SqlInstall as SqlXrayInstall
from app.xray_release_install.adapters.wire import (
    KIND as XRAY_INSTALL_KIND,
    RESULT as XRAY_INSTALL_RESULT,
    payload as xray_install_payload,
    received as xray_install_received,
)
from app.xray_release_install.application import Install as XrayReleaseInstall
from app.xray_release_install.domain import (
    CAPABILITY as XRAY_INSTALL_CAPABILITY,
    OBSERVE_CAPABILITY as XRAY_INSTALL_OBSERVE,
    Conflict as XrayInstallConflict,
)

PROTOCOL_VERSION = 1
MAX_BINARY_FRAME = 2_000_000
CORE_ID = "xray/default"
RETIRED_AWG_CORE_ID = "awg/default"
_XRAY_SYNC_CAPABILITIES = frozenset({"xray.protobuf.binary", MANUAL_SYNC_CAPABILITY})
_XRAY_SYNC_ERRORS = frozenset({
    "xray_sync_invalid", "xray_sync_stale", "xray_sync_not_live",
    "xray_sync_unconfirmed", "xray_sync_failed",
})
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


def _xray_pin_payload(xray) -> dict[str, str]:
    pin = xray.get("release_install_image")
    return {"image_pin": pin} if pin else {}


SERVER_CAPABILITIES = [
    "node.cpu-usage.v1",
    core_commands.outbound_latency.CAPABILITY,
    PRIVATE_TLS_CAPABILITY,
    connections.CAPABILITY,
    BLAZE_ACCESS_CAPABILITY, BLAZE_PROFILE_CAPABILITY, OFFICIAL_IMAGE_CAPABILITY, TAGGED_CAPABILITY, PEER_CAPABILITY, SCOPED_USAGE, PEER_USAGE,
    core_commands.CAPABILITY, core_commands.PROGRESS, core_commands.POWER, core_commands.PREPARE,
    core_commands.PREPARE_CONFIG, PULL_CAPABILITY, AGENT_PULL_CAPABILITY, BLAZE_NATIVE_CAPABILITY,
    BLAZE_DOCUMENT_CAPABILITY, BLAZE_SWAP_CAPABILITY, REALITY_XHTTP_CAPABILITY, XRAY_INSTALL_CAPABILITY, XRAY_INSTALL_OBSERVE,
]


def lease_frames(operation: str, payload: dict):
    if operation != "peers":
        yield payload
        return
    # One atomic snapshot, including the empty (revoke all) case. Even 512
    # full IPv6 route lists fit both the protobuf and Node JSON frame bounds.
    peers = payload["peers"]
    parts = max(1, (len(peers) + 511) // 512)
    for index in range(parts):
        yield {**payload, "part": index + 1, "parts": parts, "peers": peers[index * 512:(index + 1) * 512]}


class AgentBinarySession:
    def __init__(
        self, node_uuid: str, secret: str, *, xray_exchange: Callable[..., AgentExchange] | None = None,
        record_usage: Callable[..., Awaitable[None]] | None = None,
    ):
        if xray_exchange is None:
            # Keep internal direct-session callers working without importing the router package.
            from app.xray_resources.adapters import sql_agent_exchange

            xray_exchange = sql_agent_exchange
        self._xray_exchange = xray_exchange
        self._record_usage = record_usage
        self.node_uuid = node_uuid
        self._secret = secret
        self._started = False
        self._reset_xray_delivery()
        self._reset_blaze_delivery()
        self._last_sent_operation_generation = 0
        self._last_sent_operation_at = 0.0
        self._grant_retry_after = 0.0
        self._session_capabilities: set[str] = set()
        self._observe_power_at = 0.0
        self._last_seen_ids: set[str] = set()
        self.outgoing: asyncio.Queue[pb.Envelope | None] = asyncio.Queue(maxsize=8)
        self.stopped = asyncio.Event()
        self._switch_active = False
        self._receipt_ready = asyncio.Event()

    def _reset_xray_delivery(self) -> None:
        self._checked_install = False
        self._report_xray_state = True
        self._last_xray_state = None
        self._last_sent_generation = 0
        self._last_sent_xray_sync = 0
        self._last_xray_release_install: tuple[str, str, int] | None = None
        self._xray_preparation_retry_generation: int | None = None

    def _reset_blaze_delivery(self) -> None:
        self._last_sent_blaze_generation = 0
        self._last_sent_official_blaze: tuple[int, str, str] | None = None
        self._archive_blaze_generation: int | None = None
        self._blaze_report: tuple[int, BlazeAccessReport, float] | None = None
        self._retry_blaze_settlement = False
        self._blaze_sync: BlazeSyncAttempt | None = None
        self._scope_attempts: dict[str, BlazeSyncAttempt] = {}
        self._peer_attempt: BlazeSyncAttempt | None = None
        self._peer_receipt: PeerReceipt | None = None
        self._blaze_retired_epochs: set[str] = set()
        self._blaze_profile_sent: tuple[int, int, str] | None = None
        self._plan_sent: str | None = None

    async def receive(self, message: pb.Envelope) -> None:
        if not self._accept_envelope(message):
            return
        if not self._started:
            await self._receive_hello(message)
            return
        await check_agent(self.node_uuid, self._secret)
        if message.kind == "ping":
            await self.outgoing.put(new_message("pong", self.node_uuid))
            return
        if message.kind == "pong":
            return
        handler = self._handler(message.kind)
        await handler(message)
        if self._switch_active and message.kind in {
            "core_command_result", "result", "blazecore_plan_result", "blazecore_config_result",
        }:
            self._receipt_ready.set()

    def _handler(self, kind: str) -> Callable[[pb.Envelope], Awaitable[None]]:
        handlers = {
            "telemetry": self._receive_telemetry,
            "core_command_result": self._core_command_result,
            "core_progress": self._core_progress,
            "core_connections": self._receive_connections,
            "blazecore_plan_result": self._receive_blazecore_plan_result,
            "blazecore_config_result": self._receive_blazecore_config_result,
            "blazecore_access": self._receive_blazecore_access,
            XRAY_INSTALL_RESULT: self._receive_xray_release_install,
            "usage": self._receive_usage,
            "node_action_report": self._receive_node_action_report,
            "result": self._receive_result,
        }
        handler = handlers.get(kind)
        if handler is None:
            raise ValueError("unsupported Agent message")
        return handler

    def _accept_envelope(self, message: pb.Envelope) -> bool:
        if message.protocol_version != PROTOCOL_VERSION or message.node_uuid != self.node_uuid:
            raise ValueError("binary control identity/version mismatch")
        if not message.message_id or len(message.message_id) > 64:
            raise ValueError("invalid message ID")
        if message.message_id in self._last_seen_ids:
            return False
        if len(self._last_seen_ids) > 512:
            self._last_seen_ids.clear()
        self._last_seen_ids.add(message.message_id)
        return True

    async def _receive_hello(self, message: pb.Envelope) -> None:
        if message.kind != "hello":
            raise ValueError("hello required before control traffic")
        await check_agent(self.node_uuid, self._secret)
        await self._open_session()
        self._started = True
        await self.outgoing.put(
            new_message(
                "hello_ack", self.node_uuid, payload={
                    "transport_protocol": "protobuf-v1", "binary_only": True,
                    "server_capabilities": SERVER_CAPABILITIES,
                }
            )
        )

    async def _open_session(self) -> None:
        # Fence presence updates from a superseded WSS reader.
        from app.node_lifecycle.adapters import complete_node_reconnect

        self._session_id = str(uuid.uuid4())
        node = node_agent_registrations
        async with SessionLocal() as db:
            await complete_node_reconnect(db, self.node_uuid)
            await db.execute(update(node).where(node.c.node_uuid == self.node_uuid).values(
                peer_observation={"session": self._session_id},
            ))
            await db.commit()

    async def _receive_telemetry(self, message: pb.Envelope) -> None:
        payload = MessageToDict(message.payload, preserving_proto_field_name=True)
        body = Heartbeat(node_uuid=uuid.UUID(self.node_uuid), **payload)
        self._session_capabilities = set(active_capabilities(body.capabilities))
        changes = self._heartbeat_changes(body)
        async with SessionLocal() as db:
            await db.execute(
                update(node_agent_registrations)
                .where(node_agent_registrations.c.node_uuid == self.node_uuid)
                .values(**changes)
            )
            await db.commit()
        await registration_changed(self.node_uuid)
        emit("node.heartbeat", node_uuid=self.node_uuid,
             stats_readonly="xray.stats.readonly" in self._session_capabilities,
             xray_supported="xray.protobuf.binary" in self._session_capabilities)
        self._report_xray_state = True

    def _heartbeat_changes(self, body) -> dict:
        changes = {
            "agent_version": body.node_version,
            "capabilities": active_capabilities(body.capabilities),
            "node_image": body.node_image,
            "last_seen_at": datetime.now(UTC),
        }
        if body.machine_metrics:
            metrics = body.machine_metrics.model_dump(exclude_none=True)
            changes["machine_metrics"] = stored_machine_metrics(metrics, changes["last_seen_at"])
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
        return changes

    async def _receive_blazecore_plan_result(self, message: pb.Envelope) -> None:
        if message.core_id != BLAZE_CORE_ID or not _DOCUMENT_CAPABILITIES <= self._session_capabilities:
            return
        from app.core_configs_catalog.adapters.apply_plan import receive

        data = MessageToDict(message.payload, preserving_proto_field_name=True)
        if not self._plan_sent or data.get("operation_id") != self._plan_sent:
            return
        async with SessionLocal() as db:
            await receive(db, self.node_uuid, message.generation, data)

    async def _receive_blazecore_config_result(self, message: pb.Envelope) -> None:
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
            if await replacement_switching(db, self.node_uuid):
                return
            await self._persist_profile_receipt(db, message.generation, receipt)

    async def _persist_profile_receipt(self, db, generation, receipt) -> None:
        from app.core_configs_catalog.adapters.document import is_document_source

        table = node_agent_blazecore_profiles
        scope = (table.c.node_uuid == self.node_uuid, table.c.generation == generation,
                 table.c.revision == receipt.revision)
        row = (await db.execute(select(table.c.encrypted_native_config, table.c.applied_revision).where(*scope))).first()
        if row is None:
            return
        ciphertext = row.encrypted_native_config
        if is_document_source(ciphertext) and not await self._finish_checked_profile_receipt(db, generation, receipt):
            return
        applied = ({"applied_revision": receipt.revision, "epoch": str(receipt.epoch),
                    "native_generation": receipt.native_generation} if receipt.status == "applied" else {})
        rebuild = applied and await self._lock_changed_pools(db, row)
        await db.execute(update(table).where(*scope).values(
            status=receipt.status, last_error=receipt.error_code, reported_at=datetime.now(UTC), **applied,
        ))
        if rebuild:
            await reconcile_wireguard_subnets(db)
        await db.commit()

    async def _lock_changed_pools(self, db, row) -> bool:
        current = native_interfaces(row.encrypted_native_config) if row.encrypted_native_config else ()
        if not current and not await previous_interfaces(db, self.node_uuid, row.applied_revision):
            return False
        await SqlWireGuardSubnetInventory(db).lock()
        return True

    async def _finish_checked_profile_receipt(self, db, generation, receipt) -> bool:
        from app.core_configs_catalog.adapters.apply_plan import finish, pending

        plan = await pending(db, self.node_uuid, generation)
        if (not _DOCUMENT_CAPABILITIES <= self._session_capabilities or not plan
                or plan["status"] != "queued" or plan["profile_revision"] + 1 != receipt.revision):
            return False
        if receipt.status == "applied" and not self._checked_receipt_matches(plan, receipt):
            return False
        await finish(db, self.node_uuid, generation, receipt.revision, receipt.status, receipt.error_code,
                     epoch=receipt.epoch, native_generation=receipt.native_generation)
        return True

    @staticmethod
    def _checked_receipt_matches(plan, receipt) -> bool:
        pin = plan["receipt"] or {}
        previous = int(pin.get("native_generation") or 0)
        if not previous or str(receipt.epoch) != pin.get("epoch"):
            return False
        current = int(receipt.native_generation)
        mode = pin.get("mode")
        if mode == "swap":
            # Node also accepts an explicit "unchanged" reply from Core and
            # verifies it against the live generation before reporting applied.
            empty_plan = pin.get("sections") == [] and pin.get("objects") == []
            return current > previous or (empty_plan and current == previous)
        return mode in {"patch", "unchanged"} and current == previous

    async def _receive_blazecore_access(self, message: pb.Envelope) -> None:
        self._require_blaze_access(message)
        from pydantic import ValidationError

        try:
            report = BlazeAccessReport.model_validate(
                MessageToDict(message.payload, preserving_proto_field_name=True))
        except ValidationError as exc:
            raise ValueError("invalid BlazeCore access snapshot") from exc
        self._require_report_capabilities(report)
        prior = self._blaze_report
        if not self._is_fresh_blaze_report(prior, message.generation, report):
            return
        received_at = datetime.now(UTC)
        if not await self._record_current_blaze_access(message.generation, report):
            return
        self._remember_blaze_report(prior, message.generation, report)
        if self._retry_blaze_settlement or prior is None or prior[:2] != (message.generation, report):
            await self._settle_blaze_replacement(observe_grants(message.generation, report, received_at))

    def _require_report_capabilities(self, report):
        if (report.peer_sync_id or report.peer_document_revision) and PEER_CAPABILITY not in self._session_capabilities:
            raise ValueError("Tunnel access was not negotiated")
        if (report.peer_traffic_ready or report.peer_usage is not None or report.peer_usage_gap) and PEER_USAGE not in self._session_capabilities:
            raise ValueError("Tunnel usage was not negotiated")
        if report.peer_usage_gap:
            logger.warning("Incomplete BlazeCore tunnel traffic for Node %s", self.node_uuid)
        if report.scopes is not None and TAGGED_CAPABILITY not in self._session_capabilities:
            raise ValueError("Inbound access was not negotiated")
        if any(s.usage for s in (report.scopes or {}).values()) and SCOPED_USAGE not in self._session_capabilities:
            raise ValueError("Inbound usage was not negotiated")

    async def _record_current_blaze_access(self, generation: int, report: BlazeAccessReport) -> bool:
        try:
            async with SessionLocal() as db:
                samples = confirmed_samples(self._peer_receipt, generation, report)
                accepted = await record_blaze_report(
                    db, self.node_uuid, generation, report, session=self._session_id, verify_scopes=self._verified_scopes,
                    peer_samples=samples, on_usage=registration_changed,
                    site_devices=self._peer_receipt.confirmed_sites() if self._peer_receipt and samples is not None else None,
                )
                if (accepted and self._peer_receipt and samples is not None
                        and str(report.peer_sync_id) == self._peer_receipt.sync_id):
                    self._peer_receipt.retired.clear()
                return accepted
        except (SQLAlchemyError, BlazeAccountingError) as exc:
            # A failed optional diagnostic/accounting write must stop lease renewal,
            # not terminate otherwise healthy control.
            self._blaze_report = None
            logger.warning("BlazeCore access observation unavailable (%s)", type(exc).__name__)
            return False

    async def _verified_scopes(self, db, generation, report, now):
        profile = await self._blaze_profile(db, generation, lock=True)
        if not profile or not await self._blaze_profile_allows_grants(db, profile, report, now):
            return []
        grants = await scoped_grants(db, profile, report.scopes, now)
        rows = []
        for tag, scope in report.scopes.items():
            attempt = self._scope_attempts.get(tag)
            if not attempt or not scope.applied_sync_id or str(scope.applied_sync_id) != attempt.sync_id:
                continue
            revision = profile["revision"]
            key = self._grant_key(generation, report, (tag, str(revision), report.runtime_generation), grants[tag])
            if key == attempt.key and int(scope.revision) == int(attempt.revision) + 1:
                rows.extend(self._verified_subjects(tag, scope, revision, attempt, grants[tag], now))
        return rows

    @staticmethod
    def _verified_subjects(tag, scope, revision, attempt, grants, now):
        if scope.active != len(grants) or len(grants) != len(attempt.expiries):
            return []
        allowed = {grant["subscription_uuid"]: (grant, expiry)
                   for grant, expiry in zip(grants, attempt.expiries, strict=True)}
        rows = []
        for subject, up, down, expiry in scope.usage:
            grant, issued = allowed.get(str(subject), (None, None))
            if grant and int(expiry) == issued and issued > now.timestamp():
                rows.append((tag, subject, revision, blaze_credential_digest(grant), up, down, issued))
        return rows

    async def _settle_blaze_replacement(self, seen: GrantObservation) -> None:
        self._retry_blaze_settlement = False
        if BLAZE_REPLACE_ACTIVATION not in self._session_capabilities:
            return
        try:
            async with SessionLocal() as db:
                await SqlReplacement(db).finish_access(self.node_uuid, seen)
        except SQLAlchemyError:
            # Retry only on a newly accepted observation, never replay cached lease evidence.
            self._retry_blaze_settlement = True
        except ReplacementConflict:
            return

    def _require_blaze_access(self, message: pb.Envelope) -> None:
        if (message.core_id != BLAZE_CORE_ID or message.generation <= 0
                or message.generation > self._last_sent_blaze_generation
                or not {BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY}
                <= self._session_capabilities):
            raise ValueError("BlazeCore access was not negotiated")

    def _is_fresh_blaze_report(self, prior, generation, report) -> bool:
        if str(report.epoch) in self._blaze_retired_epochs:
            return False
        if prior and prior[0] == generation and prior[1].epoch == report.epoch:
            return (int(report.revision) >= int(prior[1].revision)
                    and int(report.runtime_generation) >= int(prior[1].runtime_generation))
        return True

    def _remember_blaze_report(self, prior, generation, report) -> None:
        if prior and prior[1].epoch != report.epoch:
            if len(self._blaze_retired_epochs) >= 64:
                raise ValueError("too many BlazeCore runtime epochs in this session")
            self._blaze_retired_epochs.add(str(prior[1].epoch))
        self._blaze_report = (generation, report, time.monotonic())

    async def _receive_connections(self, message: pb.Envelope) -> None:
        if connections.CAPABILITY not in self._session_capabilities or not 0 < message.generation < 2147483647:
            raise ValueError("unnegotiated connection snapshot")
        if message.core_id not in (CORE_ID, BLAZE_CORE_ID):
            raise ValueError("invalid connection source")
        engine = message.core_id.split("/")[0]
        payload = MessageToDict(message.payload, preserving_proto_field_name=True)
        await connections.receive(self.node_uuid, engine, message.generation, payload)

    async def _receive_usage(self, message: pb.Envelope) -> None:
        if (message.core_id != CORE_ID or message.generation != 0
                or "xray.protobuf.binary" not in self._session_capabilities
                or "xray.stats.readonly" not in self._session_capabilities
                or self._record_usage is None):
            raise ValueError("Xray usage report was not negotiated")
        async with SessionLocal() as db:
            await self._record_usage(db, self.node_uuid, MessageToDict(message.payload, preserving_proto_field_name=True))

    async def _receive_node_action_report(self, message: pb.Envelope) -> None:
        if message.core_id != "node/runtime" or not (
            {"node.release.v1", "node.reconnect.v1"} & self._session_capabilities
        ):
            raise ValueError("Node lifecycle report was not negotiated")
        from pydantic import ValidationError

        from app.models.node_operations import NodeOperationReport
        from app.node_lifecycle.adapters import accept_node_operation_report
        try:
            report = NodeOperationReport.model_validate(
                MessageToDict(message.payload, preserving_proto_field_name=True)
            )
        except ValidationError as exc:
            raise ValueError("Invalid private Node release report") from exc
        async with SessionLocal() as db:
            await accept_node_operation_report(db, self.node_uuid, message.generation, report)

    async def _receive_result(self, message: pb.Envelope) -> None:
        self._validate_core_result(message)
        if message.core_id == RETIRED_AWG_CORE_ID:
            await self.outgoing.put(new_message(
                "ack", self.node_uuid, generation=message.generation, core_id=message.core_id, status="stale",
            ))
            return
        await self._record_core_result(message)

    async def _record_core_result(self, message: pb.Envelope) -> None:
        core = "xray" if message.core_id == CORE_ID else "blazecore"
        if message.operation == MANUAL_SYNC_ACTION and not self._matches_manual_xray_report(message):
            await self._send_result_ack(message, core, "stale")
            return
        if core == "blazecore" and message.generation == self._archive_blaze_generation:
            await self._send_result_ack(message, core, "stale")
            return
        if not self._matches_official_blaze_result(message):
            await self._send_result_ack(message, core, "stale")
            return
        result = self._reported_core_result(message, core)
        async with SessionLocal() as db:
            if not await accept_result(SQLResultStore(db), result):
                await self._send_result_ack(message, core, "stale")
                return
        await self._send_result_ack(message, core, "accepted")
        await core_progress(self.node_uuid, core, message.generation, "changed")

    def _matches_official_blaze_result(self, message: pb.Envelope) -> bool:
        if message.core_id != BLAZE_CORE_ID or message.status != "running":
            return True
        sent = self._last_sent_official_blaze
        if sent is None or message.generation != sent[0]:
            return not message.HasField("payload") or not ({"image", "version"} & message.payload.keys())
        return self._verified_official_release(message) is not None

    def _verified_official_release(self, message: pb.Envelope) -> VerifiedBlazeRelease | None:
        if message.core_id != BLAZE_CORE_ID or message.status != "running":
            return None
        sent = self._last_sent_official_blaze
        if sent is None or message.generation != sent[0] or message.generation != self._last_sent_blaze_generation:
            return None
        if OFFICIAL_IMAGE_CAPABILITY not in self._session_capabilities or not message.HasField("payload"):
            return None
        if dict(message.payload) != {"image": sent[1], "version": sent[2]}:
            return None
        return VerifiedBlazeRelease(sent[1], sent[2])

    def _reported_core_result(self, message: pb.Envelope, core) -> CoreResult:
        return CoreResult(
            self.node_uuid, core, message.core_id, message.generation, message.status,
            self._core_error_code(message), message.operation, self._verified_official_release(message),
        )

    def _matches_manual_xray_report(self, message: pb.Envelope) -> bool:
        return (message.core_id == CORE_ID and _XRAY_SYNC_CAPABILITIES <= self._session_capabilities
                and message.generation == self._last_sent_xray_sync
                and message.status in {"running", "error", "requires_restart"}
                and not (message.status == "running" and message.error_code))

    @staticmethod
    def _core_error_code(message: pb.Envelope) -> str:
        if message.operation != MANUAL_SYNC_ACTION or message.status == "running":
            return message.error_code
        return message.error_code if message.error_code in _XRAY_SYNC_ERRORS else "xray_sync_failed"

    async def _send_result_ack(self, message: pb.Envelope, core: str, status: str) -> None:
        outcome = "stale" if status == "stale" else message.status
        emit("node.core.result", node_uuid=self.node_uuid, core=core, generation=message.generation, outcome=outcome)
        await self.outgoing.put(new_message(
            "ack", self.node_uuid, generation=message.generation, core_id=message.core_id, status=status,
        ))

    def _validate_core_result(self, message: pb.Envelope) -> None:
        if message.core_id not in (CORE_ID, RETIRED_AWG_CORE_ID, BLAZE_CORE_ID) or message.generation <= 0:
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

    def _available_blaze_report(self, capabilities):
        if not capabilities <= self._session_capabilities:
            return None
        report = self._blaze_report
        return report if report is not None and time.monotonic() - report[2] <= PEER_REPORT_TTL else None

    async def _push_blaze_profile(self) -> None:
        needed = {BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY, BLAZE_PROFILE_CAPABILITY}
        current = self._available_blaze_report(needed)
        modern = _DOCUMENT_CAPABILITIES <= self._session_capabilities
        if current is None or (not modern and BLAZE_NATIVE_CAPABILITY not in self._session_capabilities):
            return
        generation, report, _ = current
        async with SessionLocal() as db:
            if await lock_running_blaze(db, self.node_uuid, generation) is None:
                return
            if await replacement_switching(db, self.node_uuid):
                return
            delivery = await self._prepare_blaze_profile(db, generation, report, modern)
        if delivery is None or self._blaze_report is not current:
            return
        key, payload = delivery
        await self.outgoing.put(new_message(
            "blazecore_config", self.node_uuid, core_id=BLAZE_CORE_ID,
            generation=generation, operation="reload", payload=payload,
        ))
        self._blaze_profile_sent = key

    async def _blaze_profile(self, db, generation, *, lock=False):
        table = node_agent_blazecore_profiles
        query = select(table).where(table.c.node_uuid == self.node_uuid, table.c.generation == generation)
        if lock:
            query = query.with_for_update()
        return (await db.execute(query)).mappings().one_or_none()

    async def _prepare_blaze_profile(self, db, generation, report, modern):
        from app.core_configs_catalog.adapters.apply_plan import pending

        profile = await self._blaze_profile(db, generation, lock=True)
        plan = await pending(db, self.node_uuid, generation)
        if await self._maybe_send_blaze_profile_check(db, generation, modern, plan, report):
            return None
        queued = bool(plan and plan["status"] == "queued")
        profile = await self._choose_blaze_profile(db, generation, profile, plan, queued, modern)
        if profile is None or not await self._refresh_blaze_certificate(db, generation, profile, queued):
            return None
        key = (generation, profile["revision"], str(report.epoch))
        if profile["status"] == "error" or self._blaze_profile_sent == key:
            return None
        payload = await self._render_blaze_profile(db, generation, profile, plan, queued)
        if payload is None:
            return None
        await db.commit()
        return key, payload

    async def _maybe_send_blaze_profile_check(self, db, generation, modern, plan, report) -> bool:
        if not modern or not plan or plan["status"] != "checking" or plan["operation_id"] == self._plan_sent:
            return False
        from app.tls_material.adapters.vault import decrypt_private_key

        request = json.loads(decrypt_private_key(plan["candidate"]))
        request["operation_id"] = plan["operation_id"]
        if not supports_reality_xhttp(request, self._session_capabilities):
            return await self._reject_document_check(db, generation, plan, "profile_unavailable")
        if (scoped_request(request) and report.scopes is None) or (report.scopes is not None and request["ports"]):
            return await self._reject_document_check(db, generation, plan, "profile_restart_required")
        request["allow_swap"] = True
        await db.commit()
        await self.outgoing.put(new_message(
            "blazecore_config", self.node_uuid, core_id=BLAZE_CORE_ID,
            generation=generation, operation="check", payload=request,
        ))
        self._plan_sent = plan["operation_id"]
        return True

    async def _reject_document_check(self, db, generation, plan, error_code):
        from app.core_configs_catalog.adapters.apply_plan import receive

        await receive(db, self.node_uuid, generation, {
            "operation_id": plan["operation_id"], "error_code": error_code,
        })
        return True

    async def _choose_blaze_profile(self, db, generation, profile, plan, queued, modern):
        from app.core_configs_catalog.adapters.apply_plan import finish
        from app.core_configs_catalog.adapters.document import is_document_source

        if queued and (profile is None or profile["status"] != "pending"
                       or plan["profile_revision"] + 1 != profile["revision"]):
            # The confirmed revision was superseded; never deliver an unbound pending revision.
            await finish(db, self.node_uuid, generation, plan["profile_revision"] + 1, "error", "stale_profile")
            await self._reject_superseded_profile(db, profile)
            return None
        if profile is None:
            await db.commit()
            return None
        tagged = is_document_source(profile.get("encrypted_native_config"))
        if queued and (not tagged or not modern):
            await finish(db, self.node_uuid, generation, profile["revision"], "error", "profile_restart_required")
            await mark_profile_error(db, profile, "profile_restart_required")
            return None
        if not queued and (tagged or BLAZE_NATIVE_CAPABILITY not in self._session_capabilities):
            return None  # No implicit rerender or legacy conversion after a document result.
        return dict(profile)

    async def _reject_superseded_profile(self, db, profile) -> None:
        if profile is not None and profile["status"] == "pending":
            await mark_profile_error(db, profile, "stale_profile")
        else:
            await db.commit()

    async def _refresh_blaze_certificate(self, db, generation, profile, queued) -> bool:
        from app.core_configs_catalog.adapters.apply_plan import finish

        if not profile["ports"]:
            return True
        revision = await db.scalar(select(tls_presets.c.revision).where(tls_presets.c.id == profile["preset_id"]))
        if revision is None or revision == profile["certificate_revision"]:
            return True
        if queued:
            await finish(db, self.node_uuid, generation, profile["revision"], "error", "stale_profile")
            await mark_profile_error(db, profile, "stale_profile")
            return False
        if profile["revision"] >= BLAZE_MAX_GENERATION:
            await mark_profile_error(db, profile, "profile_unavailable")
            return False
        await self._stage_blaze_certificate_revision(db, profile, revision)
        return True

    async def _stage_blaze_certificate_revision(self, db, profile, revision) -> None:
        values = {"revision": profile["revision"] + 1, "certificate_revision": revision,
                  "status": "pending", "epoch": None, "native_generation": None}
        table = node_agent_blazecore_profiles
        await db.execute(update(table).where(table.c.node_uuid == self.node_uuid).values(
            **values, last_error=None, reported_at=None, updated_at=datetime.now(UTC),
        ))
        await invalidate_blaze_billing(db, self.node_uuid)
        profile.update(values)

    async def _render_blaze_profile(self, db, generation, profile, plan, queued):
        from app.core_configs_catalog.adapters.apply_plan import finish

        try:
            payload = await (document_profile_payload if queued else profile_payload)(db, profile)
            if queued:
                if not supports_reality_xhttp(payload, self._session_capabilities):
                    raise ValueError("Node does not support managed REALITY with XHTTP")
                self._bind_confirmed_blaze_candidate(plan, payload)
        except ValueError:
            if queued:
                await finish(db, self.node_uuid, generation, profile["revision"], "error", "profile_preflight")
            await mark_profile_error(db, profile, "profile_preflight")
            return None
        return payload

    @staticmethod
    def _bind_confirmed_blaze_candidate(plan, payload):
        from app.tls_material.adapters.vault import decrypt_private_key

        receipt = plan["receipt"] or {}
        mode = receipt.get("mode")
        if (not plan["candidate"] or payload != json.loads(decrypt_private_key(plan["candidate"]))
                or mode not in {"unchanged", "swap", "patch"} or not receipt.get("epoch") or not receipt.get("native_generation")):
            raise ValueError("Invalid or changed confirmed candidate")
        payload.update(operation_id=plan["operation_id"], expected_mode=mode,
                       expected_epoch=receipt["epoch"], expected_runtime=receipt["native_generation"])

    async def _push_tunnel_peers(self) -> None:
        current = self._available_blaze_report(PEER_CAPABILITIES)
        if current is None or self.outgoing.full():
            return
        generation, report, _ = current
        async with SessionLocal() as db:
            if await lock_running_blaze(db, self.node_uuid, generation, editing=True) is None:
                return
            profile = await self._blaze_profile(db, generation, lock=True)
            revision = await self._tunnel_revision(db, profile, report)
            if revision is None:
                return
            grants = await tunnel_grants(db, profile, datetime.now(UTC))
            if grants and "blazecore.peer-site.v1" not in self._session_capabilities:
                grants = [grant for grant in grants if "site" not in grant]
            if grants and not report.can_meter_peers:
                return
            await db.commit()
        if self._blaze_report is current and grants is not None:
            await self._send_tunnel_peers(generation, report, revision, grants)

    async def _tunnel_revision(self, db, profile, report):
        if not profile or not profile["source_config_id"] or profile["ports"] or profile["status"] != "applied":
            return None
        if profile["revision"] != profile["applied_revision"] or profile["epoch"] != str(report.epoch):
            return None
        revision = str(profile["revision"])
        if profile["native_generation"] != report.runtime_generation:
            if report.peer_profile_revision != revision or int(profile["native_generation"] or 0) >= int(report.runtime_generation):
                return None
            table = node_agent_blazecore_profiles
            await db.execute(update(table).where(
                table.c.node_uuid == self.node_uuid, table.c.generation == profile["generation"],
                table.c.revision == profile["revision"], table.c.epoch == str(report.epoch),
            ).values(native_generation=report.runtime_generation))
        return revision

    async def _send_tunnel_peers(self, generation, report, revision, grants):
        identities = [(g["inbound"], g["public_key"], g["allowed_ips"], g.get("peer_id"), g.get("site")) for g in grants]
        key = self._sync_key(generation, report, revision, identities)
        payload = {"profile_revision": revision, "peers": grants}
        attempt = await self._send_leases(
            key, report, "peers", payload, self._peer_attempt, report.peer_sync_id,
        )
        if attempt is not self._peer_attempt:
            self._peer_attempt = attempt
            self._peer_receipt = PeerReceipt.issued(
                attempt.sync_id, generation, key.epoch, report.runtime_generation, revision, grants, self._peer_receipt, int(time.time()),
            )

    async def _push_blaze_access(self) -> None:
        current = self._available_blaze_report({BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY})
        if current is None:
            return
        generation, report, _ = current
        now = datetime.now(UTC)
        if report.scopes is not None:
            return await self._push_scoped_access(current, now)
        async with SessionLocal() as db:
            if await lock_running_blaze(db, self.node_uuid, generation) is None:
                return
            delivery = await self._prepare_blaze_access(db, generation, report, now)
        # A concurrent reader may have observed a newer epoch while the DB was queried.
        if delivery is None or self._blaze_report is not current:
            return
        grants, profile_revision, sync_id, key = delivery
        await self.outgoing.put(new_message(
            "blazecore_sync", self.node_uuid, core_id=BLAZE_CORE_ID, generation=generation, operation="replace",
            payload={"epoch": str(report.epoch), "revision": report.revision, "grants": grants,
                     **({"profile_revision": profile_revision, "sync_id": sync_id} if profile_revision else {})},
        ))
        self._blaze_sync = BlazeSyncAttempt(key, report.revision, time.monotonic(), sync_id)

    async def _push_scoped_access(self, current, now):
        generation, report, _ = current
        async with SessionLocal() as db:
            if await lock_running_blaze(db, self.node_uuid, generation) is None:
                return
            profile = await self._blaze_profile(db, generation)
            if not profile or not await self._blaze_profile_allows_grants(db, profile, report, now):
                return
            grants = await scoped_grants(db, profile, report.scopes, now)
        self._scope_attempts = {k: v for k, v in self._scope_attempts.items() if k in grants}
        for tag, rows in grants.items():
            if self._blaze_report is not current or self.outgoing.full():
                return
            await self._send_scope(generation, report, tag, rows, str(profile["revision"]))

    async def _send_scope(self, generation, report, tag, grants, revision):
        scope = report.scopes[tag]
        previous = self._scope_attempts.get(tag)
        # A zero count can predate our last delivery. Only a matching receipt confirms withdrawal.
        if not grants and not scope.active and previous is None:
            return
        key = self._grant_key(generation, report, (tag, revision, report.runtime_generation), grants)
        receipt = scope.applied_sync_id if scope.active == len(grants) else None
        payload = {"profile_revision": revision, "inbound": tag, "revision": scope.revision, "grants": grants}
        self._scope_attempts[tag] = await self._send_leases(
            key, report, "replace", payload, previous, receipt,
        )

    async def _send_leases(self, key: BlazeSyncKey, report: BlazeAccessReport, operation: str,
                           payload: dict, previous: BlazeSyncAttempt | None, receipt: uuid.UUID | None) -> BlazeSyncAttempt:
        grants = payload["peers"] if operation == "peers" else payload["grants"]
        expiries = tuple(int(g["expires_at"]) for g in grants)
        if previous and not previous.needs_refresh(key, expiries, str(receipt) if receipt else None, time.monotonic()):
            return previous
        sync_id = str(uuid.uuid4())
        payload.update(epoch=key.epoch, runtime_generation=report.runtime_generation, sync_id=sync_id)
        for fragment in lease_frames(operation, payload):
            await self.outgoing.put(new_message(
                "blazecore_sync", self.node_uuid, core_id=BLAZE_CORE_ID,
                generation=key.generation, operation=operation, payload=fragment,
            ))
        revision = payload.get("revision", report.runtime_generation)
        return BlazeSyncAttempt(key, revision, time.monotonic(), sync_id, expiries)

    async def _blaze_profile_allows_grants(self, db, profile, report, now) -> bool:
        if profile is None:
            return True
        if not (
            BLAZE_PROFILE_CAPABILITY in self._session_capabilities
            and profile["status"] == "applied"
            and profile["applied_revision"] == profile["revision"]
            and profile["epoch"] == str(report.epoch)
            and profile["native_generation"] == report.runtime_generation
        ):
            return False
        if not profile["ports"]:
            return True
        certificate = (await db.execute(select(
            tls_presets.c.revision, tls_presets.c.not_after,
        ).where(tls_presets.c.id == profile["preset_id"]))).one_or_none()
        expiry = certificate.not_after if certificate else None
        if expiry is not None and expiry.tzinfo is None:
            expiry = expiry.replace(tzinfo=UTC)
        return bool(certificate and certificate.revision == profile["certificate_revision"]
                    and expiry is not None and expiry > now)

    @staticmethod
    def _sync_key(generation, report, revision, identities) -> BlazeSyncKey:
        # Only the digest survives delivery. A session must not retain credentials.
        payload = json.dumps([revision, identities], separators=(",", ":")).encode()
        return BlazeSyncKey(generation, str(report.epoch), hashlib.sha256(payload).hexdigest())

    @classmethod
    def _grant_key(cls, generation, report, profile_revision, grants) -> BlazeSyncKey:
        identities = [(g["subscription_uuid"], g["credential_uuid"], g.get("credentials", [])) for g in grants]
        return cls._sync_key(generation, report, profile_revision, identities)

    def _blaze_grants_due(self, key, report, grants, active) -> bool:
        previous = self._blaze_sync
        if previous is None or previous.key != key:
            return True
        if previous.revision == report.revision:
            interval = 10
        else:
            shorter = any(active.get(g["subscription_uuid"], 0) > int(g["expires_at"]) for g in grants)
            mismatched_subjects = set(active) != {g["subscription_uuid"] for g in grants}
            mismatched_receipt = previous.sync_id is not None and str(report.applied_sync_id) != previous.sync_id
            interval = 0 if shorter or mismatched_subjects or mismatched_receipt else RENEW_SECONDS
        return time.monotonic() - previous.sent_at >= interval

    async def _prepare_blaze_access(self, db, generation, report, now):
        profile = await self._blaze_profile(db, generation)
        profile_ready = await self._blaze_profile_allows_grants(db, profile, report, now)
        if requires_scopes(profile):
            profile_ready = False
        grants = await build_blaze_grants(db, self.node_uuid, generation, now,
            protocols=set(profile["ports"]) if profile else set()) if profile_ready else []
        profile_revision = str(profile["revision"]) if profile and profile_ready else None
        active = {str(s.subscription_uuid): int(s.expires_at) for s in report.subjects
                  if s.expires_at is not None and int(s.expires_at) > int(now.timestamp())}
        if not grants and not active:
            return None
        key = self._grant_key(generation, report, profile_revision, grants)
        if not self._blaze_grants_due(key, report, grants, active):
            return None
        return await self._remember_blaze_refresh(db, generation, report, now, grants, profile_revision, key, active)

    async def _remember_blaze_refresh(self, db, generation, report, now, grants, profile_revision, key, active):
        sync_id = str(uuid.uuid4()) if profile_revision else None
        if not await remember_issued_grants(
                db, self.node_uuid, generation, report.epoch, grants, now,
                access_revision=report.revision, profile_revision=profile_revision, sync_id=sync_id):
            # Never truncate or send the over-capacity desired grant set.
            grants = []
            key = self._grant_key(generation, report, profile_revision, grants)
            emit("node.blazecore.admission", node_uuid=self.node_uuid, outcome="epoch_capacity")
            if not active:
                return None
        await db.commit()
        return grants, profile_revision, sync_id, key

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

    async def _core_progress(self, message):
        if core_commands.PROGRESS not in self._session_capabilities:
            return
        engine = {CORE_ID: "xray", BLAZE_CORE_ID: "blazecore"}.get(message.core_id)
        if engine and message.status in ("stopping", "pulling", "verifying", "starting", "checking", "restarting", "checking_state"):
            await core_progress(self.node_uuid, engine, message.generation, message.status)

    async def _core_command_result(self, message):
        if core_commands.CAPABILITY not in self._session_capabilities:
            raise ValueError("Core commands not negotiated")
        if message.operation in {"disable", "enable"} and core_commands.POWER not in self._session_capabilities:
            raise ValueError("Core power not negotiated")
        payload = MessageToDict(message.payload, preserving_proto_field_name=True)
        async with SessionLocal() as db:
            if await core_commands.receive_result(db, self.node_uuid, message, payload) == "observe":
                self._observe_power_at = time.monotonic() + 15

    async def _prepare_grant(self, db, row, request) -> bool:
        if row["operation"] == "latency":
            return core_commands.outbound_latency.CAPABILITY in self._session_capabilities
        if row["operation"] != "prepare":
            return True
        if core_commands.PREPARE not in self._session_capabilities:
            return False
        if not await switching.add_candidate(db, self.node_uuid, row, request):
            return False
        if row["engine"] != "blazecore":
            return supports_private_tls(request.get("config"), self._session_capabilities)
        try:
            grant = await pull_grant(db, request["image"])
        except ValueError:
            return False
        if grant and PULL_CAPABILITY not in self._session_capabilities:
            return False
        request.update(grant)
        return True

    async def _observe_pending_install(self, db):
        if not self._checked_install and core_commands.PROGRESS in self._session_capabilities:
            self._checked_install = True
            if core_commands.PREPARE_CONFIG in self._session_capabilities:
                await core_commands.resume_switch_reset(db, self.node_uuid)
            pending = await core_commands.unconfirmed_install(db, self.node_uuid)
            if pending:
                await self.outgoing.put(new_message(
                    "core_command", self.node_uuid, core_id=CORE_ID, operation="observe_install",
                    generation=pending["generation"], payload={"operation_id": pending["operation_id"],
                                                              "request": pending["request"]},
                ))

    async def _observe_pending_power(self, db):
        if time.monotonic() < self._observe_power_at or core_commands.POWER not in self._session_capabilities:
            return
        self._observe_power_at = float("inf")
        async for row in core_commands.unconfirmed_power(db, self.node_uuid):
            await self.outgoing.put(new_message(
                "core_command", self.node_uuid, core_id=row["engine"] + "/default",
                generation=row["generation"], operation="observe_" + row["operation"],
                payload={"operation_id": row["operation_id"], "request": row["request"]},
            ))

    async def _prepare_power(self, db, row, request) -> bool:
        if row["operation"] not in {"disable", "enable"}:
            return True
        if core_commands.POWER not in self._session_capabilities:
            return False
        if row["engine"] != "xray" or row["operation"] != "enable":
            return True
        fields = node_agent_xray_desired.c
        query = select(node_agent_xray_desired).where(
            fields.node_uuid == self.node_uuid, fields.generation == row["generation"],
            fields.applied_generation == row["generation"], fields.runtime_status == "disabled",
        )
        current = (await db.execute(query)).mappings().one_or_none()
        if current is None:
            return False
        try:
            request.update(await self._subscription_projection(db, current, "enable"))
        except (ValueError, SQLAlchemyError):
            await db.rollback()
            return False
        return True

    async def _push_core_commands(self, db):
        if core_commands.CAPABILITY not in self._session_capabilities:
            return
        await self._observe_pending_install(db)
        await self._observe_pending_power(db)
        for row in await core_commands.claim(db, self.node_uuid):
            request = dict(row["request"])
            request.pop("review", None)
            if not await self._prepare_power(db, row, request) or not await self._prepare_grant(db, row, request):
                await core_commands.fail_preparation(db, row)
                continue
            await self.outgoing.put(new_message(
                "core_command", self.node_uuid, core_id=row["engine"] + "/default",
                generation=row["generation"], operation=row["operation"],
                payload={"operation_id": row["operation_id"], "request": request},
            ))

    async def _push_blaze_reconciliation(self):
        try:
            await self._push_blaze_profile()
            await self._push_tunnel_peers()
            await self._push_blaze_access()
        except SQLAlchemyError as exc:
            self._blaze_report = None
            logger.warning("BlazeCore lease reconciliation unavailable (%s)", type(exc).__name__)

    async def push_desired(self) -> None:
        if not self._started:
            return
        await check_agent(self.node_uuid, self._secret)
        async with SessionLocal() as db:
            if core_commands.PREPARE in self._session_capabilities:
                self._switch_active = await switching.advance(db, self.node_uuid)
            elif await switch_pending(db, self.node_uuid):
                # A downgraded session can update the Node but cannot resume a switch.
                await self._push_node_operation(db)
                return
        await self._push_blaze_reconciliation()
        async with SessionLocal() as db:
            node_capabilities = (await db.execute(select(
                node_agent_registrations.c.capabilities,
            ).where(node_agent_registrations.c.node_uuid == self.node_uuid))).scalar_one_or_none() or []
            await self._push_xray(db)
            await self._push_node_operation(db)
            await self._push_core_commands(db)
            await self._push_blaze_desired(db, node_capabilities)
        await self._push_xray_release_install()

    async def _receive_xray_release_install(self, message: pb.Envelope) -> None:
        if message.core_id != CORE_ID or not self._may_install_xray_release():
            return
        try:
            action, result = xray_install_received(message.operation, message.status,
                MessageToDict(message.payload, preserving_proto_field_name=True), message.error_code)
            if self._last_xray_release_install != (result.operation_id, action, message.generation):
                return
            async with SessionLocal() as db:
                outcome = await XrayReleaseInstall(SqlXrayInstall(db), int(time.time())).report(
                    self.node_uuid, message.generation, action, result,
                )
        except (XrayInstallConflict, ReplacementValidationError):
            return
        except SQLAlchemyError as exc:
            logger.warning("Xray release receipt unavailable (%s)", type(exc).__name__)
            return
        if outcome.phase == "running":
            self._last_sent_generation = max(self._last_sent_generation, outcome.target_generation)

    def _may_install_xray_release(self) -> bool:
        return {XRAY_INSTALL_CAPABILITY, XRAY_INSTALL_OBSERVE} <= self._session_capabilities

    async def _push_xray_release_install(self) -> None:
        if not self._may_install_xray_release():
            return
        try:
            ready = await self._reserved_xray_release()
        except XrayInstallConflict:
            return
        except SQLAlchemyError as exc:
            logger.warning("Xray release delivery unavailable (%s)", type(exc).__name__)
            return
        if ready is None:
            return
        op, action = ready
        key = (op.operation_id, action, op.baseline.generation)
        self._last_xray_release_install = key
        await self.outgoing.put(new_message(XRAY_INSTALL_KIND, self.node_uuid, core_id=CORE_ID,
            generation=op.baseline.generation, operation=action, payload=xray_install_payload(op, action)))

    async def _reserved_xray_release(self):
        async with SessionLocal() as db:
            store = SqlXrayInstall(db)
            op = await store.current(self.node_uuid)
            if op is None or op.phase not in {"preparing", "confirming", "rollback_unknown"}:
                return None
            now = int(time.time())
            if op.dispatched:
                if op.commit_deadline is None or now < op.commit_deadline:
                    return None
                if (op.operation_id, "observe", op.baseline.generation) == self._last_xray_release_install:
                    return None
                return op, "observe"
            sent = (op.operation_id, "prepare", op.baseline.generation) == self._last_xray_release_install
            if sent and op.phase == "preparing":
                return None
            return await XrayReleaseInstall(store, now).dispatch(op)

    async def _push_xray(self, db) -> None:
        fields = node_agent_xray_desired.c
        busy = power_in_flight("xray", fields.node_uuid, fields.generation)
        xray = (
            (await db.execute(select(node_agent_xray_desired, busy.label("changing_power")).where(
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
        if self._may_publish_xray(xray, generation):
            await self._publish_xray(db, xray, generation, retrying)

    def _may_publish_xray(self, xray, generation: int) -> bool:
        if xray is None or generation <= self._last_sent_generation or xray.get("release_install_operation_id"):
            return False
        if not self._session_capabilities and not supports_private_tls(xray["config"], set()):
            return False
        if xray["action"] in {"install", "reset"} or xray["runtime_status"] == "disabled":
            return False
        if xray.get("changing_power") or xray.get("last_error") == "switch_timeout":
            return False
        if xray.get("release_install_image") and XRAY_INSTALL_CAPABILITY not in self._session_capabilities:
            return False
        return xray["action"] != MANUAL_SYNC_ACTION or (
            xray["runtime_status"] == "pending" and _XRAY_SYNC_CAPABILITIES <= self._session_capabilities
        )

    async def _prepare_xray_desired(self, db, xray) -> dict:
        exchange = self._xray_exchange(db)
        if xray["action"] == MANUAL_SYNC_ACTION:
            return await self._prepare_manual_xray_desired(db, xray)
        desired = AgentDesired(
            xray["generation"], xray["applied_generation"], xray["action"], xray["image_version"],
            xray["region"], xray["source_core_id"], xray["config"],
        )
        runtime_config = await exchange.compose_config(self.node_uuid, desired)
        self._require_xray_tls(runtime_config)
        return {
            "configured": True, "generation": xray["generation"], "applied_generation": xray["applied_generation"],
            "action": xray["action"], "image_version": xray["image_version"], "region": xray["region"] or "",
            "config": runtime_config,
            **_xray_pin_payload(xray),
        }

    def _require_xray_tls(self, config):
        if not supports_private_tls(config, self._session_capabilities):
            raise ValueError("Node does not support private Xray TLS material")

    async def _prepare_manual_xray_desired(self, db, xray) -> dict:
        applied = xray["applied_generation"]
        if applied <= 0 or xray["generation"] != applied + 1:
            raise ValueError("Managed Xray subscription sync has no exact running baseline")
        return await self._subscription_projection(db, xray, MANUAL_SYNC_ACTION)

    async def _subscription_projection(self, db, xray, action: str) -> dict:
        from app.xray_resources.adapters import materialize_node_xray_config

        tags = sorted(await managed_inbound_tags(db, self.node_uuid))
        if (not tags and action != "enable") or len(tags) > MAX_MANAGED_INBOUNDS or not all(tag.strip() for tag in tags):
            raise ValueError("Managed Xray subscription sync has no valid inbound scope")
        config = await materialize_node_xray_config(db, self.node_uuid, xray, managed_tags=tags)
        if config is None:
            raise ValueError("Managed Xray subscription sync has no configuration")
        self._require_xray_tls(config)
        return {
            "configured": True, "generation": xray["generation"], "applied_generation": xray["applied_generation"],
            "action": action, "image_version": xray["image_version"], "region": xray["region"] or "",
            "config": config,
            "managed_inbound_tags": tags,
            **_xray_pin_payload(xray),
        }

    async def _record_xray_preparation_failure(self, db, xray, generation, retrying, exc) -> bool:
        logger.warning(
            "Cannot prepare Xray desired generation %s for Node %s (%s)",
            generation, self.node_uuid, type(exc).__name__,
        )
        # PostgreSQL aborts a failed statement's transaction; status writes need a fresh transaction.
        await db.rollback()
        dialect = db.bind.dialect.name if db.bind is not None else ""
        if not retrying and _retryable_xray_preparation_error(exc, dialect):
            self._xray_preparation_retry_generation = generation
            return True
        changed = await SQLResultStore(db).fail_xray_preparation(
            self.node_uuid, generation, xray["runtime_status"], manual_sync=xray["action"] == MANUAL_SYNC_ACTION,
        )
        if changed:
            await db.commit()
            emit("node.xray.delivery", node_uuid=self.node_uuid, generation=generation, outcome="prepare_failed")
        else:
            await db.rollback()
        return False

    async def _publish_xray(self, db, xray, generation, retrying) -> None:
        retry_later = False
        frame = None
        try:
            prepared = await self._prepare_xray_desired(db, xray)
        except Exception as exc:
            retry_later = await self._record_xray_preparation_failure(db, xray, generation, retrying, exc)
        else:
            frame = await self._ready_xray_frame(db, generation, xray["action"], prepared, retrying)
        manual = xray["action"] == MANUAL_SYNC_ACTION
        if frame is not None:
            if manual:
                self._last_sent_xray_sync = generation
            await self.outgoing.put(frame)
            emit("node.xray.delivery", node_uuid=self.node_uuid, generation=generation, outcome="queued")
        if not retry_later and (not manual or frame is not None):
            self._last_sent_generation = generation
            self._xray_preparation_retry_generation = None

    async def _ready_xray_frame(self, db, generation, action, prepared, retrying):
        if retrying or action == MANUAL_SYNC_ACTION:
            # Release the hydration transaction before checking current identity and scope.
            await db.rollback()
            if action == MANUAL_SYNC_ACTION:
                if not await self._manual_xray_is_current(generation, prepared):
                    return None
            elif not await self._xray_retry_is_current(generation, action):
                return None
        return new_message("desired", self.node_uuid, core_id=CORE_ID, generation=generation,
                           operation=action, payload=prepared)

    async def _manual_xray_is_current(self, generation: int, prepared: dict) -> bool:
        fields = node_agent_xray_desired.c
        async with SessionLocal() as db:
            current = (await db.execute(select(
                fields.generation, fields.applied_generation, fields.action, fields.runtime_status,
            ).where(fields.node_uuid == self.node_uuid))).one_or_none()
            if current is None or tuple(current) != (generation, prepared["applied_generation"],
                                                     MANUAL_SYNC_ACTION, "pending"):
                return False
            if sorted(await managed_inbound_tags(db, self.node_uuid)) != prepared["managed_inbound_tags"]:
                return False
        await check_agent(self.node_uuid, self._secret)
        return _XRAY_SYNC_CAPABILITIES <= self._session_capabilities

    def _should_publish_operation(self, operation) -> bool:
        if operation is None or operation["status"] not in {"pending", "queued", "running"}:
            return False
        retry = operation["phase"] in {"queued", "request"} and time.monotonic() - self._last_sent_operation_at >= 30
        if operation["generation"] <= self._last_sent_operation_generation and not retry:
            return False
        if operation["action"] == "update":
            return "node.release.v1" in self._session_capabilities
        return ("node.reconnect.v1" in self._session_capabilities
                and not (operation["action"] == "reconnect" and operation["status"] == "running"))

    async def _push_node_operation(self, db) -> None:
        # This lane updates the Node, never the outer Agent or the running Cores.
        from app.node_lifecycle.adapters import expire_stale_node_operation
        from app.node_oci_settings.adapters import transport_registry

        await expire_stale_node_operation(db, self.node_uuid)
        operation = (await db.execute(select(node_agent_operations).where(
            node_agent_operations.c.node_uuid == self.node_uuid
        ))).mappings().one_or_none()
        if not self._should_publish_operation(operation) or time.monotonic() < self._grant_retry_after:
            return
        try:
            credential = (
                await transport_registry(db, self.node_uuid, operation["image"])
                if operation["action"] == "update" else {}
            )
        except ValueError:
            self._grant_retry_after = time.monotonic() + 30
            return
        if "registry_token" not in credential or AGENT_PULL_CAPABILITY in self._session_capabilities:
            await self._send_node_operation(operation, credential)

    async def _send_node_operation(self, operation, credential) -> None:
        await self.outgoing.put(new_message(
            "node_action", self.node_uuid, core_id="node/runtime",
            generation=operation["generation"], operation=operation["action"],
            payload={"operation_id": operation["operation_id"], "action": operation["action"],
                     "image": operation["image"] or "", **credential},
        ))
        self._last_sent_operation_generation = operation["generation"]
        self._last_sent_operation_at = time.monotonic()

    def _compatible_blaze_desired(self, desired, node_capabilities) -> bool:
        if desired["action"] != "deploy" or not valid_blaze_image(desired["image"]):
            return True  # Invalid stored deployment is reported below, not sent.
        capabilities = self._session_capabilities.intersection(node_capabilities)
        is_official = is_official_namespace(desired["image"])
        if is_official and OFFICIAL_IMAGE_CAPABILITY not in capabilities:
            return False
        return (BLAZE_MANAGEMENT_CAPABILITY in capabilities
                and (desired["image"] == BLAZE_STABLE_IMAGE or BLAZE_RELEASE_SELECTION_CAPABILITY in capabilities))

    @staticmethod
    def _blaze_desired_payload(desired) -> dict | None:
        action = desired["action"]
        payload = {"configured": True, "generation": desired["generation"], "action": action}
        if action == "deploy" and valid_blaze_image(desired["image"]):
            if is_official_namespace(desired["image"]):
                release = decode_official_config(desired["config"])
                if release is not None:
                    return {**payload, "image": desired["image"], "config": official_seed(), "version": release.version}
                return None
            if desired["config"] == blaze_pilot_config(desired["image"]):
                return {**payload, "image": desired["image"], "config": desired["config"]}
        elif action == "stop" and desired["config"] is None and desired["image"] is None:
            return payload
        return None

    async def _push_blaze_desired(self, db, node_capabilities) -> None:
        if BLAZE_CAPABILITY not in node_capabilities or BLAZE_CAPABILITY not in self._session_capabilities:
            return
        table = node_agent_blazecore_desired
        query = select(table).where(table.c.node_uuid == self.node_uuid,
                                    ~power_in_flight("blazecore", table.c.node_uuid, table.c.generation))
        desired = (await db.execute(query)).mappings().one_or_none()
        if not desired or desired["runtime_status"] == "disabled" or desired["generation"] <= self._last_sent_blaze_generation:
            return
        if desired.get("last_error") == "switch_timeout":
            return
        if desired["image"] is None and decode_archive_config(desired["config"]) is not None:
            self._recognize_archive_slot(int(desired["generation"]))
            return
        if not self._compatible_blaze_desired(desired, node_capabilities):
            return
        await self._publish_blaze_desired(db, table, desired)

    def _recognize_archive_slot(self, generation: int) -> None:
        if BLAZE_ARCHIVE_CAPABILITY in self._session_capabilities:
            self._last_sent_blaze_generation = generation
            self._archive_blaze_generation = generation

    async def _authorize_blaze_pull(self, db, desired, payload) -> bool:
        if desired["applied_generation"] == desired["generation"]:
            return True
        if core_commands.PREPARE in self._session_capabilities and await core_commands.prepared_blaze(db, self.node_uuid, payload):
            return True
        if time.monotonic() < self._grant_retry_after:
            return False
        try:
            grant = await pull_grant(db, payload["image"])
        except ValueError:
            self._grant_retry_after = time.monotonic() + 30
            return False
        if grant and PULL_CAPABILITY not in self._session_capabilities:
            return False
        payload.update(grant)
        return True

    async def _publish_blaze_desired(self, db, table, desired) -> None:
        generation = int(desired["generation"])
        payload = self._blaze_desired_payload(desired)
        if payload is not None:
            if "version" in payload:
                if not await self._authorize_blaze_pull(db, desired, payload):
                    return
                self._last_sent_official_blaze = (generation, payload["image"], payload["version"])
            await self.outgoing.put(new_message(
                "desired", self.node_uuid, core_id=BLAZE_CORE_ID,
                generation=generation, operation=desired["action"], payload=payload,
            ))
        else:
            await self._report_invalid_blaze_desired(db, table, desired)
        self._last_sent_blaze_generation = generation

    async def _report_invalid_blaze_desired(self, db, table, desired) -> None:
        await db.execute(update(table).where(
            table.c.node_uuid == self.node_uuid, table.c.generation == desired["generation"],
        ).values(runtime_status="error", last_error="blazecore_invalid_config", reported_at=datetime.now(UTC)))
        await db.commit()

    async def publisher(self) -> None:
        """Send desired changes and bounded protobuf heartbeats (no text ping)."""
        next_ping = time.monotonic() + 12
        try:
            while not self.stopped.is_set():
                self._receipt_ready.clear()
                if self._started:
                    await self.push_desired()
                    if time.monotonic() >= next_ping and not self.outgoing.full():
                        await self.outgoing.put(new_message("ping", self.node_uuid))
                        next_ping = time.monotonic() + 12
                try:
                    await asyncio.wait_for(self._receipt_ready.wait(), timeout=4)
                except TimeoutError:
                    continue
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
        self._receipt_ready.set()
        if not self._started:
            return
        self._started = False
        if not getattr(self, "_session_id", None):
            return
        node = node_agent_registrations
        try:
            async with SessionLocal() as db:
                await db.execute(update(node).where(
                    node.c.node_uuid == self.node_uuid,
                    node.c.peer_observation["session"].as_string() == self._session_id,
                ).values(peer_observation=None))
                await db.commit()
        except SQLAlchemyError as exc:
            logger.warning("Peer observation will expire by timeout (%s)", type(exc).__name__)
