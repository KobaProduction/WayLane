"""Session selection and credential precedence do not import transports or secrets."""
from datetime import UTC, datetime, timedelta
from unittest import IsolatedAsyncioTestCase

from app.admin_access.application.sessions import resolve_credentials, resolve_session
from app.admin_access.domain.sessions import (
    CredentialsMissing,
    DisabledAccount,
    SessionClaims,
    require_active,
    reset_allows_session,
    session_matches_name,
)


class SessionStore:
    def __init__(self, *, row=None, accepts=True):
        self.row = row
        self.accepts = accepts
        self.calls = []

    async def by_id(self, admin_id):
        self.calls.append(("id", admin_id))
        return self.row

    async def by_username(self, username):
        self.calls.append(("name", username))
        return self.row

    def valid_binding(self, account):
        self.calls.append(("validate", account))
        return self.accepts

    def view(self, account):
        self.calls.append(("project", account))
        return {"id": account}

    def environment_identity(self, username):
        self.calls.append(("env", username))
        return {"username": username}


class SessionPolicy(IsolatedAsyncioTestCase):
    async def test_id_claim_does_not_fall_back_to_name_or_env(self):
        store = SessionStore()
        self.assertIsNone(await resolve_session(store, SessionClaims(3, "viewer", None, True)))
        self.assertEqual(store.calls, [("id", 3)])

    async def test_token_without_id_may_find_env_only_after_missing_database_record(self):
        claims = SessionClaims(None, "viewer", None, True)
        store = SessionStore(row=3, accepts=False)
        self.assertIsNone(await resolve_session(store, claims))
        self.assertEqual(store.calls, [("name", "viewer"), ("validate", 3)])
        store = SessionStore()
        self.assertEqual(await resolve_session(store, claims), {"username": "viewer"})
        self.assertEqual(store.calls, [("name", "viewer"), ("env", "viewer")])

    async def test_verified_record_is_projected_after_both_identity_checks(self):
        store = SessionStore(row=3)
        self.assertEqual(await resolve_session(store, SessionClaims(3, "viewer", None, True)), {"id": 3})
        self.assertEqual(store.calls, [("id", 3), ("validate", 3), ("project", 3)])

    async def test_password_reset_boundary_and_binding_presence(self):
        now = datetime(2026, 12, 17, tzinfo=UTC)
        ready = SessionClaims(3, "viewer", now, True)
        self.assertTrue(session_matches_name(ready, username="viewer"))
        self.assertFalse(session_matches_name(ready, username="other"))
        self.assertFalse(session_matches_name(SessionClaims(3, "viewer", now, False), username="viewer"))
        self.assertTrue(reset_allows_session(ready, reset_at=now))
        self.assertFalse(reset_allows_session(ready, reset_at=now + timedelta(seconds=1)))
        self.assertFalse(reset_allows_session(SessionClaims(3, "viewer", None, True), reset_at=now))

    async def test_session_keeps_precedence_and_session_only_disables_key_lookup(self):
        calls = []

        async def hit():
            calls.append("session")
            return "db"

        async def miss():
            calls.append("session")

        async def key():
            calls.append("key")
            return "api"

        self.assertEqual(await resolve_credentials(hit, key, has_session=True, allow_api_key=True), "db")
        self.assertEqual(calls, ["session"])
        calls.clear()
        self.assertIsNone(await resolve_credentials(miss, key, has_session=True, allow_api_key=False))
        self.assertEqual(calls, ["session"])
        calls.clear()
        self.assertEqual(await resolve_credentials(miss, key, has_session=True, allow_api_key=True), "api")
        self.assertEqual(calls, ["session", "key"])
        calls.clear()
        self.assertEqual(await resolve_credentials(miss, key, has_session=False, allow_api_key=True), "api")
        self.assertEqual(calls, ["key"])

    async def test_disabled_and_missing_are_distinct_but_limited_identity_is_still_valid(self):
        with self.assertRaises(CredentialsMissing):
            require_active(None)
        with self.assertRaises(DisabledAccount):
            require_active("disabled")
        require_active("limited")
