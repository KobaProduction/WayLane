from types import SimpleNamespace
from unittest.mock import Mock

from app.subscription.domain.delivery_policy import (
    blocked_client,
    choose_delivery,
    choose_head_delivery,
    first_client_rule,
)


def client(format_name, *, blocked=False):
    return SimpleNamespace(
        target=SimpleNamespace(value=format_name), blocked=blocked, matches=lambda _: True,
    )


def test_head_keeps_explicit_html_for_happ_without_a_second_client_lookup():
    happ = client("links_base64")
    selected = choose_delivery([happ], [], agent="Happ/1", accept="text/html", browser_disabled=False)
    assert selected.browser is False
    find = Mock(return_value=happ)
    headers = choose_head_delivery(accept="text/html", browser_disabled=False, find_client=find)
    assert headers.browser_request and headers.html
    assert headers.rejection is None
    find.assert_not_called()


def test_head_preserves_browser_intent_with_template_disabled_and_rejects_native_block():
    unsupported = client("block")
    headers = choose_head_delivery(accept="text/html", browser_disabled=True, find_client=lambda: unsupported)
    assert headers.browser_request and not headers.html
    assert headers.client is unsupported
    assert headers.rejection is not None
    assert (headers.rejection.reason, headers.rejection.status) == ("unsupported_client", 406)


def test_auxiliary_block_uses_only_first_matching_rule_and_global_refusal():
    allowed, later = client("links"), client("block", blocked=True)
    matched = first_client_rule([allowed, later], "Fixture")
    assert matched is allowed
    assert blocked_client(matched, [], "Fixture") is None
    policy = SimpleNamespace(active=True, reason="client_blocked", ua_value="Fixture", ua_match="prefix")
    denied = blocked_client(matched, [policy], "Fixture/1")
    assert denied is not None
    assert (denied.reason, denied.status) == ("client_blocked", 403)
