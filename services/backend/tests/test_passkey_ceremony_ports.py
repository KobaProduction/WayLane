"""Ceremony sequencing with no credential or URL data at the application boundary."""
from unittest import IsolatedAsyncioTestCase

from app.admin_access.application.passkeys import authenticate_passkey, register_passkey
from app.admin_access.domain.passkeys import PasskeyAccessDenied, PasskeyAccount, PasskeyLoginDenied, authorize_target

_ACTIVE = PasskeyAccount(7, True)


class Port:
    def __init__(self, *, account=_ACTIVE, found=True, fail=None):
        self.account = account
        self.found = found
        self.fail = fail
        self.calls = []

    def step(self, value):
        self.calls.append(value)
        if value == self.fail:
            raise RuntimeError(value)

    async def named_account(self):
        self.step("named")
        return self.account

    async def select_credential(self, account_id):
        self.step(("credential", account_id))
        return self.found

    async def credential_account(self):
        self.step("discovered")
        return self.account

    async def consume_challenge(self, account_id):
        self.step(("consume", account_id))

    def verify(self):
        self.step("verify")

    async def commit_counter(self):
        self.step("counter")

    async def issue_session(self):
        self.step("issue")
        return "session"

    async def commit_credential(self):
        self.step("register")


class Ceremony(IsolatedAsyncioTestCase):
    async def test_named_and_discoverable_login_have_distinct_challenge_scope(self):
        named = Port()
        self.assertEqual(await authenticate_passkey(named, named=True), "session")
        self.assertEqual(named.calls, ["named", ("credential", 7), ("consume", 7), "verify", "counter", "issue"])

        discovered = Port()
        self.assertEqual(await authenticate_passkey(discovered, named=False), "session")
        self.assertEqual(
            discovered.calls, [("credential", None), "discovered", ("consume", None), "verify", "counter", "issue"]
        )

    async def test_disabled_named_and_unknown_discovered_are_rejected_before_proof(self):
        disabled = Port(account=PasskeyAccount(7, False))
        with self.assertRaises(PasskeyLoginDenied):
            await authenticate_passkey(disabled, named=True)
        self.assertEqual(disabled.calls, ["named"])

        absent = Port(found=False)
        with self.assertRaisesRegex(PasskeyLoginDenied, "not registered"):
            await authenticate_passkey(absent, named=False)
        self.assertEqual(absent.calls, [("credential", None)])

    async def test_failed_consume_verify_or_counter_never_issues_session(self):
        before = ["named", ("credential", 7), ("consume", 7), "verify", "counter"]
        for failed in before[2:]:
            with self.subTest(failed=failed):
                port = Port(fail=failed)
                with self.assertRaises(RuntimeError):
                    await authenticate_passkey(port, named=True)
                self.assertEqual(port.calls, before[:before.index(failed) + 1])

    async def test_registration_consumes_and_verifies_before_persistence(self):
        port = Port()
        await register_passkey(port, 7)
        self.assertEqual(port.calls, [("consume", 7), "verify", "register"])

        failed = Port(fail="verify")
        with self.assertRaises(RuntimeError):
            await register_passkey(failed, 7)
        self.assertEqual(failed.calls, [("consume", 7), "verify"])

    async def test_permission_does_not_authorize_another_admins_registration(self):
        tested = []

        def enforce():
            tested.append("delegated")

        authorize_target(7, 7, enforce_other=enforce, self_only=True)
        self.assertEqual(tested, [])
        authorize_target(8, 7, enforce_other=enforce)
        self.assertEqual(tested, ["delegated"])
        with self.assertRaises(PasskeyAccessDenied):
            authorize_target(8, 7, enforce_other=enforce, self_only=True)
        self.assertEqual(tested, ["delegated", "delegated"])
