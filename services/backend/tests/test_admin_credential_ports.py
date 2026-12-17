"""Key/password eligibility through fake ports never receives raw credentials."""
from unittest import IsolatedAsyncioTestCase

from app.admin_access.application.sessions import resolve_api_key, validate_login
from app.admin_access.domain.sessions import EnvironmentLoginDenied


class Login:
    def __init__(self, *, account=None, accepted=False, env=False, is_debug=False):
        self.account = account
        self.accepted = accepted
        self.env = env
        self.is_debug = is_debug
        self.calls = []

    async def lookup(self):
        self.calls.append("lookup")
        return self.account

    async def password_matches(self, account):
        self.calls.append(("password", account))
        return self.accepted

    def project(self, account):
        self.calls.append(("view", account))
        return ("database", account)

    def matches_environment(self):
        self.calls.append("env-match")
        return self.env

    def environment_allowed(self):
        self.calls.append("env-debug")
        return self.is_debug

    def project_environment(self):
        self.calls.append("env-view")
        return ("environment", None)


class Key:
    def __init__(self, *, valid, stored, usable, inherited):
        self.valid = valid
        self.stored = stored
        self.is_usable = usable
        self.inherited = inherited
        self.calls = []

    def canonical_format(self):
        self.calls.append("format")
        return self.valid

    async def lookup(self):
        self.calls.append("lookup")
        return "registered" if self.stored else None

    def usable(self, key):
        self.calls.append(("usable", key))
        return self.is_usable

    async def principal(self, key):
        self.calls.append(("principal", key))
        return "principal"

    def inherits_grants(self, key):
        self.calls.append(("inherited", key))
        return self.inherited

    def project_restricted_grants(self, key, principal):
        self.calls.append(("restricted", key, principal))
        return "restricted"


class LoginAndKeyAdmission(IsolatedAsyncioTestCase):
    async def test_database_account_always_takes_precedence_over_environment(self):
        denied = Login(account=4, accepted=False, env=True, is_debug=True)
        self.assertIsNone(await validate_login(denied))
        self.assertEqual(denied.calls, ["lookup", ("password", 4)])
        allowed = Login(account=4, accepted=True, env=True, is_debug=True)
        self.assertEqual(await validate_login(allowed), ("database", 4))
        self.assertEqual(allowed.calls, ["lookup", ("password", 4), ("view", 4)])

    async def test_environment_fallback_only_for_matching_debug_credential(self):
        prod = Login(env=True)
        with self.assertRaisesRegex(EnvironmentLoginDenied, "not allowed in production"):
            await validate_login(prod)
        self.assertEqual(prod.calls, ["lookup", "env-match", "env-debug"])
        different = Login(env=False, is_debug=True)
        self.assertIsNone(await validate_login(different))
        self.assertEqual(different.calls, ["lookup", "env-match"])
        local = Login(env=True, is_debug=True)
        self.assertEqual(await validate_login(local), ("environment", None))
        self.assertEqual(local.calls, ["lookup", "env-match", "env-debug", "env-view"])

    async def test_bad_key_format_avoids_any_lookup_and_unusable_key_avoids_projection(self):
        malformed = Key(valid=False, stored=True, usable=True, inherited=False)
        self.assertIsNone(await resolve_api_key(malformed))
        self.assertEqual(malformed.calls, ["format"])
        missing = Key(valid=True, stored=False, usable=True, inherited=False)
        self.assertIsNone(await resolve_api_key(missing))
        self.assertEqual(missing.calls, ["format", "lookup"])
        unusable = Key(valid=True, stored=True, usable=False, inherited=False)
        self.assertIsNone(await resolve_api_key(unusable))
        self.assertEqual(unusable.calls, ["format", "lookup", ("usable", "registered")])

    async def test_only_non_inherited_key_gets_restricted_principal_projection(self):
        inherited = Key(valid=True, stored=True, usable=True, inherited=True)
        self.assertEqual(await resolve_api_key(inherited), "principal")
        self.assertEqual(
            inherited.calls, ["format", "lookup", ("usable", "registered"), ("principal", "registered"),
                              ("inherited", "registered")]
        )
        restricted = Key(valid=True, stored=True, usable=True, inherited=False)
        self.assertEqual(await resolve_api_key(restricted), "restricted")
        self.assertEqual(restricted.calls[-1], ("restricted", "registered", "principal"))
