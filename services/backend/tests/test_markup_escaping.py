"""Values that admins control must stay inert in subscription pages and notifications."""

import re
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest

from app.db.models import DataLimitResetStrategy, SubscriptionStatus
from app.models.admin import AdminModify
from app.models.settings import BrowserDisplay
from app.subscription.domain.public_origin import normalize_public_origin
from app.subscription_display.domain import has_markup_unsafe_chars
from app.templates import render_template


def _render_subscription_page(**context) -> str:
    user = SimpleNamespace(
        uuid=uuid4(),
        status=SubscriptionStatus.active,
        data_limit=0,
        used_traffic=0,
        data_limit_reset_strategy=DataLimitResetStrategy.no_reset,
        on_hold_expire_duration=None,
        expire=None,
        on_hold_timeout=None,
    )
    browser_context = {
        "user": user,
        "browser_display": BrowserDisplay(),
        "browser_title": "Subscription",
        "browser_support_url": None,
        "links": [],
        "announce": "",
        "announce_url": "",
        "apps": [],
    }
    return render_template("subscription/index.html", browser_context | context)


def test_subscription_page_escapes_links():
    html = _render_subscription_page(links=["vless://id@host:443#a', alert(1), '\"><img src=x onerror=1>"])

    assert "<img src=x" not in html
    assert "copyLink('" not in html
    assert 'data-link="vless://id@host:443#a&#39;, alert(1), &#39;&#34;&gt;&lt;img src=x onerror=1&gt;"' in html
    assert 'onclick="copyLink(this.dataset.link, this)"' in html


def test_subscription_page_escapes_announce_but_keeps_line_breaks():
    html = _render_subscription_page(announce="first line\n<script>alert(1)</script>")

    assert "first line<br>&lt;script&gt;alert(1)&lt;/script&gt;" in html


def test_subscription_page_escapes_app_import_url():
    app = SimpleNamespace(
        icon_url="",
        name="App",
        recommended=False,
        platform=None,
        description={"en": ""},
        download_links=[],
        import_url="app://import/');alert(1);//",
    )
    html = _render_subscription_page(apps=[app])

    assert "importConfig('" not in html
    assert 'data-url="app://import/&#39;);alert(1);//" onclick="importConfig(this.dataset.url)"' in html


@pytest.mark.parametrize("value", ["a'b", 'a"b', "a<b", "a>b", "a`b", "a\\b", "a b", "a\tb", "a\nb", "a\x00b"])
def test_has_markup_unsafe_chars_rejects(value):
    assert has_markup_unsafe_chars(value)


@pytest.mark.parametrize("value", ["example.com", "*.example.com", "{SERVER_IP}", "[2001:db8::1]", "пример.рф", ""])
def test_has_markup_unsafe_chars_allows(value):
    assert not has_markup_unsafe_chars(value)


@pytest.mark.parametrize(
    "origin",
    [
        "javascript:alert(1)//",
        "JavaScript:alert(1)",
        "data:text/html,x",
        "https://sub.example.com/'x",
        "https://a b.com",
    ],
)
def test_public_feed_rejects_unsafe_configured_origins(origin):
    with pytest.raises(ValueError, match="Invalid public subscription origin"):
        normalize_public_origin(origin, _SUBJECT_ID)


_SUBJECT_ID = UUID("f021d55d-7984-446c-9b68-865318490b9e")


@pytest.mark.parametrize(
    ("origin", "normalized"),
    [
        ("https://sub.example.com", "https://sub.example.com"),
        ("https://*.example.com:8443/", "https://f021d55d7984446c.example.com:8443"),
        ("https://sub.example.com/", "https://sub.example.com"),
        ("http://localhost:9000", "http://localhost:9000"),
        ("http://[::1]:9000", "http://[::1]:9000"),
    ],
)
def test_public_feed_allows_canonical_origins(origin, normalized):
    assert normalize_public_origin(origin, _SUBJECT_ID) == normalized


def test_admin_cannot_override_provider_public_origin():
    assert "sub_domain" not in AdminModify.model_fields


_TELEGRAM_TAGS = re.compile(r"</?(b|i|u|s|code|pre|a|blockquote|tg-spoiler)(\s[^>]*)?>")
