"""Retire managed client formats, subscription presets and scheduled plans."""

import sqlalchemy as sa
from alembic import op

revision = "af2d81b54ce9"
down_revision = "ce4da1f29087"
branch_labels = None
depends_on = None

_PERMISSIONS = ("templates", "client_templates", "subscriptions.activate_next_plan")
_NOTIFICATIONS = (
    "subscription_template", "subscription.data_reset_by_next", "user_template", "user.data_reset_by_next",
)


def _without_keys(document, paths):
    if not isinstance(document, dict):
        return document
    cleaned = document.copy()
    for path in paths:
        key, _, nested = path.partition(".")
        if nested and key in cleaned:
            cleaned[key] = _without_keys(cleaned[key], (nested,))
        elif not nested:
            cleaned.pop(key, None)
    return cleaned


def _clean(table_name, **fields):
    connection = op.get_bind()
    table = sa.Table(table_name, sa.MetaData(), autoload_with=connection, resolve_fks=False)
    columns = [table.c[name] for name in fields]
    for row in connection.execute(sa.select(table.c.id, *columns)).mappings():
        values = {name: _without_keys(row[name], keys) for name, keys in fields.items()}
        if any(values[key] != row[key] for key in fields):
            connection.execute(table.update().where(table.c.id == row["id"]).values(**values))


def upgrade():
    _clean(
        "admin_roles", permissions=_PERMISSIONS, features=("can_use_next_plan",),
        access=("allowed_template_ids", "require_template"),
    )
    _clean("admins", permission_overrides=_PERMISSIONS, notification_enable=_NOTIFICATIONS)
    _clean("api_keys", permissions=_PERMISSIONS)
    _clean("settings", notification_enable=_NOTIFICATIONS)
    op.drop_column("hosts", "subscription_templates")
    for name in ("next_plans", "template_group_association", "subscription_templates", "client_templates"):
        op.drop_table(name)


def downgrade():
    raise RuntimeError("Restore the pre-migration backup to recover removed catalogs and plans")
