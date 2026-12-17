"""Interpret existing TLS diagnostic observations without network or certificate drivers."""


def suitability(
    *, tls13: bool, h2: bool, cert_valid: bool, x25519: bool | None, curve: str | None, reason: str | None,
) -> tuple[bool, str | None]:
    if not (tls13 and h2 and cert_valid):
        return False, reason
    if x25519 is True:
        return True, reason
    if reason:
        return False, reason
    if x25519 is False:
        return False, f"Key exchange is {curve or 'not X25519'}; REALITY needs X25519 or X25519MLKEM768."
    return False, "Could not confirm an X25519 key exchange."
