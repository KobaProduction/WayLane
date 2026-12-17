"""Real account policy and operation ordering, without web or database dependencies."""
from unittest import IsolatedAsyncioTestCase

from app.admin_access.application.accounts import create_account, edit_account, remove_account
from app.admin_access.domain.accounts import (
    AccountActor,
    AccountDenied,
    AccountEdit,
    AccountIdentity,
    CoreOwnedSubscriptions,
    DuplicateAccount,
    require_visible,
)


class RecordingStore:
    def __init__(self, *, has_core=False, fail=None):
        self.events = []
        self.has_core = has_core
        self.fail = fail

    def event(self, name):
        self.events.append(name)
        if name == self.fail:
            if name == "insert":
                raise DuplicateAccount("Admin already exists")
            raise RuntimeError(name)

    async def insert(self):
        self.event("insert")

    def notify_created(self):
        self.event("created")

    async def sync_blocked(self):
        self.event("read-sync")
        return True

    async def update(self):
        self.event("commit-update")

    async def reconcile(self, blocked):
        self.event(("sync", blocked))

    def notify_modified(self):
        self.event("modified")

    async def has_provider_subscriptions(self):
        self.event("lock-and-check")
        return self.has_core

    async def delete(self):
        self.event("commit-delete")

    def notify_removed(self):
        self.event("removed")


class AccountLifecycle(IsolatedAsyncioTestCase):
    async def test_owner_registration_rejected_before_credentials_or_storage_are_used(self):
        store = RecordingStore()
        with self.assertRaisesRegex(AccountDenied, "setup flow"):
            await create_account(1, store)
        self.assertEqual(store.events, [])
        await create_account(2, store)
        self.assertEqual(store.events, ["insert", "created"])

    async def test_duplicate_registration_never_emits_created(self):
        store = RecordingStore(fail="insert")
        with self.assertRaises(DuplicateAccount):
            await create_account(2, store)
        self.assertEqual(store.events, ["insert"])

    async def test_owner_and_self_guards_run_before_store_access(self):
        owner = AccountIdentity(20, 1)
        with self.assertRaisesRegex(AccountDenied, "not accessible"):
            require_visible(AccountActor(31, False), owner)
        cases = [
            (AccountActor(99, True), owner, AccountEdit(None, None), "Owner cannot be modified"),
            (AccountActor(31, True), AccountIdentity(32, 2), AccountEdit(1, None), "cannot be assigned"),
            (AccountActor(20, True), owner, AccountEdit(2, None), "cannot be changed"),
            (AccountActor(32, False), AccountIdentity(32, 2), AccountEdit(3, None), "own role"),
            (AccountActor(32, False), AccountIdentity(32, 2), AccountEdit(None, "disabled"), "own account"),
        ]
        for principal, target, change, error in cases:
            with self.subTest(error=error):
                store = RecordingStore()
                with self.assertRaisesRegex(AccountDenied, error):
                    await edit_account(principal, target, change, store)
                self.assertEqual(store.events, [])

    async def test_edit_notifications_follow_commit_and_reconciliation(self):
        actor, target, change = AccountActor(20, True), AccountIdentity(20, 1), AccountEdit(1, None)
        store = RecordingStore()
        await edit_account(actor, target, change, store)
        self.assertEqual(store.events, ["read-sync", "commit-update", ("sync", True), "modified"])
        for failed, expected in [
            ("commit-update", ["read-sync", "commit-update"]),
            (("sync", True), ["read-sync", "commit-update", ("sync", True)]),
        ]:
            with self.subTest(failed=failed):
                store = RecordingStore(fail=failed)
                with self.assertRaises(RuntimeError):
                    await edit_account(actor, target, change, store)
                self.assertEqual(store.events, expected)

    async def test_remove_preserves_owner_and_provider_fences(self):
        store = RecordingStore(has_core=True)
        with self.assertRaisesRegex(AccountDenied, "cannot be deleted"):
            await remove_account(AccountIdentity(20, 1), store)
        self.assertEqual(store.events, [])
        with self.assertRaises(CoreOwnedSubscriptions):
            await remove_account(AccountIdentity(21, 2), store)
        self.assertEqual(store.events, ["lock-and-check"])
        store = RecordingStore()
        await remove_account(AccountIdentity(21, 2), store)
        self.assertEqual(store.events, ["lock-and-check", "commit-delete", "removed"])
