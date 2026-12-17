"""Safe public browser link and import visibility rules."""

from collections.abc import Iterable
from typing import Protocol
from urllib.parse import urlsplit


class BrowserApplication(Protocol):
    import_url: str


def allows_browser_links(*, allow_copy: bool, show_configs: bool, requires_device: bool, has_device: bool) -> bool:
    return allow_copy and show_configs and (not requires_device or has_device)


def safe_browser_link(value: str | None) -> str:
    """Expose only configured HTTP(S) links on the browser presentation."""
    if not value or "\\" in value or any(char.isspace() or ord(char) < 32 for char in value):
        return ""
    try:
        parsed = urlsplit(value)
        if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
            return ""
    except ValueError:
        return ""
    return value


def redact_import_urls(applications: Iterable[BrowserApplication], *, reveal: bool) -> None:
    if not reveal:
        for app in applications:
            app.import_url = ""
