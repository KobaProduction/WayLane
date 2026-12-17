"""Client host projection rules without ORM, cache, or protocol DTO dependencies."""


def string_list(value) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        value = value.keys()
    try:
        return [str(item) for item in value]
    except TypeError:
        return [str(value)]


def _server_only_mask(layer) -> bool:
    if not isinstance(layer, dict):
        return False
    layer_type = layer.get("type")
    return isinstance(layer_type, str) and layer_type.strip().lower() == "filter"


def _filtered_mask_layers(layers) -> list | None:
    if not isinstance(layers, list):
        return None
    kept = [layer for layer in layers if not _server_only_mask(layer)]
    return kept if len(kept) != len(layers) else None


def client_finalmask(finalmask):
    """Keep client layers in order; never include private server filter data."""
    if not isinstance(finalmask, dict):
        return finalmask
    trims = {key: _filtered_mask_layers(finalmask.get(key)) for key in ("tcp", "udp")}
    if all(value is None for value in trims.values()):
        return finalmask
    result = dict(finalmask)
    for key, kept in trims.items():
        if kept is None:
            continue
        if kept:
            result[key] = kept
        else:
            del result[key]
    return result if any(value not in (None, "", [], {}) for value in result.values()) else None


def port_candidates(host_port, inbound_port) -> list[int]:
    if host_port:
        return [host_port]
    if not inbound_port:
        return []
    if isinstance(inbound_port, int):
        return [inbound_port]
    if isinstance(inbound_port, str):
        return [int(port.strip()) for port in inbound_port.split(",") if port.strip()]
    return []


def default_unless_overridden(override, default):
    """An explicit False, zero or empty mapping is an override, not a fallback."""
    return default if override is None else override
