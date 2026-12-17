"""The automatic name source is bounded to the issuance placeholder."""

import pytest

from app.node_enrollment.domain import ClassicHostnameAdoption, classic_hostname_adoption, classic_placeholder

NODE = "00000000-0000-0000-0000-000000000001"
DEFAULT = "node-00000000-0000-0000-0000-000000000001"


def test_issued_name_keeps_uuid_placeholder():
    assert classic_placeholder(NODE) == DEFAULT


def test_unknown_hostname_does_not_replace_placeholder():
    assert classic_hostname_adoption(NODE, "unknown-host") is None


@pytest.mark.parametrize("hostname", ["panel-test-node", "Unknown-host"])
def test_adoption_uses_only_exact_issued_name_and_preserves_wire_hostname(hostname):
    assert classic_hostname_adoption(NODE, hostname) == ClassicHostnameAdoption(DEFAULT, hostname)
