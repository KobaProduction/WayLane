"""Test administrative selection and traffic scope with an in-memory port."""
from datetime import UTC, datetime
from unittest import IsolatedAsyncioTestCase

from app.admin_access.application.account_queries import (
    delete_selected,
    read_usage,
    remove_admin_subscriptions,
    reset_selected,
    reset_usage,
    run_subscription_action,
    set_enabled,
    toggle_admin_subscriptions,
)
from app.admin_access.domain.account_queries import AccountsMissing, AccountSummary, UsageRange
from app.admin_access.domain.accounts import AccountActor, AccountDenied, AccountIdentity, CoreOwnedSubscriptions


def account(account_id, name, status="active", role=2):
    return AccountSummary(AccountIdentity(account_id, role), name, status)


class Store:
    def __init__(self, rows=(), *, provider=False, fail_commit=False, can_read_others=False):
        self.rows = list(rows)
        self.provider = provider
        self.fail_commit = fail_commit
        self.can_read_others = can_read_others
        self.log = []

    async def select(self, ids):
        self.log.append(("load", ids))
        return [row for row in self.rows if row.id in ids]

    async def has_provider_subscriptions(self, ids):
        self.log.append(("lock", ids))
        return self.provider

    async def delete(self, ids):
        self.log.append(("commit delete", ids))

    async def are_sync_blocked(self, account_id):
        self.log.append(("read", account_id))
        return True

    async def update_status(self, ids, *, is_disabled):
        self.log.append(("commit", ids, is_disabled))
        if self.fail_commit:
            raise RuntimeError("no commit")

    async def reset_usage(self, account_id):
        self.log.append(("commit reset", account_id))

    async def reconcile(self, account_id, was_blocked):
        self.log.append(("sync", account_id, was_blocked))

    def notify_removed(self, username):
        self.log.append(("removed", username))

    def notify_status(self, account_id, *, is_disabled):
        self.log.append(("changed", account_id, is_disabled))

    def notify_reset(self, account_id):
        self.log.append(("reset", account_id))

    def may_read_others(self):
        return self.can_read_others

    async def usage(self, account_id, query):
        self.log.append(("usage", account_id, query))
        return query


class AccountQueries(IsolatedAsyncioTestCase):
    async def test_complete_selection_and_owner_visibility_precede_writes(self):
        owner, other = account(18, "owner", role=1), account(19, "other")
        store = Store([other, owner])
        with self.assertRaises(AccountsMissing):
            await delete_selected(store, [19, 20], AccountActor(21, False))
        with self.assertRaisesRegex(AccountDenied, "not accessible"):
            await delete_selected(store, [19, 18], AccountActor(21, False))
        with self.assertRaisesRegex(AccountDenied, "cannot be deleted"):
            await delete_selected(store, [19, 18], AccountActor(18, True))
        self.assertEqual(store.log, [("load", [19, 20]), ("load", [19, 18]), ("load", [19, 18])])

    async def test_bulk_delete_locks_full_selection_then_notifies_after_commit(self):
        actor = AccountActor(21, True)
        store = Store([account(19, "second"), account(18, "first")], provider=True)
        with self.assertRaises(CoreOwnedSubscriptions):
            await delete_selected(store, [18, 19], actor)
        self.assertEqual(store.log, [("load", [18, 19]), ("lock", [19, 18])])
        store.provider = False
        store.log.clear()
        self.assertEqual(await delete_selected(store, [18, 19], actor), ["second", "first"])
        self.assertEqual(store.log, [
            ("load", [18, 19]), ("lock", [19, 18]), ("commit delete", [19, 18]),
            ("removed", "second"), ("removed", "first"),
        ])

    async def test_self_disable_veto_and_commit_failure_emit_nothing(self):
        actor = AccountActor(19, False)
        store = Store([account(20, "other"), account(19, "self")], fail_commit=True)
        with self.assertRaisesRegex(AccountDenied, "own account"):
            await set_enabled(store, [19, 20], actor, "self", is_disabled=True)
        self.assertEqual(store.log, [("load", [19, 20])])
        with self.assertRaisesRegex(RuntimeError, "no commit"):
            await set_enabled(store, [20], actor, "self", is_disabled=True)
        self.assertEqual(store.log[-3:], [("load", [20]), ("read", 20), ("commit", [20], True)])

    async def test_status_idempotency_and_per_account_reset_order(self):
        actor = AccountActor(19, False)
        store = Store([account(20, "next"), account(21, "same", status="disabled")])
        self.assertEqual(await set_enabled(store, [20, 21], actor, "self", is_disabled=True), ["next"])
        self.assertEqual(store.log, [
            ("load", [20, 21]), ("read", 20), ("commit", [20], True), ("sync", 20, True), ("changed", 20, True),
        ])
        store.log.clear()
        self.assertEqual(await reset_selected(store, [20, 21], actor), ["next", "same"])
        self.assertEqual(store.log, [
            ("load", [20, 21]), ("read", 20), ("commit reset", 20), ("sync", 20, True), ("reset", 20),
            ("read", 21), ("commit reset", 21), ("sync", 21, True), ("reset", 21),
        ])

    async def test_own_traffic_drops_node_filter_others_require_permission(self):
        hours = UsageRange(datetime(2026, 1, 1, tzinfo=UTC), datetime(2026, 1, 2, tzinfo=UTC), "hour", 99, True)
        store = Store()
        with self.assertRaisesRegex(AccountDenied, "not allowed"):
            await read_usage(store, 20, is_self=False, query=hours)
        self.assertEqual(store.log, [])
        own = await read_usage(store, 19, is_self=True, query=hours)
        self.assertEqual(own, UsageRange(hours.start, hours.end, "hour", None, False))
        store.can_read_others = True
        self.assertEqual(await read_usage(store, 20, is_self=False, query=hours), hours)


class SingleUsage:
    def __init__(self, before, after):
        self.status = before
        self.after = after
        self.log = []

    def usage_status(self):
        return self.status

    async def reset(self):
        self.log.append("commit")
        self.status = self.after

    async def reconcile_unlimited(self):
        self.log.append("sync")

    def notify(self):
        self.log.append("notify")
        return self.status


class Managed:
    def __init__(self, *, provider=False, count=2):
        self.provider = provider
        self.count = count
        self.log = []

    async def has_provider_subscriptions(self):
        self.log.append("guard")
        return self.provider

    async def set_status(self, *, activate):
        self.log.append(("commit", activate))

    async def sync_status(self):
        self.log.append("sync")

    def log_status(self, *, activate):
        self.log.append(("log", activate))

    async def select_removal(self):
        self.log.append("serialize")
        return self.count

    async def remove(self):
        self.log.append("commit")

    async def sync_removed(self):
        self.log.append("sync")

    def notify_removed(self):
        self.log.append("notify")


class RemainingAccountCommands(IsolatedAsyncioTestCase):
    async def test_single_usage_reset_reconciles_only_when_ceiling_is_lifted(self):
        limited = SingleUsage("limited", "active")
        self.assertEqual(await reset_usage(limited), "active")
        self.assertEqual(limited.log, ["commit", "sync", "notify"])

        disabled = SingleUsage("disabled", "disabled")
        self.assertEqual(await reset_usage(disabled), "disabled")
        self.assertEqual(disabled.log, ["commit", "notify"])

    async def test_provider_gates_every_admin_fanout_before_first_write(self):
        bulk = Store([account(19, "other"), account(20, "later")], provider=True)

        async def action(account_id):
            bulk.log.append(("apply", account_id))

        with self.assertRaises(CoreOwnedSubscriptions):
            await run_subscription_action(bulk, [19, 20], AccountActor(21, True), action)
        self.assertEqual(bulk.log, [("load", [19, 20]), ("lock", [19, 20])])

        port = Managed(provider=True)
        with self.assertRaises(CoreOwnedSubscriptions):
            await toggle_admin_subscriptions(port, activate=False)
        with self.assertRaises(CoreOwnedSubscriptions):
            await remove_admin_subscriptions(port)
        self.assertEqual(port.log, ["guard", "guard"])

    async def test_admin_subscription_actions_commit_before_runtime_and_events(self):
        port = Managed()
        await toggle_admin_subscriptions(port, activate=True)
        self.assertEqual(port.log, ["guard", ("commit", True), "sync", ("log", True)])
        port.log.clear()
        self.assertEqual(await remove_admin_subscriptions(port), 2)
        self.assertEqual(port.log, ["guard", "serialize", "commit", "sync", "notify"])
        port.log.clear()
        port.count = 0
        self.assertEqual(await remove_admin_subscriptions(port), 0)
        self.assertEqual(port.log, ["guard", "serialize"])
