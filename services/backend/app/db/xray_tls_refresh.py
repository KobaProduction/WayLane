"""Internal Xray TLS delivery ledger. It contains only identifiers and retry metadata."""

import sqlalchemy as sa

from app.db.base import Base

xray_tls_refresh_pending = sa.Table(
    "xray_tls_refresh_pending",
    Base.metadata,
    sa.Column("node_uuid", sa.String(36), primary_key=True),
    sa.Column("preset_id", sa.String(36), primary_key=True),
    sa.Column("attempts", sa.Integer, nullable=False),
    sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=False),
    sa.Index("ix_xray_tls_refresh_pending_due", "next_attempt_at", "node_uuid"),
)
