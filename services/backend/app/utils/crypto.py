"""Archived import used only by the frozen WireGuard settings migration."""

from app.core_runtime.adapters.keypair import generate_wireguard_keypair, get_wireguard_public_key

__all__ = ["generate_wireguard_keypair", "get_wireguard_public_key"]
