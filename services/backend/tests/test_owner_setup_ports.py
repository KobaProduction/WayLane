"""One-time owner setup keeps operation ordering independent from secrets."""
from unittest import IsolatedAsyncioTestCase

from app.admin_access.application.owner_setup import create_owner, delete_owner, reset_owner, upgrade_owner
from app.admin_access.domain.owner_setup import SetupFailure, SetupOutcome


class Port:
    def __init__(self, *, current=None, has_owner=False, fail_consume=False):
        self.current = current
        self.has_owner = has_owner
        self.fail_consume = fail_consume
        self.calls = []

    async def owner(self):
        self.calls.append("owner")
        return self.current

    async def owner_exists(self):
        self.calls.append("exists")
        return self.has_owner

    async def consume(self, action):
        self.calls.append(("consume", action))
        if self.fail_consume:
            raise RuntimeError("key rejected")

    async def create(self):
        self.calls.append("create")
        return 7

    async def reset(self, owner):
        self.calls.append(("reset", owner))
        return owner

    async def delete(self, owner):
        self.calls.append(("delete", owner))

    async def upgrade(self):
        self.calls.append("upgrade")
        return 8

    def view(self, owner):
        self.calls.append(("view", owner))
        return {"id": owner}


class SetupSequence(IsolatedAsyncioTestCase):
    async def test_conflict_precedes_key_consumption_on_create_and_upgrade(self):
        for use_case, check in ((create_owner, "owner"), (upgrade_owner, "exists")):
            with self.subTest(check=check):
                existing = Port(current=9, has_owner=True)
                with self.assertRaises(SetupFailure) as denied:
                    await use_case(existing)
                self.assertIs(denied.exception.outcome, SetupOutcome.CONFLICT)
                self.assertEqual(existing.calls, [check])

    async def test_reset_and_delete_consume_even_when_owner_not_found(self):
        for use_case, action in ((reset_owner, "reset_owner"), (delete_owner, "delete_owner")):
            with self.subTest(action=action):
                missing = Port()
                with self.assertRaises(SetupFailure) as denied:
                    await use_case(missing)
                self.assertIs(denied.exception.outcome, SetupOutcome.NOT_FOUND)
                self.assertEqual(missing.calls, [("consume", action), "owner"])

    async def test_bad_key_leaves_all_owner_writes_unattempted(self):
        for use_case in (create_owner, reset_owner, delete_owner, upgrade_owner):
            with self.subTest(use_case=use_case):
                bad_key = Port(fail_consume=True)
                with self.assertRaisesRegex(RuntimeError, "key rejected"):
                    await use_case(bad_key)
                self.assertFalse(any(c in ("create", "upgrade") for c in bad_key.calls))
                self.assertFalse(any(isinstance(c, tuple) and c[0] in ("reset", "delete") for c in bad_key.calls))

    async def test_successful_mutations_keep_existing_order(self):
        new = Port()
        self.assertEqual(await create_owner(new), {"id": 7})
        self.assertEqual(new.calls, ["owner", ("consume", "create_owner"), "create", ("view", 7)])
        upgraded = Port()
        self.assertEqual(await upgrade_owner(upgraded), {"id": 8})
        self.assertEqual(upgraded.calls, ["exists", ("consume", "upgrade_owner"), "upgrade", ("view", 8)])
        current = Port(current=7)
        self.assertEqual(await reset_owner(current), {"id": 7})
        self.assertEqual(current.calls, [("consume", "reset_owner"), "owner", ("reset", 7), ("view", 7)])
        removed = Port(current=7)
        self.assertIsNone(await delete_owner(removed))
        self.assertEqual(removed.calls, [("consume", "delete_owner"), "owner", ("delete", 7)])
