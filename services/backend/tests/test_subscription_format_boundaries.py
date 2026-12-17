"""Offline contract checks for extracted native payload and commercial policy helpers."""
import hashlib
import hmac
from enum import StrEnum
from uuid import UUID

import pytest

from app.subscription.domain.commercial_check import commercial_response, signed_commercial_body
from app.subscription.domain.payload_format import normalize_and_remove_none_values
from app.subscription.domain.webhook_policy import validate_destination


class Label(StrEnum):
    value_label = "label"


def test_payload_mapping_and_list_empty_values_stay_distinct():
    assert normalize_and_remove_none_values({
        "false": False, "empty": [], "mapping": {"none": None}, "label": Label.value_label,
        "list": [None, "", 0, False, [], {"nil": None}, [None], Label.value_label],
    }) == {"label": "label", "list": [0, False, [], [], "label"]}


def test_commercial_signature_and_decision_wire_contract():
    uuid = UUID("a37c7251-f36d-41c5-a822-d4d4a84eaf36")
    timestamp = "1"
    secret = "local-contract-fixture-only"
    body, signature = signed_commercial_body(uuid, secret, timestamp)
    assert body == b'{"subscription_uuid":"a37c7251-f36d-41c5-a822-d4d4a84eaf36"}'
    expected = hmac.new(secret.encode(), b"intens:waylane:subscription-access:v1\n1\n" + body, hashlib.sha256)
    assert signature == "sha256=" + expected.hexdigest()
    assert [commercial_response(status) for status in (204, 403, 200, 307, 503)] == [True, False, None, None, None]


def test_destination_authority_keeps_http_explicit_and_private():
    assert validate_destination("https://billing.example", private_approved=False, local_test=False)
    assert validate_destination("http://billing.internal", private_approved=True, local_test=False)
    with pytest.raises(ValueError, match="require explicit UI approval"):
        validate_destination("http://billing.internal", private_approved=False, local_test=False)
    with pytest.raises(ValueError, match="must use HTTPS"):
        validate_destination("http://billing.example", private_approved=True, local_test=False)
