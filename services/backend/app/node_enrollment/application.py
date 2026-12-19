"""Use cases for issuing discovery invitations and admitting registered nodes."""

from collections.abc import Callable
from datetime import datetime

from .domain import (
    CannotApproveRevoked,
    EmptyInvitationUpdate,
    EnrollmentLimit,
    InvalidInvitation,
    InvalidNodeCredential,
    NodeNotApproved,
    RevokedRegistration,
    UnknownInvitation,
    UnknownRegistration,
    active_capabilities,
    belongs_to_node,
    classic_placeholder,
    expiry,
    fingerprint,
)
from .ports import RegistryStore


class Registry:
    def __init__(self, store: RegistryStore, clock: Callable[[], datetime], issue_token: Callable[[], str]):
        self.store, self.clock, self.issue_token = store, clock, issue_token

    async def list_invites(self):
        return {"invitations": await self.store.list_invites()}

    @staticmethod
    def public_node(row):
        entry = dict(row)
        entry["connection_mode"] = "classic" if entry.pop("invitation_id") is None else "discovery"
        entry["node_version"] = entry.pop("agent_version")
        entry["capabilities"] = active_capabilities(entry["capabilities"])
        return entry

    async def list_nodes(self):
        return {"nodes": [self.public_node(row) for row in await self.store.list_nodes()]}

    async def node(self, node: str):
        row = await self.store.node(node)
        if row is None:
            raise UnknownRegistration("Unknown Node identity")
        return self.public_node(row)

    async def create_invite(self, label, lifetime_hours, auto_approve):
        raw, now = self.issue_token(), self.clock()
        expires = expiry(now, lifetime_hours)
        key = await self.store.create_invite(fingerprint(raw), label, now, expires, auto_approve)
        await self.store.commit()
        return {"id": key, "discovery_token": raw, "expires_at": expires, "auto_approve": auto_approve}

    async def patch_invite(self, invitation_id, label, auto_approve, enabled, lifetime_hours):
        changes = {k: v for k, v in (("label", label), ("auto_approve", auto_approve),
                                     ("enabled", enabled)) if v is not None}
        if lifetime_hours is not None:
            changes["expires_at"] = expiry(self.clock(), lifetime_hours)
        if not changes:
            raise EmptyInvitationUpdate("No invitation settings supplied")
        await self._update_invitation(invitation_id, changes, lock=True)
        return {"updated": True}

    async def _update_invitation(self, key, changes, *, lock):
        if not await self.store.patch_invite(key, changes, lock=lock):
            raise UnknownInvitation("Unknown invitation")
        await self.store.commit()

    async def rotate(self, invitation_id, lifetime_hours):
        raw = self.issue_token()
        expires = expiry(self.clock(), lifetime_hours)
        await self._update_invitation(invitation_id, {"token_hash": fingerprint(raw), "expires_at": expires}, lock=True)
        return {"id": invitation_id, "discovery_token": raw, "expires_at": expires}

    async def revoke_invite(self, invitation_id):
        await self._update_invitation(invitation_id, {"enabled": False}, lock=False)
        return {"revoked": True}

    async def create_classic(self, node: str, raw: str):
        await self.store.insert_classic(node, fingerprint(raw), classic_placeholder(node), self.clock())
        await self.store.commit()
        return {"node_uuid": node, "node_token": raw, "status": "approved"}

    async def authenticated(self, node: str, secret: str, *, approved_only: bool):
        message = "Invalid node credential" if approved_only else "Invalid node credentials"
        if (approved_only and not secret) or len(secret) > 128 or secret.startswith("wl_agent_"):
            raise InvalidNodeCredential(message)
        row = await self.store.registration(node)
        if not belongs_to_node(row, node, secret):
            raise InvalidNodeCredential(message)
        if approved_only and row["status"] != "approved":
            raise NodeNotApproved("Node not approved")
        if not approved_only and row["status"] == "revoked":
            raise RevokedRegistration("Node revoked")
        return row

    async def heartbeat(self, node, secret, version, capabilities, observed_ip, metrics, ipv4, ipv6):
        row = await self.authenticated(node, secret, approved_only=False)
        changes = {"agent_version": version, "observed_ip": observed_ip, "capabilities": active_capabilities(capabilities),
                   "last_seen_at": self.clock()}
        # An absent measurement does not erase the last observed value.
        for key, value in (("machine_metrics", metrics), ("reported_ipv4", ipv4), ("reported_ipv6", ipv6)):
            if value is not None:
                changes[key] = value
        await self.store.record_heartbeat(node, changes)
        await self.store.commit()
        return {"status": row["status"], "allowed_operations": []}

    async def enroll(self, token: str, node: str, secret: str, name: str, version: str, observed_ip: str | None):
        if not token.startswith("wl_disc_") or len(token) > 100:
            raise InvalidInvitation("Invalid invitation")
        invitation = await self.store.lock_invite(fingerprint(token))
        now = self.clock()
        if invitation is None or not invitation.accepts(now):
            raise InvalidInvitation("Invalid invitation")
        prior = await self.store.prior(node)
        secret_hash = fingerprint(secret)
        if prior is not None:
            return {"node_uuid": node, "status": prior.enroll_again(invitation, secret_hash)}
        if await self.store.enrollment_count(invitation.id) >= 256:
            raise EnrollmentLimit("Invitation enrollment limit reached")
        status = "approved" if invitation.auto_approve else "pending"
        await self.store.insert_registration(node=node, secret_hash=secret_hash, invitation_id=invitation.id,
            name=name, version=version, status=status, observed_ip=observed_ip, now=now)
        # Unique insert races can surface on execute or commit; the adapter owns their rollback.
        return {"node_uuid": node, "status": status}

    async def rename(self, node: str, name: str):
        if not await self.store.rename(node, name):
            raise UnknownRegistration("Unknown Node identity")
        await self.store.commit()
        return {"node_uuid": node, "display_name": name}

    async def approve(self, node: str):
        status = await self.store.lock_status(node)
        if status is None:
            raise UnknownRegistration("Unknown node identity")
        if status == "revoked":
            raise CannotApproveRevoked("Revoked node cannot be reapproved")
        await self.store.write_status(node, "approved")
        await self.store.commit()
        return {"status": "approved", "node_uuid": node}

    async def revoke(self, node: str):
        if not await self.store.write_status(node, "revoked"):
            raise UnknownRegistration("Unknown node identity")
        await self.store.commit()
        return {"status": "revoked"}
