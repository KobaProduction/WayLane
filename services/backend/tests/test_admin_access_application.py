"""Use-case and port contracts; all examples use synthetic data only."""
import unittest
from datetime import UTC, datetime, timedelta

from app.admin_access.application.keys import Keys
from app.admin_access.application.roles import Roles
from app.admin_access.domain.keys import Actor, Key, KeyFailure, Kind, NewKey
from app.admin_access.domain.roles import Failure, Policy, Role, RoleFailure, RoleRefreshImpact


class MemoryRoles:
    def __init__(self, role, count=0):
        self.role, self.count = role, count
        self.events = []

    async def lookup(self, _):
        return self.role

    async def lock_for_update(self, _):
        return self.role

    async def commit_update(self, impact):
        self.events.append(impact)

    async def assigned(self, _):
        self.events.append("count")
        return self.count

    async def delete(self, _):
        self.events.append("delete")

    async def update(self, _, fields):
        self.events.append("update")
        return Role(4, "custom", False, False, Policy(**fields))


class RoleCases(unittest.IsolatedAsyncioTestCase):
    async def test_real_policy_changes_only(self):
        store = MemoryRoles(Role(4, "custom", False, False, Policy(True, False)))
        roles = Roles(store)
        _, statuses = await roles.modify(4, {"limited": True, "disabled": False})
        self.assertEqual(statuses, ())
        _, statuses = await roles.modify(4, {"limited": False, "disabled": True})
        self.assertEqual(statuses, ("limited", "disabled"))
        self.assertEqual(store.events, ["update", None, "update", RoleRefreshImpact(4, statuses)])

    async def test_builtin_delete_fails_before_count_or_write(self):
        store = MemoryRoles(Role(1, "owner", True, True, Policy(True, True)))
        with self.assertRaises(RoleFailure) as result:
            await Roles(store).delete(1)
        self.assertIs(result.exception.kind, Failure.PROTECTED)
        self.assertEqual(store.events, [])

    async def test_assignment_blocks_delete(self):
        store = MemoryRoles(Role(4, "custom", False, False, Policy(False, False)), count=1)
        with self.assertRaises(RoleFailure) as result:
            await Roles(store).delete(4)
        self.assertIs(result.exception.kind, Failure.CONFLICT)
        self.assertEqual(store.events, ["count"])


class MemoryKeys:
    def __init__(self, keys=(), grants=None):
        self.keys = {key.id: key for key in keys}
        self.grants = grants or {}
        self.writes = []

    async def get(self, key_id):
        return self.keys.get(key_id)

    async def get_many(self, ids):
        return [self.keys[i] for i in ids if i in self.keys]

    async def query(self, admin_id, fields):
        return [], 0

    async def target(self, admin_id):
        return Actor(admin_id, False, None, self.grants)

    def stored_grants(self, _):
        return self.grants

    async def issue(self, target, _):
        self.writes.append(("issue", target))
        return 8

    async def remove(self, ids):
        self.writes.append(("remove", ids))

    async def change(self, key_id, fields):
        self.writes.append(("change", key_id, fields))

    async def rotate(self, key_id):
        self.writes.append(("rotate", key_id))


class KeyCases(unittest.IsolatedAsyncioTestCase):
    async def test_bulk_preflights_every_key_before_mutation(self):
        actor = Actor(1, False, None, {})
        store = MemoryKeys([Key(1, 1, "one", True), Key(2, 2, "two", True)])
        keys = Keys(store, lambda: datetime.now(UTC))
        for ids, kind in (([1, 2], Kind.DENIED), ([1, 2, 404], Kind.MISSING)):
            with self.assertRaises(KeyFailure) as result:
                await keys.delete_many(actor, ids)
            self.assertIs(result.exception.kind, kind)
        self.assertEqual(store.writes, [])

    async def test_inheriting_change_clears_grants_and_null_custom_change_is_ignored(self):
        store = MemoryKeys([Key(7, 1, "demo", False)])
        keys = Keys(store, lambda: datetime.now(UTC))
        owner = Actor(1, True, None, {})
        await keys.modify(owner, 7, {"permissions": None, "admin_id": None})
        await keys.modify(owner, 7, {"inherit_permissions": True})
        self.assertEqual(store.writes, [
            ("change", 7, {}), ("change", 7, {"permissions": {}, "inherit_permissions": True}),
        ])

    async def test_custom_key_cannot_rotate_other_inheriting_key(self):
        store = MemoryKeys([Key(5, 1, "other", True), Key(9, 1, "self", False)])
        keys = Keys(store, lambda: datetime.now(UTC))
        actor = Actor(1, False, 9, {})
        with self.assertRaises(KeyFailure) as result:
            await keys.rotate(actor, 5)
        self.assertIs(result.exception.kind, Kind.DENIED)
        self.assertEqual(store.writes, [])
        await keys.rotate(actor, 9)
        self.assertEqual(store.writes, [("rotate", 9)])

    async def test_issuing_returns_id_not_credential_and_checks_expiry_before_write(self):
        actor = Actor(2, True, None, {})
        store = MemoryKeys()
        now = datetime.now(UTC)
        keys = Keys(store, lambda: now)
        with self.assertRaises(KeyFailure) as result:
            await keys.create(actor, NewKey("expired", None, None, True, {}, now))
        self.assertIs(result.exception.kind, Kind.INVALID)
        self.assertEqual(store.writes, [])
        created = await keys.create(actor, NewKey("usable", None, None, True, {}, now + timedelta(hours=1)))
        self.assertEqual(created, 8)
        self.assertEqual(store.writes, [("issue", 2)])
