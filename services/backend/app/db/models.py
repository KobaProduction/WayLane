import os
import sys
from datetime import UTC, datetime as dt
from enum import Enum
from secrets import token_bytes
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    Column,
    DateTime,
    Enum as SQLEnum,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Table,
    Text,
    UniqueConstraint,
    Uuid,
    and_,
    case,
    event,
    func,
    or_,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import async_object_session
from sqlalchemy.ext.hybrid import hybrid_property
from sqlalchemy.orm import Mapped, MappedAsDataclass, column_property, mapped_column, query_expression, relationship
from sqlalchemy.sql.expression import select, text

from app.db.base import Base
from app.db.compiles_types import (
    CaseSensitiveString,
    DaysDiff,
    EnumArray,
    StringArray,
    WebAuthnBinary,
    WebAuthnChallenge,
    WebAuthnCredentialId,
)

PostgresJSONB = JSON().with_variant(JSONB(none_as_null=True), "postgresql")


def fk_id_column(target: str, **column_kwargs: Any):
    fk_kwargs = {key: column_kwargs.pop(key) for key in ("ondelete", "onupdate") if key in column_kwargs}
    return mapped_column(BigInteger, ForeignKey(target, **fk_kwargs), **column_kwargs)


def fk_id_table_column(name: str, target: str, **column_kwargs: Any):
    fk_kwargs = {key: column_kwargs.pop(key) for key in ("ondelete", "onupdate") if key in column_kwargs}
    return Column(name, BigInteger, ForeignKey(target, **fk_kwargs), **column_kwargs)


def fk_uuid_column(target: str, **column_kwargs: Any):
    fk_kwargs = {key: column_kwargs.pop(key) for key in ("ondelete", "onupdate") if key in column_kwargs}
    return mapped_column(Uuid(as_uuid=True), ForeignKey(target, **fk_kwargs), **column_kwargs)


def fk_uuid_table_column(name: str, target: str, **column_kwargs: Any):
    fk_kwargs = {key: column_kwargs.pop(key) for key in ("ondelete", "onupdate") if key in column_kwargs}
    return Column(name, Uuid(as_uuid=True), ForeignKey(target, **fk_kwargs), **column_kwargs)


inbounds_groups_association = Table(
    "inbounds_groups_association",
    Base.metadata,
    fk_id_table_column("inbound_id", "inbounds.id", primary_key=True),
    fk_id_table_column("group_id", "groups.id", primary_key=True),
)

subscriptions_groups_association = Table(
    "subscriptions_groups_association",
    Base.metadata,
    fk_uuid_table_column("subscription_uuid", "subscriptions.uuid", primary_key=True),
    fk_id_table_column("groups_id", "groups.id", primary_key=True),
)

# The association primary keys are ordered from the owning entity to the group.
# Reverse indexes keep group-centric joins, counts, and bulk deletes from scanning
# every membership row on databases that do not auto-index foreign keys.
Index(
    "ix_inbounds_groups_association_group_id_inbound_id",
    inbounds_groups_association.c.group_id,
    inbounds_groups_association.c.inbound_id,
)
Index(
    "ix_subscriptions_groups_association_groups_id_subscription_uuid",
    subscriptions_groups_association.c.groups_id,
    subscriptions_groups_association.c.subscription_uuid,
)


class AdminStatus(str, Enum):
    active = "active"
    disabled = "disabled"
    limited = "limited"


class IdMixin(MappedAsDataclass):
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, init=False, autoincrement=True)


class CreatedAtOnlyMixin(MappedAsDataclass):
    """Timestamp-only inheritance for UUID-primary-key subscriptions."""

    created_at: Mapped[dt] = mapped_column(DateTime(timezone=True), default_factory=lambda: dt.now(UTC), init=False)


class CreatedAtUTCMixin(IdMixin, CreatedAtOnlyMixin):
    """Legacy integer-key entities keep their existing schema unchanged."""


class Admin(Base, CreatedAtUTCMixin):
    __tablename__ = "admins"
    username: Mapped[str] = mapped_column(String(34), unique=True, index=True)
    hashed_password: Mapped[str] = mapped_column(String(128))
    subscriptions: Mapped[list[Subscription]] = relationship(back_populates="admin", init=False, default_factory=list)
    usage_logs: Mapped[list[AdminUsageLogs]] = relationship(
        back_populates="admin", init=False, default_factory=list, cascade="all, delete-orphan"
    )
    notification_reminders: Mapped[list[AdminNotificationReminder]] = relationship(
        back_populates="admin", init=False, default_factory=list, cascade="all, delete-orphan"
    )
    api_keys: Mapped[list[APIKey]] = relationship(
        back_populates="admin", init=False, default_factory=list, cascade="all, delete-orphan"
    )
    passkeys: Mapped[list[AdminPasskey]] = relationship(
        back_populates="admin", init=False, default_factory=list, cascade="all, delete-orphan"
    )

    password_reset_at: Mapped[dt | None] = mapped_column(DateTime(timezone=True), default=None)
    used_traffic: Mapped[int] = mapped_column(BigInteger, default=0)
    data_limit: Mapped[int | None] = mapped_column(BigInteger, default=None)
    status: Mapped[AdminStatus] = mapped_column(
        SQLEnum(AdminStatus, name="adminstatus", create_constraint=True),
        default=AdminStatus.active,
        server_default="active",
    )
    last_status_change: Mapped[dt | None] = mapped_column(DateTime(timezone=True), default=None)
    sub_template: Mapped[str | None] = mapped_column(String(1024), default=None)
    profile_title: Mapped[str | None] = mapped_column(String(512), default=None)
    support_url: Mapped[str | None] = mapped_column(String(1024), default=None)
    custom_variables: Mapped[list[dict[str, str]] | None] = mapped_column(PostgresJSONB, default=None)
    notification_enable: Mapped[dict | None] = mapped_column(PostgresJSONB, default=None)
    note: Mapped[str | None] = mapped_column(String(500), default=None)
    role_id: Mapped[int] = fk_id_column("admin_roles.id", default=0)
    role: Mapped[AdminRole | None] = relationship(back_populates="admins", init=False, lazy="select")
    permission_overrides: Mapped[dict | None] = mapped_column(PostgresJSONB, default=None)

    @hybrid_property
    def is_disabled(self) -> bool:
        """Backward-compat property — True when status is disabled."""
        return self.status == AdminStatus.disabled

    @is_disabled.expression
    def is_disabled(cls):
        return cls.status == AdminStatus.disabled

    @hybrid_property
    def is_limited(self) -> bool:
        """True when status is limited."""
        return self.status == AdminStatus.limited

    @is_limited.expression
    def is_limited(cls):
        return cls.status == AdminStatus.limited

    @hybrid_property
    def reseted_usage(self) -> int:
        return int(sum([log.used_traffic_at_reset for log in self.usage_logs]))

    @reseted_usage.expression
    def reseted_usage(cls):
        return (
            select(func.sum(AdminUsageLogs.used_traffic_at_reset))
            .where(AdminUsageLogs.admin_id == cls.id)
            .label("reseted_usage")
        )

    @property
    def lifetime_used_traffic(self) -> int:
        return self.reseted_usage + self.used_traffic

    @property
    def users_sync_blocked(self) -> bool:
        """True when this admin's users should NOT be synced to nodes."""
        return (self.status == AdminStatus.limited and self.role.disconnect_users_when_limited) or (
            self.status == AdminStatus.disabled and self.role.disconnect_users_when_disabled
        )

    @property
    def total_users(self) -> int:
        return len(self.subscriptions)

    @property
    def has_api_keys(self) -> bool:
        """True when the admin owns at least one API key."""
        return len(self.api_keys) > 0


class AdminPasskey(Base, IdMixin):
    __tablename__ = "admin_passkeys"
    admin_id: Mapped[int] = fk_id_column("admins.id", ondelete="CASCADE")
    admin: Mapped[Admin] = relationship(back_populates="passkeys", init=False)
    credential_id: Mapped[bytes] = mapped_column(WebAuthnCredentialId(1024), unique=True)
    public_key: Mapped[bytes] = mapped_column(WebAuthnBinary(4096))
    sign_count: Mapped[int] = mapped_column(BigInteger, default=0)
    name: Mapped[str] = mapped_column(String(128), default="This device")


class PasskeyChallenge(Base):
    __tablename__ = "passkey_challenges"
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True, init=False)
    challenge: Mapped[bytes] = mapped_column(WebAuthnChallenge(128), unique=True)
    kind: Mapped[str] = mapped_column(String(16))
    expires_at: Mapped[dt] = mapped_column(DateTime(timezone=True))
    admin_id: Mapped[int | None] = fk_id_column("admins.id", ondelete="CASCADE", default=None)


class AdminUsageLogs(Base, IdMixin):
    __tablename__ = "admin_usage_logs"
    admin_id: Mapped[int] = fk_id_column("admins.id")
    admin: Mapped[Admin] = relationship(back_populates="usage_logs", init=False)
    used_traffic_at_reset: Mapped[int] = mapped_column(BigInteger, nullable=False)
    reset_at: Mapped[dt] = mapped_column(DateTime(timezone=True), default=lambda: dt.now(UTC), init=False)


class ReminderType(str, Enum):
    expiration_date = "expiration_date"
    data_usage = "data_usage"


class SubscriptionStatus(str, Enum):
    active = "active"
    disabled = "disabled"
    limited = "limited"
    expired = "expired"
    on_hold = "on_hold"


class DataLimitResetStrategy(str, Enum):
    no_reset = "no_reset"
    day = "day"
    week = "week"
    month = "month"
    year = "year"


admin_subscription_settings = Table(
    "admin_subscription_settings", Base.metadata,
    Column("admin_id", ForeignKey("admins.id", ondelete="CASCADE"), primary_key=True),
    Column("payment_required", Boolean, nullable=False),
    Column("device_route", String(32)),
    Column("device_enabled", Boolean, nullable=False),
    Column("config", JSON, nullable=False),
    Column("signing_key", Text),
)


class Subscription(Base, CreatedAtOnlyMixin):
    __tablename__ = "subscriptions"
    __table_args__ = (
        Index("idx_subscriptions_created_at_uuid", "created_at", "uuid"),
        Index("idx_subscriptions_admin_online", "admin_id", "online_at"),
        Index("idx_subscriptions_admin_status", "admin_id", "status"),
        Index("idx_subscriptions_admin_created", "admin_id", "created_at"),
    )
    # Sole persisted and Python-level subscription identity: canonical UUIDv4.
    uuid: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True), primary_key=True, default_factory=uuid4, insert_default=uuid4, unique=True, index=True
    )
    # Never expose newly provisioned VPN credentials before Core activates them.
    entitlement: Mapped[str] = mapped_column(String(24), default="payment_required")
    entitlement_revision: Mapped[int] = mapped_column(BigInteger, default=0)
    policy_revision: Mapped[int] = mapped_column(BigInteger, default=0)
    public_uuid: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True), init=False, unique=True, index=True,
        insert_default=lambda context: context.get_current_parameters()["uuid"],
    )
    legacy_digest: Mapped[str | None] = mapped_column(String(64), init=False, default=None, unique=True, index=True, repr=False)
    legacy_ciphertext: Mapped[str | None] = mapped_column(Text, init=False, default=None, repr=False)
    legacy_expires_at: Mapped[dt | None] = mapped_column(DateTime(timezone=True), init=False, default=None)
    legacy_last_used_at: Mapped[dt | None] = mapped_column(DateTime(timezone=True), init=False, default=None)

    def clear_legacy_link(self) -> None:
        self.legacy_digest = self.legacy_ciphertext = None
        self.legacy_expires_at = self.legacy_last_used_at = None

    link_revision: Mapped[int] = mapped_column(BigInteger, server_default="1", default=1)
    migration_floor: Mapped[int] = mapped_column(BigInteger, server_default="1", default=1, init=False)
    access_generation: Mapped[int] = mapped_column(BigInteger, default=1)
    access_nonce: Mapped[bytes] = mapped_column(
        LargeBinary(16), default_factory=lambda: token_bytes(16), insert_default=lambda: token_bytes(16)
    )
    node_usages: Mapped[list[NodeSubscriptionUsage]] = relationship(
        back_populates="subscription",
        cascade="all, delete-orphan",
        init=False,
    )
    notification_reminders: Mapped[list[NotificationReminder]] = relationship(
        back_populates="subscription", cascade="all, delete-orphan", init=False
    )
    subscription_updates: Mapped[list[SubscriptionUpdate]] = relationship(
        back_populates="subscription", cascade="all, delete-orphan", init=False
    )
    usage_logs: Mapped[list[SubscriptionUsageResetLogs]] = relationship(back_populates="subscription", init=False)
    admin: Mapped[Admin] = relationship(back_populates="subscriptions", init=False)
    hwids: Mapped[list[SubscriptionHWID]] = relationship(
        back_populates="subscription", cascade="all, delete-orphan", init=False
    )
    groups: Mapped[list[Group]] = relationship(
        secondary=subscriptions_groups_association, back_populates="subscriptions", init=False
    )
    proxy_settings: Mapped[dict[str, Any]] = mapped_column(
        JSON(True), server_default=text("'{}'"), default_factory=dict
    )
    status: Mapped[SubscriptionStatus] = mapped_column(SQLEnum(SubscriptionStatus), default=SubscriptionStatus.active)
    used_traffic: Mapped[int] = mapped_column(BigInteger, default=0)
    data_limit: Mapped[int | None] = mapped_column(BigInteger, default=None)
    data_limit_reset_strategy: Mapped[DataLimitResetStrategy] = mapped_column(
        SQLEnum(DataLimitResetStrategy),
        default=DataLimitResetStrategy.no_reset,
    )
    _expire: Mapped[dt | None] = mapped_column("expire", DateTime(timezone=True), default=None, init=False)
    admin_id: Mapped[int | None] = fk_id_column("admins.id", default=None)
    payment_required: Mapped[bool] = column_property(
        select(admin_subscription_settings.c.admin_id).where(
            admin_subscription_settings.c.admin_id == admin_id,
            admin_subscription_settings.c.payment_required.is_(True),
        ).correlate_except(admin_subscription_settings).exists()
    )
    sub_revoked_at: Mapped[dt | None] = mapped_column(DateTime(timezone=True), default=None)
    note: Mapped[str | None] = mapped_column(String(500), default=None)
    online_at: Mapped[dt | None] = mapped_column(DateTime(timezone=True), default=None)
    on_hold_expire_duration: Mapped[int | None] = mapped_column(BigInteger, default=None)
    on_hold_timeout: Mapped[dt | None] = mapped_column(DateTime(timezone=True), default=None)
    auto_delete_in_days: Mapped[int | None] = mapped_column(default=None)
    hwid_limit: Mapped[int | None] = mapped_column(BigInteger, default=None)
    edit_at: Mapped[dt | None] = mapped_column(DateTime(timezone=True), default=None)
    last_status_change: Mapped[dt | None] = mapped_column(DateTime(timezone=True), default=None)
    _reseted_usage_query: Mapped[int | None] = query_expression(repr=False)
    hwid_count: Mapped[int | None] = query_expression(repr=False)
    last_refresh_at: Mapped[dt | None] = query_expression(repr=False)

    @hybrid_property
    def expire(self) -> dt | None:
        if self._expire and self._expire.tzinfo is None:
            return self._expire.replace(tzinfo=UTC)
        return self._expire

    @expire.inplace.expression
    def expire(cls):
        return cls._expire

    @expire.setter
    def expire(self, value: dt | None):
        if value is None:
            self._expire = None
            return
        if value.tzinfo is None:
            self._expire = value.replace(tzinfo=UTC)
            return
        self._expire = value.astimezone(UTC)

    @hybrid_property
    def reseted_usage(self) -> int:
        expr = self.__dict__.get("_reseted_usage_query")
        if expr is None:
            expr = self._reseted_usage_query
        if expr is not None:
            return int(expr)
        usage_logs = self.__dict__.get("usage_logs")
        if usage_logs is None:
            return 0
        return int(sum(log.used_traffic_at_reset for log in usage_logs))

    @reseted_usage.expression
    def reseted_usage(cls):
        return (
            select(func.sum(SubscriptionUsageResetLogs.used_traffic_at_reset))
            .where(SubscriptionUsageResetLogs.subscription_uuid == cls.uuid)
            .label("reseted_usage")
        )

    @property
    def lifetime_used_traffic(self) -> int:
        return self.reseted_usage + self.used_traffic

    @property
    def last_traffic_reset_time(self):
        return self.usage_logs[-1].reset_at if self.usage_logs else self.created_at

    @staticmethod
    def _loaded_group_inbound_tags(groups, *, require_complete: bool) -> set[str] | None:
        tags: set[str] = set()
        for group in groups:
            if require_complete and "inbounds" not in group.__dict__:
                return None
            if not group.is_disabled:
                tags.update(inbound.tag for inbound in group.__dict__.get("inbounds") or ())
        return tags

    async def _query_inbound_tags(self, session) -> list[str]:
        stmt = (
            select(ProxyInbound.tag)
            .select_from(subscriptions_groups_association)
            .join(Group, subscriptions_groups_association.c.groups_id == Group.id)
            .join(inbounds_groups_association, Group.id == inbounds_groups_association.c.group_id)
            .join(ProxyInbound, inbounds_groups_association.c.inbound_id == ProxyInbound.id)
            .where(subscriptions_groups_association.c.subscription_uuid == self.uuid, Group.is_disabled.is_(False))
            .distinct()
        )
        result = await session.execute(stmt)
        return list(result.scalars().all())

    async def inbounds(self) -> list[str]:
        """Return the inbound tags for enabled groups without triggering lazy ORM loads."""
        if "_wireguard_inbounds" in self.__dict__:
            return list(self.__dict__["_wireguard_inbounds"])
        groups = self.__dict__.get("groups")
        if groups is not None:
            tags = self._loaded_group_inbound_tags(groups, require_complete=True)
            if tags is not None:
                return list(tags)

        session = async_object_session(self)
        if session is not None:
            return await self._query_inbound_tags(session)
        return list(self._loaded_group_inbound_tags(groups or [], require_complete=False) or ())

    @property
    def group_ids(self):
        groups = self.__dict__.get("groups")
        if groups is None:
            return []
        return [group.id for group in groups]

    @property
    def group_names(self):
        groups = self.__dict__.get("groups")
        if groups is None:
            return []
        return [group.name for group in groups]

    @hybrid_property
    def is_expired(self) -> bool:
        return self.expire is not None and self.expire <= dt.now(UTC)

    @is_expired.expression
    def is_expired(cls):
        return and_(cls.expire.isnot(None), cls.expire <= func.current_timestamp())

    @hybrid_property
    def is_limited(self) -> bool:
        return self.data_limit is not None and self.data_limit > 0 and self.data_limit <= self.used_traffic

    @is_limited.expression
    def is_limited(cls):
        return and_(cls.data_limit.isnot(None), cls.data_limit > 0, cls.data_limit <= cls.used_traffic)

    @hybrid_property
    def came_online(self) -> bool:
        """Traffic was seen since the last edit (or creation); older traffic does not count."""
        if not self.online_at:
            return False
        base_time = (self.edit_at or self.created_at).replace(tzinfo=UTC)
        return self.online_at.replace(tzinfo=UTC) >= base_time

    @came_online.expression
    def came_online(cls):
        base_time = case((cls.edit_at.isnot(None), cls.edit_at), else_=cls.created_at)
        return and_(cls.online_at.isnot(None), cls.online_at >= base_time)

    @hybrid_property
    def become_online(self) -> bool:
        if self.came_online:
            return True

        # Check if on_hold_timeout has passed without traffic since the last edit
        return bool(self.on_hold_timeout and self.on_hold_timeout.replace(tzinfo=UTC) <= dt.now(UTC))

    @become_online.expression
    def become_online(cls):
        now = func.current_timestamp()

        return or_(
            # online_at condition
            cls.came_online,
            # on_hold_timeout condition (only matters when no traffic since the last edit)
            and_(cls.on_hold_timeout.isnot(None), cls.on_hold_timeout <= now),
        )

    @hybrid_property
    def usage_percentage(self) -> float:
        if not self.data_limit or self.data_limit == 0:
            return 0.0
        return (self.used_traffic * 100) / self.data_limit

    @usage_percentage.expression
    def usage_percentage(cls):
        return case(
            (and_(cls.data_limit.isnot(None), cls.data_limit > 0), (cls.used_traffic * 100.0) / cls.data_limit),
            else_=0.0,
        )

    @hybrid_property
    def days_left(self) -> int:
        if not self.expire:
            return 0
        remaining_days = (self.expire.replace(tzinfo=UTC) - dt.now(UTC)).days
        return max(remaining_days, 0)

    @days_left.expression
    def days_left(cls):
        return case((cls.expire.isnot(None), func.floor(DaysDiff(cls.expire))), else_=0)


class SubscriptionUpdate(Base, CreatedAtUTCMixin):
    __tablename__ = "subscription_updates"
    __table_args__ = (
        Index("idx_subscription_updates_subscription_uuid", "subscription_uuid"),
        Index("idx_subscription_updates_subscription_created", "subscription_uuid", "created_at"),
        Index("idx_subscription_updates_created_at", "created_at"),
    )
    subscription_uuid: Mapped[UUID] = fk_uuid_column("subscriptions.uuid", ondelete="CASCADE")
    subscription: Mapped[Subscription] = relationship(back_populates="subscription_updates", init=False)
    user_agent: Mapped[str] = mapped_column(String(512))
    ip: Mapped[str | None] = mapped_column(String(64), nullable=True, default=None)
    hwid: Mapped[str | None] = mapped_column(String(256), nullable=True, default=None)


class SubscriptionHWID(Base, CreatedAtUTCMixin):
    __tablename__ = "subscription_hwids"
    __table_args__ = (
        UniqueConstraint("subscription_uuid", "hwid"),
        Index("ix_subscription_hwids_subscription_uuid", "subscription_uuid"),
        Index("ix_subscription_hwids_hwid", "hwid"),
        Index("ix_subscription_hwids_created_at", "created_at"),
        Index("ix_subscription_hwids_last_used_at", "last_used_at"),
    )
    subscription_uuid: Mapped[UUID] = fk_uuid_column("subscriptions.uuid", ondelete="CASCADE")
    subscription: Mapped[Subscription] = relationship(back_populates="hwids", init=False)
    hwid: Mapped[str] = mapped_column(String(256), nullable=False)
    device_os: Mapped[str | None] = mapped_column(String(256), default=None)
    os_version: Mapped[str | None] = mapped_column(String(128), default=None)
    device_model: Mapped[str | None] = mapped_column(String(256), default=None)
    last_used_at: Mapped[dt] = mapped_column(DateTime(timezone=True), default_factory=lambda: dt.now(UTC), init=False)


wireguard_peer_imports = Table(
    "wireguard_peer_imports",
    Base.metadata,
    fk_id_table_column("device_id", "subscription_hwids.id", ondelete="CASCADE", primary_key=True),
    Column("node_uuid", String(36), nullable=False),
    Column("inbound_tag", String(128), nullable=False),
    Column("public_key", String(44), nullable=False),
    Column("routes", JSON, nullable=False),
    Column("dns", Text, nullable=False),
    Column("client_routes", Text, nullable=False),
    Column("enabled", Boolean, nullable=False, server_default="true"),
    Column("generation", BigInteger, nullable=False, server_default="1"),
    Column("revision", Integer, nullable=False, server_default="1"),
    Column("peer_endpoint", Text, nullable=False, server_default=""),
    Column("peer_keepalive", Integer, nullable=False, server_default="0"),
    Column("remote_endpoint", Text, nullable=False),
    Column("mtu", Integer, nullable=False),
    Column("keepalive", Integer, nullable=False),
    Column("snapshot_at", DateTime(timezone=True), nullable=False),
    Column("upload", BigInteger),
    Column("download", BigInteger),
    UniqueConstraint("node_uuid", "inbound_tag", "public_key"),
)


wireguard_device_leases = Table(
    "wireguard_device_leases",
    Base.metadata,
    fk_id_table_column("device_id", "subscription_hwids.id", ondelete="CASCADE", primary_key=True),
    Column("network", String(64), primary_key=True),
    Column("address", String(64), nullable=False, unique=True),
    Column("key_seed", LargeBinary(32), nullable=False),
    Column("reserved", Boolean, nullable=False),
    Index("ix_wireguard_device_leases_network", "network"),
)


class SubscriptionUsageResetLogs(Base, IdMixin):
    __tablename__ = "subscription_usage_logs"
    __table_args__ = (
        # Index for user-specific queries sorted by time
        Index("ix_subscription_usage_logs_subscription_uuid_reset_at", "subscription_uuid", "reset_at"),
    )
    subscription_uuid: Mapped[UUID | None] = fk_uuid_column("subscriptions.uuid", ondelete="CASCADE", nullable=True)
    subscription: Mapped[Subscription] = relationship(back_populates="usage_logs", init=False)
    used_traffic_at_reset: Mapped[int] = mapped_column(BigInteger, nullable=False)
    reset_at: Mapped[dt] = mapped_column(DateTime(timezone=True), default=lambda: dt.now(UTC), init=False)


class SubscriptionTrafficResetOperation(Base):
    """Durable technical reset receipt, independent of mutable usage history."""

    __tablename__ = "subscription_traffic_reset_operations"

    # No FK: an old operation must remain spent even if the same subscription
    # UUID is deleted and recreated by its commercial owner.
    subscription_uuid: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    operation_uuid: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    applied_at: Mapped[dt] = mapped_column(DateTime(timezone=True), default_factory=lambda: dt.now(UTC))


class ProxyInbound(Base, IdMixin):
    __tablename__ = "inbounds"
    tag: Mapped[str] = mapped_column(String(256), unique=True, index=True)
    hosts: Mapped[list[ProxyHost]] = relationship(back_populates="inbound", init=False)
    groups: Mapped[list[Group]] = relationship(
        secondary=inbounds_groups_association, back_populates="inbounds", init=False
    )


@event.listens_for(ProxyInbound, "after_delete")
def delete_association_rows(mapper, connection, target):
    connection.execute(
        inbounds_groups_association.delete().where(inbounds_groups_association.c.inbound_id == target.id)
    )


class ProxyHostSecurity(str, Enum):
    inbound_default = "inbound_default"
    none = "none"
    tls = "tls"


class ProxyHostALPN(str, Enum):
    h1 = "http/1.1"
    h2 = "h2"
    h3 = "h3"


ProxyHostFingerprint = Enum(
    "ProxyHostFingerprint",
    {
        "none": "",
        "chrome": "chrome",
        "firefox": "firefox",
        "safari": "safari",
        "ios": "ios",
        "android": "android",
        "edge": "edge",
        "360": "360",
        "qq": "qq",
        "random": "random",
        "randomized": "randomized",
        "randomizednoalpn": "randomizednoalpn",
        "unsafe": "unsafe",
    },
)


class ProxyHost(Base, IdMixin):
    __tablename__ = "hosts"
    remark: Mapped[str] = mapped_column(String(256), unique=False, nullable=False)
    port: Mapped[int | None] = mapped_column(nullable=True)
    path: Mapped[str | None] = mapped_column(String(256), unique=False, nullable=True)
    priority: Mapped[int] = mapped_column(nullable=False)
    allowinsecure: Mapped[bool | None] = mapped_column(nullable=True)
    address: Mapped[set[str]] = mapped_column(StringArray(256), default_factory=set, unique=False, nullable=False)
    sni: Mapped[set[str] | None] = mapped_column(StringArray(1000), default_factory=set, unique=False, nullable=True)
    host: Mapped[set[str] | None] = mapped_column(StringArray(1000), default_factory=set, unique=False, nullable=True)
    inbound_tag: Mapped[str | None] = mapped_column(
        String(256), ForeignKey("inbounds.tag", ondelete="SET NULL", onupdate="CASCADE"), nullable=True, init=False
    )
    inbound: Mapped[ProxyInbound | None] = relationship(back_populates="hosts", init=False)
    security: Mapped[ProxyHostSecurity] = mapped_column(
        SQLEnum(ProxyHostSecurity),
        unique=False,
        default=ProxyHostSecurity.inbound_default,
    )
    alpn: Mapped[list[ProxyHostALPN] | None] = mapped_column(EnumArray(ProxyHostALPN, 14), default=list)
    fingerprint: Mapped[ProxyHostFingerprint] = mapped_column(
        SQLEnum(ProxyHostFingerprint),
        unique=False,
        default=ProxyHostSecurity.none,
        server_default=ProxyHostSecurity.none.name,
    )
    is_disabled: Mapped[bool | None] = mapped_column(default=False)
    fragment_settings: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), default=None)
    noise_settings: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), default=None)
    random_user_agent: Mapped[bool] = mapped_column(default=False, server_default="0")
    use_sni_as_host: Mapped[bool] = mapped_column(default=False, server_default="0")
    http_headers: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), default=None)
    transport_settings: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), default=None)
    mux_settings: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), default=None)
    status: Mapped[list[SubscriptionStatus] | None] = mapped_column(
        EnumArray(SubscriptionStatus, 60), default=list, server_default=""
    )
    ech: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), default=None)
    balancer_only: Mapped[bool] = mapped_column(default=False, server_default="0")
    vless_route: Mapped[str | None] = mapped_column(String(4), default=None)
    pinned_peer_cert_sha256: Mapped[str | None] = mapped_column(String(128), default=None)
    verify_peer_cert_by_name: Mapped[set[str] | None] = mapped_column(
        StringArray(1000), default_factory=set, unique=False, nullable=True
    )
    wireguard_overrides: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), default=None)
    final_mask_settings: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), default=None)
    cipher_suites: Mapped[str | None] = mapped_column(String(1024), default=None)


class System(Base, IdMixin):
    __tablename__ = "system"
    uplink: Mapped[int] = mapped_column(BigInteger, default=0)
    downlink: Mapped[int] = mapped_column(BigInteger, default=0)


class JWT(Base, IdMixin):
    __tablename__ = "jwt"

    secret_key: Mapped[str] = mapped_column(String(64), default=lambda: os.urandom(32).hex())


class NodeConnectionType(str, Enum):
    grpc = "grpc"
    rest = "rest"


class NodeStatus(str, Enum):
    connected = "connected"
    connecting = "connecting"
    error = "error"
    disabled = "disabled"
    limited = "limited"


# Additive WayLane Agent identity; no mutation of the existing Node model.
node_discovery_invitations = Table(
    "node_discovery_invitations",
    Base.metadata,
    Column("id", BigInteger, primary_key=True, autoincrement=True),
    Column("token_hash", String(64), unique=True, nullable=False),
    Column("label", String(120), nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("expires_at", DateTime(timezone=True)),
    Column("revoked", String(1), server_default="0", nullable=False),
    Column("auto_approve", String(1), server_default="0", nullable=False),
)

node_agent_registrations = Table(
    "node_agent_registrations",
    Base.metadata,
    Column("node_uuid", String(36), primary_key=True),
    Column("secret_hash", String(64), nullable=False),
    Column(
        "invitation_id",
            ForeignKey("node_discovery_invitations.id", ondelete="RESTRICT"),
        nullable=True,
    ),
    Column("legacy_node_id", BigInteger, ForeignKey("nodes.id", ondelete="SET NULL"), unique=True),
    Column("display_name", String(128), nullable=False),
    Column("status", String(16), nullable=False),
    Column("agent_version", String(32), nullable=False),
    Column("node_image", String(128), nullable=True),
    Column("preferred_registry_repository", String(55), nullable=True),
    Column("peer_observation", JSON(), nullable=True),
    Column("observed_ip", String(45)),
    Column("reported_ipv4", String(45)),
    Column("reported_ipv6", String(45)),
    Column("capabilities", JSON(), nullable=False),
    Column("machine_metrics", JSON(), nullable=True),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("last_seen_at", DateTime(timezone=True)),
)
Index("ix_node_agent_registrations_status", node_agent_registrations.c.status)

# Desired Xray state is separate from legacy Node/Core records.
# Only the authenticated Agent may reconcile this on its private Docker.
node_core_commands = Table(
    "node_core_commands", Base.metadata,
    Column("node_uuid", String(36), ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("operation", String(16), primary_key=True),
    Column("operation_id", String(36), nullable=False, unique=True),
    Column("generation", Integer, nullable=False),
    Column("engine", String(16), nullable=False),
    Column("status", String(16), nullable=False),
    Column("request", JSON(), nullable=False),
    Column("events", JSON(), nullable=False),
    Column("expires_at", BigInteger, nullable=False),
)


node_agent_xray_desired = Table(
    "node_agent_xray_desired",
    Base.metadata,
    Column(
        "node_uuid", String(36), ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True
    ),
    Column("generation", Integer, nullable=False),
    Column("action", String(16), nullable=False),
    Column("image_version", String(32), nullable=False),
    Column("config", JSON(), nullable=True),
    Column("region", String(64), nullable=True),
    Column("source_core_id", BigInteger, ForeignKey("core_configs.id", ondelete="RESTRICT"), nullable=True),
    Column("release_install_operation_id", String(36), nullable=True),
    Column("release_install_image", String(128), nullable=True),
    Column("release_install_observed_generation", Integer, nullable=True),
    Column("applied_generation", Integer, nullable=False, server_default="0"),
    Column("runtime_status", String(16), nullable=False, server_default="pending"),
    Column("last_error", String(300), nullable=True),
    Column("updated_at", DateTime(timezone=True), nullable=False),
    Column("reported_at", DateTime(timezone=True), nullable=True),
)


node_agent_xray_release_installs = Table(
    "node_agent_xray_release_installs", Base.metadata,
    Column("node_uuid", String(36), ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("operation_id", String(36), nullable=False, unique=True),
    Column("actor_id", BigInteger, nullable=False),
    Column("phase", String(24), nullable=False),
    Column("baseline", JSON(), nullable=False),
    Column("release_id", String(32), nullable=False),
    Column("artifact", JSON(), nullable=False),
    Column("expires_at", BigInteger, nullable=False),
    Column("outcome", JSON(), nullable=False),
)


# Per-Node registry configuration, managed in the Panel and encrypted at rest.
# Only sanitized metadata is returned to the browser.
node_agent_registry_settings = Table(
    "node_agent_registry_settings",
    Base.metadata,
    Column("node_uuid", String(36), ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("repository", String(55), primary_key=True),
    Column("username", String(128), nullable=True),
    Column("encrypted_password", Text(), nullable=True),
    Column("updated_at", DateTime(timezone=True), nullable=False),
)


# One encrypted shared GHCR read credential; operator manages it in the
# dedicated Node Tokens page, not through per-Node ENV/Compose configuration.
node_shared_registry_credentials = Table(
    "node_shared_registry_credentials",
    Base.metadata,
    Column("registry", String(24), primary_key=True),
    Column("username", String(128), nullable=False),
    Column("encrypted_token", Text(), nullable=False),
    Column("updated_at", DateTime(timezone=True), nullable=False),
)


# Operator-triggered, per-Node release/reconnect state. Never store Node
# enrollment secrets or private Agent Unix paths in this durable journal.
node_agent_operations = Table(
    "node_agent_operations",
    Base.metadata,
    Column("node_uuid", String(36),
           ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("operation_id", String(36), nullable=False, unique=True),
    Column("generation", Integer, nullable=False),
    Column("action", String(16), nullable=False),
    Column("image", String(128), nullable=True),
    Column("previous_image", String(128), nullable=True),
    Column("status", String(16), nullable=False),
    Column("phase", String(32), nullable=False),
    Column("progress", Integer, nullable=False),
    Column("error_code", String(64), nullable=True),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("updated_at", DateTime(timezone=True), nullable=False),
    Column("reported_at", DateTime(timezone=True), nullable=True),
)


# Explicit opt-in for auto-managed subscription accounts on autonomous Xray.
# No credentials live in this table or the persisted Xray desired config;
# current commercial admission is resolved only into authenticated WSS frames.
node_agent_xray_managed_inbounds = Table(
    "node_agent_xray_managed_inbounds",
    Base.metadata,
    Column("node_uuid", String(36),
           ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("inbound_tag", String(128), primary_key=True),
    Column("created_at", DateTime(timezone=True), nullable=False),
)
Index("ix_node_agent_xray_managed_inbounds_tag", node_agent_xray_managed_inbounds.c.inbound_tag)


# Cumulative Xray cursors track observed bytes and the last confirmed quota baseline.
# The subscription UUID remains available for forensic reads after deletion;
# no alternate user identity is introduced.
node_agent_xray_usage_cursors = Table(
    "node_agent_xray_usage_cursors",
    Base.metadata,
    Column("node_uuid", String(36),
           ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("subscription_uuid", Uuid(as_uuid=True), primary_key=True),
    Column("epoch_started_at", DateTime(timezone=True), nullable=False),
    Column("uplink", BigInteger, nullable=False),
    Column("downlink", BigInteger, nullable=False),
    Column("total_uplink", BigInteger, nullable=False),
    Column("total_downlink", BigInteger, nullable=False),
    # The commercial cursor is separate from diagnostic totals. On first
    # authorization, baseline without charging historic observations.
    Column("billing_ready", Boolean, nullable=False, server_default=text("false")),
    Column("accounted_uplink", BigInteger, nullable=False, server_default=text("0")),
    Column("accounted_downlink", BigInteger, nullable=False, server_default=text("0")),
    Column("observed_at", DateTime(timezone=True), nullable=False),
)
Index("ix_node_agent_xray_usage_cursors_subscription_uuid",
      node_agent_xray_usage_cursors.c.subscription_uuid)


# Incremental non-reset Xray observations grouped by UTC hour. No legacy
# numeric Node ID and no credential/PII. Out-of-order epochs remain excluded
# by the cursor before touching these aggregates.
node_agent_xray_usage_hours = Table(
    "node_agent_xray_usage_hours",
    Base.metadata,
    Column("node_uuid", String(36), ForeignKey(
        "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("subscription_uuid", Uuid(as_uuid=True), primary_key=True),
    Column("bucket_start", DateTime(timezone=True), primary_key=True),
    Column("uplink", BigInteger, nullable=False),
    Column("downlink", BigInteger, nullable=False),
)
Index("ix_node_agent_xray_usage_hours_bucket",
      node_agent_xray_usage_hours.c.bucket_start)


node_agent_blazecore_usage_hours = Table(
    "node_agent_blazecore_usage_hours", Base.metadata,
    Column("node_uuid", String(36), ForeignKey(
        "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("subscription_uuid", Uuid(as_uuid=True), primary_key=True),
    Column("bucket_start", DateTime(timezone=True), primary_key=True),
    Column("uplink", BigInteger, nullable=False),
    Column("downlink", BigInteger, nullable=False),
)

node_agent_blazecore_scope_cursors = Table(
    "node_agent_blazecore_scope_cursors", Base.metadata,
    Column("node_uuid", String(36), ForeignKey(
        "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("subscription_uuid", Uuid(as_uuid=True), primary_key=True),
    Column("tag", String(64), primary_key=True),
    Column("epoch", String(36), nullable=False),
    Column("generation", Integer, nullable=False),
    Column("profile_revision", Integer, nullable=False),
    Column("credential_digest", String(64), nullable=False),
    Column("expires", BigInteger, nullable=False),
    Column("uplink", String(20), nullable=False),
    Column("downlink", String(20), nullable=False),
)
node_agent_blazecore_totals = Table(
    "node_agent_blazecore_totals", Base.metadata,
    Column("node_uuid", String(36), ForeignKey(
        "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("uplink", BigInteger, nullable=False),
    Column("downlink", BigInteger, nullable=False),
)

node_agent_blazecore_peer_rebase = Table(
    "node_agent_blazecore_peer_rebase", Base.metadata,
    Column("node_uuid", String(36), ForeignKey(
        "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
)


node_agent_blazecore_peer_cursors = Table(
    "node_agent_blazecore_peer_cursors", Base.metadata,
    Column("node_uuid", String(36), ForeignKey(
        "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("epoch", String(36), primary_key=True),
    Column("detail_id", String(20), primary_key=True),
    Column("peer_id", String(32), nullable=False),
    Column("billing_ready", Boolean, nullable=False),
    Column("uplink", String(20), nullable=False),
    Column("downlink", String(20), nullable=False),
)

node_agent_blazecore_peer_hours = Table(
    "node_agent_blazecore_peer_hours", Base.metadata,
    Column("node_uuid", String(36), ForeignKey(
        "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("bucket_start", DateTime(timezone=True), primary_key=True),
    Column("peer_id", String(32), primary_key=True),
    Column("subscription_uuid", Uuid(as_uuid=True), nullable=False),
    Column("config_id", String(36), nullable=False),
    Column("device_id", String(32), nullable=False),
    Column("inbound_tag", String(128), nullable=False),
    Column("uplink", BigInteger, nullable=False),
    Column("downlink", BigInteger, nullable=False),
)

Index("ix_blaze_peer_bucket", node_agent_blazecore_peer_hours.c.bucket_start)
Index("ix_blaze_peer_device", node_agent_blazecore_peer_hours.c.subscription_uuid,
      node_agent_blazecore_peer_hours.c.device_id, node_agent_blazecore_peer_hours.c.bucket_start)
Index("ix_blaze_usage_bucket", node_agent_blazecore_usage_hours.c.bucket_start)


# Durable, sanitized control events replace the old Node RPC log stream.
node_agent_events = Table(
    "node_agent_events",
    Base.metadata,
    Column("event_uuid", String(36), primary_key=True),
    Column("node_uuid", String(36),
           ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"),
           nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("kind", String(32), nullable=False),
    Column("core_id", String(32), nullable=True),
    Column("generation", Integer, nullable=True),
    Column("status", String(24), nullable=True),
    Column("operation", String(24), nullable=True),
    Column("error_code", String(64), nullable=True),
)
Index("ix_node_agent_events_node_created",
      node_agent_events.c.node_uuid, node_agent_events.c.created_at)


# Retired standalone AWG journal, retained for historical inventories and rollbacks.
# Do not replay or reconcile these rows through the active control plane.
node_agent_awg_desired = Table(
    "node_agent_awg_desired", Base.metadata,
    Column("node_uuid", String(36),
           ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("generation", Integer, nullable=False),
    Column("action", String(16), nullable=False),
    Column("config", JSON(), nullable=True),
    Column("applied_generation", Integer, nullable=False, server_default="0"),
    Column("runtime_status", String(16), nullable=False, server_default="pending"),
    Column("last_error", String(300), nullable=True),
    Column("updated_at", DateTime(timezone=True), nullable=False),
    Column("reported_at", DateTime(timezone=True), nullable=True),
)


# Experimental BlazeCore lifecycle has its own durable generation.
node_agent_blazecore_desired = Table(
    "node_agent_blazecore_desired", Base.metadata,
    Column("node_uuid", String(36),
           ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("generation", Integer, nullable=False),
    Column("action", String(16), nullable=False),
    Column("image", String(128), nullable=True),
    Column("config", JSON(), nullable=True),
    Column("applied_generation", Integer, nullable=False, server_default="0"),
    Column("runtime_status", String(16), nullable=False, server_default="pending"),
    Column("last_error", String(300), nullable=True),
    Column("updated_at", DateTime(timezone=True), nullable=False),
    Column("reported_at", DateTime(timezone=True), nullable=True),
)


node_agent_blazecore_replacements = Table(
    "node_agent_blazecore_replacements", Base.metadata,
    Column("node_uuid", String(36), ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("operation_id", String(36), nullable=False, unique=True),
    Column("actor_id", BigInteger, nullable=False),
    Column("phase", String(24), nullable=False),
    Column("expires_at", BigInteger, nullable=False),
    Column("baseline", JSON(), nullable=False),
    Column("artifact", JSON(), nullable=False),
    Column("outcome", JSON(), nullable=False),
)


# Experimental admission is an explicit group binding for one deployed
# BlazeCore generation. It is not inherited from Xray or an enrollment.
node_agent_blazecore_groups = Table(
    "node_agent_blazecore_groups", Base.metadata,
    Column("node_uuid", String(36), ForeignKey(
        "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    fk_id_table_column("group_id", "groups.id", nullable=False, ondelete="CASCADE"),
    Column("generation", Integer, nullable=False),
)

# Exact decimal uint64 cumulative values, once per runtime epoch and issued
# subject. Diagnostic only: never write a commercial subscription counter.
node_agent_blazecore_usage = Table(
    "node_agent_blazecore_usage", Base.metadata,
    Column("node_uuid", String(36), ForeignKey(
        "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("epoch", String(36), primary_key=True),
    Column("subscription_uuid", Uuid(as_uuid=True), primary_key=True),
    Column("generation", Integer, nullable=False),
    Column("uplink", String(20), nullable=False),
    Column("downlink", String(20), nullable=False),
    Column("issued_at", DateTime(timezone=True), nullable=False),
    Column("observed_at", DateTime(timezone=True), nullable=True),
    Column("lease_expires_at", String(20), nullable=True),
    Column("issued_expiry", String(20), nullable=True),
    Column("issued_revision", String(20), nullable=True),
    Column("issued_sync_id", String(36), nullable=True),
    Column("issued_credential_digest", String(64), nullable=True),
    Column("confirmed_credential_digest", String(64), nullable=True),
    Column("issued_profile_revision", Integer, nullable=True),
    Column("confirmed_profile_revision", Integer, nullable=True),
    Column("lease_observed_at", DateTime(timezone=True), nullable=True),
    Column("billing_ready", Boolean, nullable=False, server_default=text("false")),
)


# Reusable BlazeCore documents are encrypted independently of a Node lifecycle.
blazecore_saved_configs = Table(
    "blazecore_saved_configs", Base.metadata,
    Column("id", String(36), primary_key=True),
    Column("archived_at", DateTime(timezone=True), nullable=True),
    Column("show_in_hosts", Boolean, nullable=False, server_default=text("false")),
    Column("name", String(128), nullable=False, unique=True),
    Column("revision", Integer, nullable=False),
    Column("encrypted_native_config", Text, nullable=False),
    Column("encrypted_xhttp_publications", Text, nullable=True),
    Column("native_summary", JSON(), nullable=False),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("updated_at", DateTime(timezone=True), nullable=False),
)


node_xray_document_sources = Table(
    "node_xray_document_sources", Base.metadata,
    Column("node_uuid", String(36), ForeignKey("node_agent_xray_desired.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("config_id", String(36), ForeignKey("blazecore_saved_configs.id", ondelete="RESTRICT"), nullable=False),
    Column("revision", Integer, nullable=False),
)


management_mcp_proposals = Table(
    "management_mcp_proposals", Base.metadata,
    Column("proposal_id", String(36), primary_key=True),
    Column("actor", String(64), nullable=False),
    Column("config_id", String(36), nullable=False),
    Column("revision", Integer, nullable=False),
    Column("before_mode", String(8), nullable=False),
    Column("before_seconds", Integer, nullable=False),
    Column("after_mode", String(8), nullable=False),
    Column("after_seconds", Integer, nullable=False),
    Column("fingerprint", String(64), nullable=False),
    Column("expires", BigInteger, nullable=False),
    Column("state", String(12), nullable=False),
    Column("operator", String(64)),
    Column("decided_at", BigInteger),
    Column("applied_revision", Integer),
)

Index("ix_management_mcp_proposals_config_actor", management_mcp_proposals.c.config_id, management_mcp_proposals.c.actor)
Index("ix_management_mcp_proposals_state_expires", management_mcp_proposals.c.state, management_mcp_proposals.c.expires)


blazecore_apply_plans = Table(
    "blazecore_apply_plans", Base.metadata,
    Column("node_uuid", String(36), ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("operation_id", String(36), nullable=False, unique=True),
    Column("config_id", String(36), nullable=False),
    Column("config_revision", Integer, nullable=False),
    Column("generation", Integer, nullable=False),
    Column("profile_revision", Integer, nullable=False),
    Column("expires", BigInteger, nullable=False),
    Column("status", String(16), nullable=False),
    Column("candidate", Text, nullable=True),
    Column("receipt", JSON, nullable=True),
)


# Public TLS profile is independent of the child lifecycle. Only references
# and public parameters are stored here; TLS secrets are hydrated for WSS.
node_agent_blazecore_profiles = Table(
    "node_agent_blazecore_profiles", Base.metadata,
    Column("node_uuid", String(36), ForeignKey(
        "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    Column("generation", Integer, nullable=False),
    Column("revision", Integer, nullable=False),
    Column("applied_revision", Integer, nullable=False, server_default="0"),
    Column("host", String(253), nullable=True),
    Column("ports", JSON(), nullable=False),
    Column("encrypted_native_config", Text, nullable=True),
    Column("encrypted_xhttp_publications", Text, nullable=True),
    Column("source_config_id", String(36), ForeignKey("blazecore_saved_configs.id", ondelete="SET NULL"), nullable=True),
    Column("source_config_revision", Integer, nullable=True),
    Column("tls_references", JSON(), nullable=True),
    Column("tls_refresh_operation", String(36), nullable=True),
    Column("tls_refresh_at", DateTime(timezone=True), nullable=True),
    Column("xhttp_publications_revision", Integer, nullable=True),
    Column("native_summary", JSON(), nullable=True),
    Column("preset_id", String(36), ForeignKey("tls_presets.id", ondelete="RESTRICT"), nullable=True),
    Column("certificate_revision", Integer, nullable=True),
    Column("status", String(16), nullable=False, server_default="pending"),
    Column("epoch", String(36), nullable=True),
    Column("native_generation", String(20), nullable=True),
    Column("last_error", String(64), nullable=True),
    Column("updated_at", DateTime(timezone=True), nullable=False),
    Column("reported_at", DateTime(timezone=True), nullable=True),
)
Index("ix_node_agent_blazecore_profiles_preset", node_agent_blazecore_profiles.c.preset_id)


class Node(Base, CreatedAtUTCMixin):
    __tablename__ = "nodes"
    name: Mapped[str] = mapped_column(CaseSensitiveString(256), unique=True)
    address: Mapped[str] = mapped_column(String(256), unique=False, nullable=False)
    port: Mapped[int] = mapped_column(unique=False, nullable=False)
    api_port: Mapped[int] = mapped_column(unique=False, nullable=False, server_default="62051")
    xray_version: Mapped[str | None] = mapped_column(String(32), nullable=True, init=False)
    message: Mapped[str | None] = mapped_column(String(1024), nullable=True, init=False)
    server_ca: Mapped[str] = mapped_column(String(2048), nullable=False)
    api_key: Mapped[str | None] = mapped_column(String(36))
    node_version: Mapped[str | None] = mapped_column(String(32), nullable=True, init=False)
    core_config_id: Mapped[int | None] = fk_id_column("core_configs.id", ondelete="SET NULL", nullable=True)
    user_usages: Mapped[list[NodeSubscriptionUsage]] = relationship(
        back_populates="node", cascade="all, delete-orphan", init=False
    )
    usages: Mapped[list[NodeUsage]] = relationship(back_populates="node", cascade="all, delete-orphan", init=False)
    usage_logs: Mapped[list[NodeUsageResetLogs]] = relationship(
        back_populates="node", cascade="all, delete-orphan", init=False
    )
    core_config: Mapped[CoreConfig | None] = relationship("CoreConfig", init=False)
    stats: Mapped[list[NodeStat]] = relationship(back_populates="node", cascade="all, delete-orphan", init=False)
    status: Mapped[NodeStatus] = mapped_column(SQLEnum(NodeStatus), default=NodeStatus.connecting)
    last_status_change: Mapped[dt | None] = mapped_column(DateTime(timezone=True), init=False)
    uplink: Mapped[int] = mapped_column(BigInteger, default=0)
    downlink: Mapped[int] = mapped_column(BigInteger, default=0)
    data_limit: Mapped[int] = mapped_column(BigInteger, default=0)
    data_limit_reset_strategy: Mapped[DataLimitResetStrategy] = mapped_column(
        SQLEnum(DataLimitResetStrategy),
        default=DataLimitResetStrategy.no_reset,
    )
    reset_time: Mapped[int] = mapped_column(default=-1, server_default=text("-1"))
    usage_coefficient: Mapped[float] = mapped_column(Float, server_default=text("1.0"), default=1)
    connection_type: Mapped[NodeConnectionType] = mapped_column(
        SQLEnum(NodeConnectionType),
        unique=False,
        default=NodeConnectionType.grpc,
        server_default=NodeConnectionType.grpc.name,
    )
    keep_alive: Mapped[int] = mapped_column(unique=False, default=0)
    default_timeout: Mapped[int] = mapped_column(default=10, server_default=text("10"))
    internal_timeout: Mapped[int] = mapped_column(default=15, server_default=text("15"))
    proxy_url: Mapped[str | None] = mapped_column(String(256), default="", unique=False, nullable=True)
    sort_order: Mapped[int] = mapped_column(default=0, server_default=text("0"))
    _reseted_uplink_query: Mapped[int | None] = query_expression(repr=False)
    _reseted_downlink_query: Mapped[int | None] = query_expression(repr=False)

    @hybrid_property
    def reseted_uplink(self) -> int:
        if self._reseted_uplink_query is not None:
            return int(self._reseted_uplink_query)
        return int(sum([log.uplink for log in self.usage_logs]))

    @reseted_uplink.expression
    def reseted_uplink(cls):
        return (
            select(func.sum(NodeUsageResetLogs.uplink))
            .where(NodeUsageResetLogs.node_id == cls.id)
            .label("reseted_uplink")
        )

    @hybrid_property
    def reseted_downlink(self) -> int:
        if self._reseted_downlink_query is not None:
            return int(self._reseted_downlink_query)
        return int(sum([log.downlink for log in self.usage_logs]))

    @reseted_downlink.expression
    def reseted_downlink(cls):
        return (
            select(func.sum(NodeUsageResetLogs.downlink))
            .where(NodeUsageResetLogs.node_id == cls.id)
            .label("reseted_downlink")
        )

    @property
    def lifetime_uplink(self) -> int:
        return self.reseted_uplink + self.uplink

    @property
    def lifetime_downlink(self) -> int:
        return self.reseted_downlink + self.downlink

    @property
    def lifetime_used_traffic(self) -> int:
        return self.lifetime_uplink + self.lifetime_downlink

    @hybrid_property
    def is_limited(self) -> bool:
        return self.data_limit is not None and self.data_limit > 0 and self.data_limit <= self.used_traffic

    @is_limited.expression
    def is_limited(cls):
        return and_(cls.data_limit.isnot(None), cls.data_limit > 0, cls.data_limit <= cls.used_traffic)

    @hybrid_property
    def used_traffic(self) -> int:
        return self.downlink + self.uplink

    @used_traffic.expression
    def used_traffic(cls):
        return cls.downlink + cls.uplink


class NodeSubscriptionUsage(Base, IdMixin):
    __tablename__ = "node_subscription_usages"
    __table_args__ = (
        UniqueConstraint("created_at", "subscription_uuid", "node_id"),
        # Indexes for common queries
        Index(
            "ix_node_subscription_usages_subscription_uuid_created_at", "subscription_uuid", "created_at"
        ),  # Subscription-specific queries with time range
        Index(
            "ix_node_subscription_usages_node_id_created_at", "node_id", "created_at"
        ),  # Node-specific queries with time range
        Index("ix_node_subscription_usages_created_at", "created_at"),  # Time-based cleanup/aggregation
    )
    created_at: Mapped[dt] = mapped_column(DateTime(timezone=True), unique=False)  # 10 minute per record
    subscription_uuid: Mapped[UUID] = fk_uuid_column("subscriptions.uuid", ondelete="CASCADE")
    subscription: Mapped[Subscription] = relationship(back_populates="node_usages", init=False)
    node_id: Mapped[int | None] = fk_id_column("nodes.id", ondelete="CASCADE")
    node: Mapped[Node] = relationship(back_populates="user_usages", init=False)
    used_traffic: Mapped[int] = mapped_column(BigInteger, default=0)


class NodeUsage(Base, IdMixin):
    __tablename__ = "node_usages"
    __table_args__ = (
        UniqueConstraint("created_at", "node_id"),
        # Index for time-based queries and cleanup
        Index("ix_node_usages_created_at", "created_at"),
        # The unique constraint already creates an index on (created_at, node_id)
    )
    created_at: Mapped[dt] = mapped_column(DateTime(timezone=True), unique=False)  # 10 minute per record
    node_id: Mapped[int | None] = fk_id_column("nodes.id", ondelete="CASCADE")
    node: Mapped[Node] = relationship(back_populates="usages", init=False)
    uplink: Mapped[int] = mapped_column(BigInteger, default=0)
    downlink: Mapped[int] = mapped_column(BigInteger, default=0)


class NodeUsageResetLogs(Base, CreatedAtUTCMixin):
    __tablename__ = "node_usage_reset_logs"
    __table_args__ = (
        # Index for node-specific queries sorted by time
        Index("ix_node_usage_reset_logs_node_id_created_at", "node_id", "created_at"),
    )
    node_id: Mapped[int] = fk_id_column("nodes.id", ondelete="CASCADE")
    node: Mapped[Node] = relationship(back_populates="usage_logs", init=False)
    uplink: Mapped[int] = mapped_column(BigInteger, nullable=False)
    downlink: Mapped[int] = mapped_column(BigInteger, nullable=False)


class NotificationReminder(Base, CreatedAtUTCMixin):
    __tablename__ = "notification_reminders"
    subscription_uuid: Mapped[UUID] = fk_uuid_column("subscriptions.uuid", ondelete="CASCADE")
    subscription: Mapped[Subscription] = relationship(back_populates="notification_reminders", init=False)
    type: Mapped[ReminderType] = mapped_column(SQLEnum(ReminderType))
    threshold: Mapped[int | None] = mapped_column(default=None)
    expires_at: Mapped[dt | None] = mapped_column(DateTime(timezone=True), default=None)


class AdminNotificationReminder(Base, CreatedAtUTCMixin):
    __tablename__ = "admin_notification_reminders"
    __table_args__ = (
        Index("ix_admin_notification_reminders_admin_id_type", "admin_id", "type"),
        UniqueConstraint(
            "admin_id", "type", "threshold", name="uq_admin_notification_reminders_admin_id_type_threshold"
        ),
    )
    admin_id: Mapped[int] = fk_id_column("admins.id", ondelete="CASCADE")
    admin: Mapped[Admin] = relationship(back_populates="notification_reminders", init=False)
    type: Mapped[ReminderType] = mapped_column(SQLEnum(ReminderType))
    threshold: Mapped[int] = mapped_column(server_default="0", default=0)


class Group(Base, IdMixin):
    __tablename__ = "groups"
    name: Mapped[str] = mapped_column(String(64))
    subscriptions: Mapped[list[Subscription]] = relationship(
        secondary=subscriptions_groups_association, back_populates="groups", init=False
    )
    inbounds: Mapped[list[ProxyInbound]] = relationship(secondary=inbounds_groups_association, back_populates="groups")
    is_disabled: Mapped[bool] = mapped_column(server_default="0", default=False)
    _total_users_query: Mapped[int | None] = query_expression(repr=False)

    @hybrid_property
    def inbound_ids(self) -> list[int]:
        return [inbound.id for inbound in self.inbounds]

    @inbound_ids.expression
    def inbound_ids(cls):
        return (
            select(func.aggregate_strings(ProxyInbound.id, ","))
            .select_from(inbounds_groups_association)
            .join(ProxyInbound, inbounds_groups_association.c.inbound_id == ProxyInbound.id)
            .where(inbounds_groups_association.c.group_id == cls.id)
            .scalar_subquery()
            .label("inbound_ids")
        )

    @hybrid_property
    def inbound_tags(self) -> list[str]:
        return [inbound.tag for inbound in self.inbounds]

    @inbound_tags.expression
    def inbound_tags(cls):
        return (
            select(func.aggregate_strings(ProxyInbound.tag, ","))
            .select_from(inbounds_groups_association)
            .join(ProxyInbound, inbounds_groups_association.c.inbound_id == ProxyInbound.id)
            .where(inbounds_groups_association.c.group_id == cls.id)
            .scalar_subquery()
            .label("inbound_tags")
        )

    @hybrid_property
    def total_users(self) -> int:
        # Populated by a SQL COUNT (with_expression / load_group_attrs) so group
        # summaries never have to hydrate every member.
        if self._total_users_query is not None:
            return int(self._total_users_query)
        return len(self.subscriptions)

    @total_users.expression
    def total_users(cls):
        return (
            select(func.count(subscriptions_groups_association.c.subscription_uuid))
            .where(subscriptions_groups_association.c.groups_id == cls.id)
            .scalar_subquery()
            .label("total_users")
        )


class CoreType(str, Enum):
    xray = "xray"
    wg = "wg"
    mtproto = "mtproto"
    singbox = "singbox"


class CoreConfig(Base, CreatedAtUTCMixin):
    __tablename__ = "core_configs"
    archived_at: Mapped[dt | None] = mapped_column(DateTime(timezone=True), default=None, init=False)
    show_in_hosts: Mapped[bool] = mapped_column(default=False, server_default=text("false"), init=False)
    revision: Mapped[int] = mapped_column(default=1, server_default=text("1"), init=False)
    name: Mapped[str] = mapped_column(String(256))
    config: Mapped[dict[str, Any]] = mapped_column(JSON(False))
    type: Mapped[CoreType] = mapped_column(SQLEnum(CoreType), default=CoreType.xray, server_default=CoreType.xray)
    exclude_inbound_tags: Mapped[set[str] | None] = mapped_column(StringArray(2048), default_factory=set)
    fallbacks_inbound_tags: Mapped[set[str] | None] = mapped_column(StringArray(2048), default_factory=set)
    sort_order: Mapped[int] = mapped_column(default=0, server_default=text("0"))


core_editor_history = Table(
    "core_editor_history", Base.metadata,
    Column("document", String(48), primary_key=True),
    Column("revision", Integer, primary_key=True),
    Column("xray_id", BigInteger, ForeignKey("core_configs.id", ondelete="CASCADE")),
    Column("blaze_id", String(36), ForeignKey("blazecore_saved_configs.id", ondelete="CASCADE")),
    Column("created_at", DateTime(timezone=True), nullable=False),
    Column("ciphertext", Text, nullable=False),
)


class WireGuardSubnet(Base, IdMixin):
    """Allocation state of one WireGuard client subnet: a free-list plus a high-water offset.

    One row per exact client network (identical CIDRs across cores share the row). Allocating
    pops the free-list or takes next_offset; releasing pushes the offset back. Users' assigned
    IPs stay in their proxy_settings; this row only guarantees no offset is handed out twice.
    Resizing changes the network key — reconcile rebuilds the row and keeps peer IPs that still fit.
    """

    __tablename__ = "wireguard_subnets"
    network: Mapped[str] = mapped_column(String(64), unique=True)  # canonical CIDR, e.g. 10.0.0.0/24 or fd00::/64
    next_offset: Mapped[int] = mapped_column(BigInteger, default=1)
    free_offsets: Mapped[list] = mapped_column(JSON(True), default_factory=list)


class NodeStat(Base, CreatedAtUTCMixin):
    __tablename__ = "node_stats"
    node_id: Mapped[int] = fk_id_column("nodes.id")
    node: Mapped[Node] = relationship(back_populates="stats", init=False)
    mem_total: Mapped[int] = mapped_column(BigInteger, unique=False, nullable=False)
    mem_used: Mapped[int] = mapped_column(BigInteger, unique=False, nullable=False)
    cpu_cores: Mapped[int] = mapped_column(unique=False, nullable=False)
    cpu_usage: Mapped[float] = mapped_column(Float, unique=False, nullable=False)
    incoming_bandwidth_speed: Mapped[int] = mapped_column(BigInteger, unique=False, nullable=False)
    outgoing_bandwidth_speed: Mapped[int] = mapped_column(BigInteger, unique=False, nullable=False)


class Settings(Base, IdMixin):
    __tablename__ = "settings"
    webhook: Mapped[dict] = mapped_column(JSON())
    notification_enable: Mapped[dict] = mapped_column(JSON())
    subscription: Mapped[dict] = mapped_column(JSON())
    hwid: Mapped[dict] = mapped_column(JSON())
    general: Mapped[dict] = mapped_column(JSON())


class AdminRole(Base, CreatedAtUTCMixin):
    __tablename__ = "admin_roles"
    name: Mapped[str] = mapped_column(String(64), unique=True)
    is_owner: Mapped[bool] = mapped_column(default=False, server_default="0")
    permissions: Mapped[dict] = mapped_column(PostgresJSONB, default_factory=dict)
    limits: Mapped[dict] = mapped_column(PostgresJSONB, default_factory=dict)
    features: Mapped[dict] = mapped_column(PostgresJSONB, default_factory=dict)
    access: Mapped[dict] = mapped_column(PostgresJSONB, default_factory=dict)
    hwid: Mapped[dict] = mapped_column(PostgresJSONB, default_factory=dict)
    disabled_when_limited: Mapped[bool] = mapped_column(default=False, server_default="0")
    disconnect_users_when_limited: Mapped[bool] = mapped_column(default=True, server_default="1")
    disconnect_users_when_disabled: Mapped[bool] = mapped_column(default=True, server_default="1")
    admins: Mapped[list[Admin]] = relationship(back_populates="role", init=False, viewonly=True, lazy="noload")

    @hybrid_property
    def is_builtin(self) -> bool:
        """True for the 3 default roles (owner, administrator, operator) that cannot be deleted."""
        return self.id <= 3

    @is_builtin.expression
    def is_builtin(cls):
        return cls.id <= 3


class APIKeyStatus(str, Enum):
    active = "active"
    disabled = "disabled"


class APIKey(Base, CreatedAtUTCMixin):
    __tablename__ = "api_keys"
    __table_args__ = (
        UniqueConstraint("key_hash"),
        UniqueConstraint("admin_id", "name"),
        Index("ix_api_keys_admin_id", "admin_id"),
        Index("ix_api_keys_created_at", "created_at"),
        Index("ix_api_keys_expire_date", "expire_date"),
    )

    admin_id: Mapped[int] = fk_id_column("admins.id", ondelete="CASCADE")
    admin: Mapped[Admin] = relationship(back_populates="api_keys", init=False)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    key_hash: Mapped[str] = mapped_column(String(128), nullable=False)
    api_key_trimmed: Mapped[str] = mapped_column(String(16))
    permissions: Mapped[dict] = mapped_column(PostgresJSONB, default_factory=dict)
    inherit_permissions: Mapped[bool] = mapped_column(default=True, server_default="1")
    note: Mapped[str | None] = mapped_column(String(512), default=None)
    expire_date: Mapped[dt | None] = mapped_column(DateTime(timezone=True), default=None)
    revoked_at: Mapped[dt | None] = mapped_column(DateTime(timezone=True), default=None)
    status: Mapped[APIKeyStatus] = mapped_column(
        SQLEnum(APIKeyStatus, name="apikeystatus", create_constraint=True),
        default=APIKeyStatus.active,
        server_default="active",
    )

    @hybrid_property
    def is_expired(self) -> bool:
        """True when expire_date is set and is in the past."""
        if self.expire_date is None:
            return False
        expire_at = self.expire_date if self.expire_date.tzinfo else self.expire_date.replace(tzinfo=UTC)
        return expire_at <= dt.now(UTC)

    @is_expired.expression
    def is_expired(cls):
        return and_(cls.expire_date.isnot(None), cls.expire_date <= func.current_timestamp())

    @property
    def is_usable(self) -> bool:
        """False if the key is disabled, its admin is missing/disabled, or it has expired."""
        if self.status == APIKeyStatus.disabled:
            return False
        if self.admin is None or self.admin.status == AdminStatus.disabled:
            return False
        return not self.is_expired


class TempKey(Base):
    __tablename__ = "temp_keys"

    key: Mapped[str] = mapped_column(String(36), primary_key=True, init=True)
    action: Mapped[str] = mapped_column(String(32))
    expires_at: Mapped[dt] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[dt | None] = mapped_column(DateTime(timezone=True), default=None)
    used_by_ip: Mapped[str | None] = mapped_column(String(45), default=None)


# Two immutable Alembic revisions predate the rename from User to Subscription.
# Revision-map commands (``alembic heads/history``) load revision modules *before*
# env.py has a chance to register the frozen historical mapping.  Resolve this
# name only for those exact revision files, keeping all ordinary API imports
# free of a product User class, compatibility model, or extra ORM identity.
_FROZEN_HISTORIC_USER_REVISIONS = frozenset({
    "16e19723febc_migrate_to_groups.py",
    "db68f8d3d40b_move_data_from_proxies_table_to_users_.py",
})


def __getattr__(name: str):
    if name != "User":
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

    frozen_dir = os.path.realpath(os.path.join(os.path.dirname(__file__), "migrations", "versions"))
    frame = sys._getframe(1)
    while frame is not None:
        filename = frame.f_code.co_filename
        if os.path.basename(filename) in _FROZEN_HISTORIC_USER_REVISIONS and os.path.realpath(
            os.path.dirname(filename)
        ) == frozen_dir:
            from app.db.migrations._historic_user import HistoricalUserForAlembic

            return HistoricalUserForAlembic
        frame = frame.f_back

    raise AttributeError("Product User ORM was removed; only frozen Alembic revisions may import it")
