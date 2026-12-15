"""Write-only per-listener DNS adapter for saved BlazeCore documents.

Native DNS is listener-local, not an Xray global DNS object. Existing server
addresses are never included in the editor projection. A typed replacement
changes only the listener DNS property, preserving all other native fields.
"""

from copy import deepcopy
from ipaddress import ip_address
from typing import Any
from urllib.parse import urlsplit


def _dns_server(value: str) -> str:
    if not isinstance(value, str) or not value.startswith("udp://") or len(value) > 90:
        raise ValueError("BlazeCore DNS requires UDP servers with literal IP addresses on port 53")
    try:
        uri = urlsplit(value)
        address = uri.hostname
        if (uri.scheme != "udp" or uri.port != 53 or uri.username is not None
                or uri.password is not None or uri.path or uri.query or uri.fragment
                or not address):
            raise ValueError
        ip = ip_address(address)
        canonical = f"udp://[{ip.compressed}]:53" if ip.version == 6 else f"udp://{ip.compressed}:53"
    except (ValueError, TypeError):
        raise ValueError("BlazeCore DNS requires UDP servers with literal IP addresses on port 53") from None
    if value != canonical:
        raise ValueError("BlazeCore DNS server must use canonical IP and UDP URL syntax")
    return canonical


def _editable_dns(value: Any) -> bool:
    return (isinstance(value, dict) and set(value) == {"servers"}
            and isinstance(value["servers"], list)
            and 1 <= len(value["servers"]) <= 16
            and all(isinstance(item, str) for item in value["servers"])
            and len(set(value["servers"])) == len(value["servers"])
            and all(_is_valid_dns_server(item) for item in value["servers"]))


def _is_valid_dns_server(value: str) -> bool:
    try:
        _dns_server(value)
        return True
    except ValueError:
        return False


def public_listener_dns(entries: list[dict]) -> list[dict]:
    """Expose native listener identity/count only, never resolver addresses."""
    result = []
    for entry in entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("name"), str):
            continue
        protocol = entry.get("protocol")
        if not isinstance(protocol, dict) or not isinstance(protocol.get("type"), str):
            continue
        present = "dns" in entry
        editable = not present or _editable_dns(entry["dns"])
        result.append({
            "name": entry["name"],
            "protocol": protocol["type"],
            "configured": present,
            "server_count": len(entry["dns"]["servers"]) if present and editable else None,
            "editable": editable,
        })
    return result


def update_listener_dns(entries: list[dict], name: str, servers: list[str] | None) -> list[dict]:
    """Replace/remove only supported DNS mapping; never coerce unknown native data."""
    matches = [
        index for index, entry in enumerate(entries)
        if isinstance(entry, dict) and entry.get("name") == name
        and isinstance(entry.get("protocol"), dict)
    ]
    if len(matches) != 1:
        raise ValueError("Named BlazeCore listener was not found or is ambiguous")
    original = entries[matches[0]]
    if "dns" in original and not _editable_dns(original["dns"]):
        raise ValueError("Imported DNS configuration contains unsupported fields; replace the whole native entry")
    if servers is not None:
        if not 1 <= len(servers) <= 16 or len(set(servers)) != len(servers):
            raise ValueError("DNS requires 1–16 distinct servers")
        validated = [_dns_server(value) for value in servers]
    changed = deepcopy(entries)
    if servers is None:
        changed[matches[0]].pop("dns", None)
    else:
        changed[matches[0]]["dns"] = {"servers": validated}
    return changed
