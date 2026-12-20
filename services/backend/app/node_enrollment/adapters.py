"""SQLAlchemy session adapter for the discovery invitation and registration use cases."""

from sqlalchemy import func, insert, select, update
from sqlalchemy.exc import IntegrityError

from app.db.base import begin_immediate_if_sqlite
from app.db.models import node_agent_registrations as nodes, node_discovery_invitations as invites
from app.db.node_machine_metrics import read_machine_metrics, stored_machine_metrics
from app.nats.node_presence import registration_changed

from .domain import Invitation, RegisteredNode, RegistrationCollision


class SQLRegistry:
    def __init__(self, db):
        self.db = db
        self.changed_node = None

    async def create_invite(self, token_hash, label, now, expires_at, auto_approve):
        result = await self.db.execute(insert(invites).values(
            token_hash=token_hash, label=label, created_at=now, expires_at=expires_at,
            revoked="0", auto_approve="1" if auto_approve else "0",
        ))
        return result.inserted_primary_key[0]

    async def list_invites(self):
        rows = (await self.db.execute(select(invites.c.id, invites.c.label, invites.c.created_at,
            invites.c.expires_at, invites.c.revoked, invites.c.auto_approve).order_by(invites.c.id.desc()))).mappings()
        return [dict(row) for row in rows]

    async def patch_invite(self, invitation_id, changes, *, lock):
        if lock:
            await begin_immediate_if_sqlite(self.db)
        values = dict(changes)
        if "enabled" in values:
            values["revoked"] = "0" if values.pop("enabled") else "1"
        if "auto_approve" in values:
            values["auto_approve"] = "1" if values["auto_approve"] else "0"
        result = await self.db.execute(update(invites).where(invites.c.id == invitation_id).values(**values))
        return bool(result.rowcount)

    async def lock_invite(self, token_hash):
        await begin_immediate_if_sqlite(self.db)
        row = (await self.db.execute(select(invites.c.id, invites.c.revoked, invites.c.expires_at,
            invites.c.auto_approve).where(invites.c.token_hash == token_hash).with_for_update())).mappings().one_or_none()
        if row is not None:
            return Invitation(row["id"], row["revoked"] == "0", row["expires_at"], row["auto_approve"] == "1")

    async def insert_classic(self, node, secret_hash, name, now):
        self.changed_node = node
        await self.db.execute(insert(nodes).values(
            node_uuid=node, secret_hash=secret_hash, invitation_id=None, display_name=name,
            agent_version="unknown", status="approved", capabilities=[], created_at=now, last_seen_at=None,
        ))

    async def registration(self, node):
        row = (await self.db.execute(select(nodes).where(nodes.c.node_uuid == node))).mappings().one_or_none()
        return dict(row) if row is not None else None

    async def record_heartbeat(self, node, changes):
        self.changed_node = node
        values = dict(changes)
        if "machine_metrics" in values:
            values["machine_metrics"] = stored_machine_metrics(values["machine_metrics"], values["last_seen_at"])
        await self.db.execute(update(nodes).where(nodes.c.node_uuid == node).values(**values))

    async def prior(self, node):
        row = (await self.db.execute(select(nodes.c.invitation_id, nodes.c.secret_hash,
            nodes.c.status).where(nodes.c.node_uuid == node))).mappings().one_or_none()
        if row is not None:
            return RegisteredNode(row["invitation_id"], row["secret_hash"], row["status"])

    async def enrollment_count(self, invitation_id):
        return await self.db.scalar(select(func.count()).select_from(nodes).where(
            nodes.c.invitation_id == invitation_id)) or 0

    async def insert_registration(self, *, node, secret_hash, invitation_id, name, version, status, observed_ip, now):
        try:
            await self.db.execute(insert(nodes).values(
                node_uuid=node, secret_hash=secret_hash, invitation_id=invitation_id, display_name=name,
                agent_version=version, status=status, observed_ip=observed_ip, capabilities=[],
                created_at=now, last_seen_at=now,
            ))
            self.changed_node = node
            await self.commit()
        except IntegrityError as exc:
            await self.db.rollback()
            raise RegistrationCollision("Registration collision") from exc

    async def lock_status(self, node):
        await begin_immediate_if_sqlite(self.db)
        return (await self.db.execute(select(nodes.c.status).where(nodes.c.node_uuid == node))).scalar_one_or_none()

    async def write_status(self, node, status):
        self.changed_node = node
        result = await self.db.execute(update(nodes).where(nodes.c.node_uuid == node).values(status=status))
        return bool(result.rowcount)

    async def rename(self, node, name):
        self.changed_node = node
        result = await self.db.execute(update(nodes).where(nodes.c.node_uuid == node).values(display_name=name))
        return result.rowcount == 1

    @staticmethod
    def _public_nodes():
        fields = ("node_uuid", "display_name", "status", "agent_version", "node_image", "last_seen_at", "observed_ip",
                  "reported_ipv4", "reported_ipv6", "capabilities", "machine_metrics", "invitation_id")
        return select(*(nodes.c[name] for name in fields))

    @staticmethod
    def _node_view(row):
        return dict(row, machine_metrics=read_machine_metrics(row["machine_metrics"])[0])

    async def list_nodes(self, identities: set[str] | None = None):
        query = self._public_nodes().order_by(nodes.c.created_at.desc())
        if identities is not None:
            query = query.where(nodes.c.node_uuid.in_(identities))
        rows = (await self.db.execute(query)).mappings()
        return [self._node_view(row) for row in rows]

    async def node(self, node: str):
        query = self._public_nodes().where(nodes.c.node_uuid == node)
        row = (await self.db.execute(query)).mappings().one_or_none()
        return self._node_view(row) if row is not None else None

    async def commit(self):
        await self.db.commit()
        if self.changed_node:
            await registration_changed(self.changed_node)
            self.changed_node = None
