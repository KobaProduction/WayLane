import json
from collections.abc import Collection
from typing import Any


def admission_signature(
    subscription_id: str, proxy_settings: dict[str, Any] | None, allowed_tags: Collection[str]
) -> tuple[str, bytes, tuple[str, ...]]:
    return subscription_id, json.dumps(proxy_settings or {}, sort_keys=True, default=str).encode(), tuple(sorted(allowed_tags))
