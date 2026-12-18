"""Credential-free durable Xray reconciliation bookkeeping."""

from datetime import datetime

import sqlalchemy as sa
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import Base

subscription_reconcile_state = sa.Table(
    "subscription_reconcile_state",
    Base.metadata,
    sa.Column("id", sa.Integer, primary_key=True, autoincrement=False),
    sa.Column("requested_revision", sa.BigInteger, nullable=False, server_default="0"),
    sa.Column("active_revision", sa.BigInteger, nullable=False, server_default="0"),
    sa.Column("completed_revision", sa.BigInteger, nullable=False, server_default="0"),
    sa.Column("after_node_uuid", sa.String(36)),
    sa.Column("failures", sa.Integer, nullable=False, server_default="0"),
    sa.Column("next_attempt_at", sa.DateTime(timezone=True)),
    sa.CheckConstraint("id = 1", name="single_row"),
)

subscription_reconcile_deferred = sa.Table(
    "subscription_reconcile_deferred",
    Base.metadata,
    # No FK/lock coupling to registry operations. Retire only absent/unapproved or no-longer opted-in Nodes.
    sa.Column("node_uuid", sa.String(36), primary_key=True),
    sa.Column("attempts", sa.Integer, nullable=False),
    sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=False),
    sa.Index("ix_subscription_reconcile_deferred_due", "next_attempt_at", "node_uuid"),
)


async def mark_reconcile_intent(db: AsyncSession) -> None:
    """Stage one revision in the caller's mutation transaction, after its writes have been flushed."""
    revision = subscription_reconcile_state.c.requested_revision + 1
    dialect = db.get_bind().dialect.name
    if dialect == "postgresql":
        stmt = postgres_insert(subscription_reconcile_state).values(id=1, requested_revision=1).on_conflict_do_update(
            index_elements=[subscription_reconcile_state.c.id], set_={"requested_revision": revision},
        )
    elif dialect == "sqlite":
        stmt = sqlite_insert(subscription_reconcile_state).values(id=1, requested_revision=1).on_conflict_do_update(
            index_elements=[subscription_reconcile_state.c.id], set_={"requested_revision": revision},
        )
    else:
        stmt = mysql_insert(subscription_reconcile_state).values(id=1, requested_revision=1).on_duplicate_key_update(
            requested_revision=revision,
        )
    await db.execute(stmt)


async def commit_with_reconcile_intent(db: AsyncSession) -> None:
    await db.flush()
    await mark_reconcile_intent(db)
    await db.commit()


async def lock_scoped_retry_ledger(db: AsyncSession) -> None:
    """Initialize an empty ledger if needed, without requesting an all-Node sweep."""
    dialect = db.get_bind().dialect.name
    if dialect == "postgresql":
        create = postgres_insert(subscription_reconcile_state).values(id=1).on_conflict_do_nothing()
    elif dialect == "sqlite":
        create = sqlite_insert(subscription_reconcile_state).values(id=1).on_conflict_do_nothing()
    else:
        create = mysql_insert(subscription_reconcile_state).values(id=1)
        create = create.on_duplicate_key_update(id=subscription_reconcile_state.c.id)
    await db.execute(create)
    await db.execute(
        sa.select(subscription_reconcile_state.c.id).where(subscription_reconcile_state.c.id == 1).with_for_update()
    )


def _scoped_retry_statement(nodes: sa.Select[tuple[str]], now: datetime, dialect: str):
    deferred = subscription_reconcile_deferred
    scoped = nodes.subquery()
    due = sa.literal(now, type_=deferred.c.next_attempt_at.type)
    # A WHERE clause avoids SQLite's INSERT..SELECT / ON CONFLICT ambiguity.
    candidates = sa.select(scoped.c.node_uuid, sa.literal(0), due).where(sa.true()).order_by(scoped.c.node_uuid)
    columns = ["node_uuid", "attempts", "next_attempt_at"]
    sooner = sa.case((deferred.c.next_attempt_at > due, due), else_=deferred.c.next_attempt_at)
    if dialect == "postgresql":
        statement = postgres_insert(deferred).from_select(columns, candidates)
    elif dialect == "sqlite":
        statement = sqlite_insert(deferred).from_select(columns, candidates)
    else:
        return mysql_insert(deferred).from_select(columns, candidates).on_duplicate_key_update(next_attempt_at=sooner)
    return statement.on_conflict_do_update(index_elements=[deferred.c.node_uuid], set_={"next_attempt_at": sooner})


async def stage_scoped_retries(db: AsyncSession, nodes: sa.Select[tuple[str]], now: datetime) -> None:
    """Persist affected Node IDs in the caller's transaction; never broaden the target set."""
    await lock_scoped_retry_ledger(db)
    await db.execute(_scoped_retry_statement(nodes, now, db.get_bind().dialect.name))
