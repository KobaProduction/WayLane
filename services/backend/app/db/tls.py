"""Encrypted TLS preset registry; keys never belong in core configuration rows."""

import sqlalchemy as sa

from app.db.base import Base

tls_presets = sa.Table(
    "tls_presets",
    Base.metadata,
    sa.Column("id", sa.String(36), primary_key=True),
    sa.Column("name", sa.String(120), nullable=False, unique=True),
    sa.Column("certificate_pem", sa.Text(), nullable=False),
    sa.Column("encrypted_private_key", sa.Text(), nullable=False),
    sa.Column("fingerprint_sha256", sa.String(64), nullable=False),
    sa.Column("subject", sa.String(512), nullable=False),
    sa.Column("not_after", sa.DateTime(timezone=True), nullable=False),
    sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
    sa.Column("webhook_token_hash", sa.String(64), nullable=True),
    sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
)
