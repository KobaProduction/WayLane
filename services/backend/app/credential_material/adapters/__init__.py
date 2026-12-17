"""Generate opaque credentials at the runtime boundary."""

import secrets


def random_password() -> str:
    return secrets.token_urlsafe(24)
