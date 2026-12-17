from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta

import pytest

from app.acme_issuance.application import Issuance, issue_due
from app.acme_issuance.domain import (
    AcmeError,
    Claim,
    DueSelection,
    IssuanceInputs,
    IssuedCertificate,
    LockedOrder,
    PresetRevision,
)

_NOW = datetime(2026, 12, 17, tzinfo=UTC)
_CERT = IssuedCertificate("test-certificate", "test-key", "test-state", "new", "test-subject", _NOW + timedelta(days=75))
_INPUTS = IssuanceInputs("order", "test-name", "fixture@example.org", ["example.org"], "staging", "test-encrypted", None, None)


class Lifecycle:
    def __init__(self) -> None:
        self.events = []
        self.claimed = True
        self.locked = LockedOrder("running", "claim", "preset")
        self.preset = PresetRevision("old", 2)
        self.issue_error = None
        self.publication_error = None

    async def claim(self, claim):
        self.events.append(("claim", claim))
        return self.claimed

    async def read_attempt(self, identifier):
        self.events.append(("read", identifier))
        return _INPUTS

    async def obtain(self, inputs):
        self.events.append(("issue", inputs.order_id))
        if self.issue_error:
            raise self.issue_error
        return _CERT

    @asynccontextmanager
    async def publication(self):
        self.events.append("start-publication")
        yield self

    async def lock_order(self, identifier):
        self.events.append(("lock", identifier))
        return self.locked

    async def preset_revision(self, identifier):
        self.events.append(("preset", identifier))
        return self.preset

    async def rotate_preset(self, identifier, revision, now, cert):
        self.events.append(("rotate", identifier, revision, now, cert))

    async def create_preset(self, identifier, name, cert):
        self.events.append(("create", identifier, name, cert))

    async def stage_ready(self, identifier, preset, state, renew_at):
        self.events.append(("ready", identifier, preset, state, renew_at))

    async def commit(self):
        self.events.append("commit")

    async def stage_refresh(self, identifier, now):
        self.events.append(("stage-refresh", identifier, now))
        if self.publication_error:
            raise self.publication_error

    async def fail_if_claimed(self, claim, message, retry_time):
        self.events.append(("fail-only-if-claimed", claim, message, retry_time))

    async def due_orders(self, selection):
        self.events.append(("due", selection))
        return ["one", "two"]


def _service(port):
    identifiers = iter(("claim", "new-preset"))
    return Issuance(port, port, lambda: _NOW, lambda: next(identifiers))


@pytest.mark.asyncio
@pytest.mark.parametrize("case", ["not-claimed", "superseded", "new", "same", "rotate", "callback-failed"])
async def test_real_issuance_use_case_keeps_lease_and_publication_order(case):
    port = Lifecycle()
    claim = Claim("order", "claim", _NOW, _NOW + timedelta(seconds=450))
    final_preset = "preset"
    writes = []
    if case == "not-claimed":
        port.claimed = False
    elif case == "superseded":
        port.locked = LockedOrder("running", "new-worker", "preset")
    elif case == "new":
        port.locked = LockedOrder("running", "claim", None)
        final_preset = "new-preset"
        writes.append(("create", final_preset, "test-name", _CERT))
    elif case == "same":
        port.preset = PresetRevision("new", 2)
        writes.append(("preset", "preset"))
    else:
        writes.extend((("preset", "preset"), ("rotate", "preset", 3, _NOW, _CERT),
                       ("stage-refresh", "preset", _NOW)))
        if case == "callback-failed":
            port.publication_error = RuntimeError("private diagnostic")

    await _service(port).issue("order")
    prefix = [("claim", claim)]
    assert port.events[:1] == prefix
    if case == "not-claimed":
        assert port.events == prefix
        return
    prefix.extend([("read", "order"), ("issue", "order"), "start-publication", ("lock", "order")])
    if case == "superseded":
        assert port.events == prefix
        return
    if case == "callback-failed":
        suffix = [("fail-only-if-claimed", claim, "ACME issue or deployment failed; check server diagnostics",
                   _NOW + timedelta(hours=1))]
    else:
        suffix = [("ready", "order", final_preset, "test-state", _NOW + timedelta(days=68)), "commit"]
    assert port.events == [*prefix, *writes, *suffix]


@pytest.mark.asyncio
@pytest.mark.parametrize("error,expected", [
    (AcmeError("x" * 280), "x" * 256),
    (RuntimeError("test-private-token"), "ACME issue or deployment failed; check server diagnostics"),
])
async def test_failed_attempt_uses_fenced_retry_and_does_not_publish(error, expected):
    port = Lifecycle()
    port.issue_error = error
    await _service(port).issue("order")
    assert [item[0] for item in port.events] == ["claim", "read", "issue", "fail-only-if-claimed"]
    claim = port.events[0][1]
    assert port.events[-1] == ("fail-only-if-claimed", claim, expected, _NOW + timedelta(hours=1))


@pytest.mark.asyncio
async def test_one_shot_uses_same_bounded_due_query_and_serializes_issuance():
    port = Lifecycle()
    service = _service(port)

    async def fake_issue(identifier):
        port.events.append(("processing", identifier))

    assert await issue_due(service.due, fake_issue) == 2
    assert port.events == [
        ("due", DueSelection(_NOW, _NOW - timedelta(minutes=1), 100)),
        ("processing", "one"),
        ("processing", "two"),
    ]
