"""Restrict a requested owner filter to the authorized subscription scope."""


class UsageFilterForbidden(Exception):
    pass


def usage_admins(
    requested: list[str] | None, *, actor: str, all_subscriptions: bool,
) -> list[str] | None:
    if not requested:
        return None if all_subscriptions else [actor]
    distinct = list(dict.fromkeys(requested))
    if not all_subscriptions and any(username != actor for username in distinct):
        raise UsageFilterForbidden
    return distinct

def usage_node_scope(
    node_id: int | None, core_id: int | None, by_node: bool, *, can_use_stats: bool,
) -> tuple[int | None, int | None, bool]:
    return (node_id, core_id, by_node) if can_use_stats else (None, None, False)
