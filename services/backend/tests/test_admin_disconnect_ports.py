"""Verify individual admin dispatch and limit order without Node integrations."""
from unittest import IsolatedAsyncioTestCase
from uuid import UUID

from app.admin_access.application.disconnect import limit_exceeded, reconcile_admin
from app.admin_access.domain.disconnect import DisconnectRules


class Batch:
    def __init__(self, rows, calls):
        self.rows = rows
        self.calls = calls

    @property
    def size(self):
        return len(self.rows)

    async def dispatch(self, *, blocked, wait):
        self.calls.append(("dispatch", tuple(self.rows), blocked, wait))


class Members:
    def __init__(self, blocked, rows):
        self._blocked = blocked
        self.rows = rows
        self.calls = []

    async def blocked(self):
        return self._blocked

    async def members(self, *, blocked):
        self.calls.append(("member_query", blocked))
        return Batch(self.rows, self.calls)


class Sweep:
    def __init__(self, *, fail=False):
        self.calls = []
        self.fail = fail

    async def exceeded(self):
        self.calls.append("query")
        return [11, 12]

    async def limit(self, admin_id):
        self.calls.append(("persist", admin_id))
        if self.fail:
            raise RuntimeError("no commit")

    def log_limited(self, admin_id):
        self.calls.append(("limited", admin_id))

    async def disconnect(self, admin_id):
        self.calls.append(("apply", admin_id))
        return 2 if admin_id == 12 else 0

    def log_disconnected(self, admin_id, count):
        self.calls.append(("disconnected", admin_id, count))


class DisconnectPolicy(IsolatedAsyncioTestCase):
    async def test_unrelated_states_do_not_disconnect(self):
        flags = DisconnectRules(limited=True, disabled=False)
        self.assertTrue(flags.blocks("limited"))
        self.assertFalse(flags.blocks("disabled"))
        self.assertFalse(flags.blocks("active"))

    async def test_no_transition_does_not_read_members(self):
        port = Members(True, [])
        self.assertEqual(await reconcile_admin(port, was_blocked=True), 0)
        self.assertEqual(port.calls, [])

    async def test_single_admin_transition_keeps_non_waiting_dispatch(self):
        rows = [UUID(int=1), UUID(int=2)]
        for blocked in (True, False):
            with self.subTest(blocked=blocked):
                port = Members(blocked, rows)
                self.assertEqual(await reconcile_admin(port, was_blocked=not blocked), 2)
                self.assertEqual(port.calls, [("member_query", blocked), ("dispatch", tuple(rows), blocked, False)])

    async def test_sweep_persists_each_restriction_before_dispatch(self):
        good = Sweep()
        self.assertEqual(await limit_exceeded(good), 2)
        self.assertEqual(good.calls, [
            "query", ("persist", 11), ("limited", 11), ("apply", 11),
            ("persist", 12), ("limited", 12), ("apply", 12), ("disconnected", 12, 2),
        ])
        failed = Sweep(fail=True)
        with self.assertRaises(RuntimeError):
            await limit_exceeded(failed)
        self.assertEqual(failed.calls, ["query", ("persist", 11)])
