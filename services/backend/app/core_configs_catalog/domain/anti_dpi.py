"""BlazeCore Anti-DPI authoring on encrypted saved Core documents.

Profiles are defined under a native global_settings entry. Manual selection
uses a named Direct outbound; bounded automatic selection uses a dedicated
Direct rule. The editor projects only recognized, typed profile parameters;
private probe URLs and unknown native rule data never return through HTTP.

The full BlazeCore CLI preflight still belongs to Node at explicit apply.
"""

import json
import re
from copy import deepcopy
from typing import Any
from urllib.parse import urlsplit

# Source: BlazeCore config/anti_dpi.rs and config/outbound_selection.rs.
# These are schema names, not an assertion about a deployed Node's capabilities.
STRATEGIES: dict[str, tuple[str, set[str], dict[str, Any]]] = {
    "tls_record_split": ("tcp", {"record_split_offsets", "sni_split", "record_version", "client_hello_chunk_bytes"},
                         {"record_split_offsets": [4]}),
    "tls_client_hello_coalesce": ("tcp", set(), {}),
    "tls_client_hello_record_version": ("tcp", {"record_version"}, {"record_version": "tls12"}),
    "tcp_write_split": ("tcp", {"first_write_bytes", "additional_write_boundaries", "inter_write_delay_ms", "inter_write_delays_ms"},
                        {"first_write_bytes": 32}),
    "tcp_hostname_split": ("tcp", {"points", "write_offsets", "inter_write_delay_ms", "inter_write_delays_ms"},
                           {"points": ["middle"]}),
    "tcp_client_hello_chunk": ("tcp", {"chunk_bytes", "inter_write_delay_ms", "inter_write_delays_ms"},
                               {"chunk_bytes": 64}),
    "http_host_case": ("tcp", {"host_spelling", "mix_domain_case", "trim_host_ows", "host_trailing_dot",
                               "host_trailing_tab", "host_padding_bytes", "move_host_space_to_user_agent"}, {}),
    "tcp_pipeline": ("tcp", {"prepare", "tcp_write_split", "tcp_hostname_split", "tcp_client_hello_chunk"},
                     {"prepare": {"strategy": "tls_record_split", "record_split_offsets": [4]},
                      "tcp_write_split": {"first_write_bytes": 32}}),
    "quic_initial_repeat": ("udp", {"max_initial_datagrams", "repeat_window_ms", "repeat_copies",
                                   "repeat_delay_ms", "max_repeat_payload_bytes", "repeat_hop_limit"}, {}),
    "quic_initial_reorder": ("udp", {"hold_ms", "max_initial_datagrams", "initial_order",
                                    "inter_send_delay_ms"}, {}),
    "udp_initial_repeat": ("udp", {"max_initial_datagrams", "repeat_window_ms", "repeat_copies",
                                  "repeat_delay_ms", "max_repeat_payload_bytes", "repeat_hop_limit"}, {}),
    "dtls_client_hello_repeat": ("udp", {"repeat_copies", "repeat_delay_ms", "repeat_window_ms",
                                        "max_repeat_payload_bytes", "max_initial_datagrams",
                                        "repeat_after_cookie", "repeat_hop_limit"}, {}),
    "stun_binding_repeat": ("udp", {"repeat_copies", "repeat_delay_ms", "repeat_window_ms",
                                    "max_repeat_payload_bytes", "repeat_hop_limit"}, {}),
    "wireguard_initiation_repeat": ("udp", {"repeat_copies", "repeat_delay_ms", "repeat_window_ms",
                                           "max_repeat_payload_bytes", "repeat_hop_limit"}, {}),
    "discord_discovery_repeat": ("udp", {"repeat_copies", "repeat_delay_ms", "repeat_window_ms",
                                     "max_repeat_payload_bytes", "repeat_hop_limit"}, {}),
}
_AUTO_TCP = frozenset({"tls_record_split", "tls_client_hello_coalesce", "tls_client_hello_record_version",
                       "tcp_write_split", "tcp_hostname_split", "tcp_client_hello_chunk", "tcp_pipeline"})
_AUTO_UDP = frozenset({"quic_initial_repeat", "quic_initial_reorder"})
_NAME = re.compile(r"[a-z][a-z0-9._-]{0,62}\Z", re.ASCII)


class AntiDpiError(ValueError):
    """Saved native Anti-DPI operation failed its revision-independent admission."""


def _profile_names(entries: list[dict]) -> dict[str, dict]:
    globals_ = [item["global_settings"] for item in entries if isinstance(item, dict)
                and isinstance(item.get("global_settings"), dict)]
    if len(globals_) > 1:
        raise AntiDpiError("Native document has multiple global settings owners")
    profiles = globals_[0].get("anti_dpi_profiles", {}) if globals_ else {}
    if not isinstance(profiles, dict):
        raise AntiDpiError("Native Anti-DPI profile registry is not a map")
    return profiles


def _global_settings(entries: list[dict]) -> dict | None:
    for item in entries:
        if "global_settings" in item:
            if not isinstance(item["global_settings"], dict):
                raise AntiDpiError("Unsupported global settings entry")
            return item["global_settings"]
    return None


def _checked_name(name: str) -> str:
    if not isinstance(name, str) or not _NAME.fullmatch(name) or name.startswith("waylane-"):
        raise AntiDpiError("Anti-DPI profile or outbound requires a unique 1–63 character identifier")
    return name


_NAMED_SPLIT_MARKERS = frozenset({
    "start", "middle", "end", "sni_extension_data_start",
    "tls_client_hello_start", "tls_client_hello_end", "tls_cipher_suites_start",
    "tls_extensions_start", "http_method_end", "http_request_target_start",
    "http_request_target_end", "http_host_header_start",
})


def _canonical_marker(base: str) -> str | None:
    if base in _NAMED_SPLIT_MARKERS:
        return base
    extension = re.fullmatch(r"tls_extension_start:([0-9]+)", base)
    if extension and int(extension.group(1)) <= 65535:
        return f"tls_extension_start:{int(extension.group(1))}"
    label = re.fullmatch(r"dns_label_(start|middle|end):([0-9]+)", base)
    if not label or not 1 <= int(label.group(2)) <= 127:
        return None
    return f"dns_label_{label.group(1)}:{int(label.group(2))}"


def _split_marker_identity(value: str) -> tuple[str, str, int] | None:
    suffix = re.search(r"([+-])([0-9]+)\Z", value)
    base, sign, displacement = value, "", 0
    if suffix:
        sign = suffix.group(1)
        displacement = int(suffix.group(2))
        if not 1 <= displacement <= 65535:
            return None
        base = value[:suffix.start()]
    canonical = _canonical_marker(base)
    return None if canonical is None else (canonical, sign, displacement)


def _valid_split_marker(value: str, *, allow_http: bool) -> bool:
    identity = _split_marker_identity(value)
    return identity is not None and (allow_http or not identity[0].startswith("http_"))


def _drop_overridden_defaults(result: dict, strategy: str, options: dict) -> None:
    # Defaults are examples, not implicit extra stages. An explicit pipeline
    # write step replaces the sample write step rather than combining both.
    if (strategy == "tcp_pipeline" and
            ("tcp_hostname_split" in options or "tcp_client_hello_chunk" in options) and
            "tcp_write_split" not in options):
        result.pop("tcp_write_split", None)
    if (strategy == "tls_record_split" and
            ("sni_split" in options or "client_hello_chunk_bytes" in options) and
            "record_split_offsets" not in options):
        result.pop("record_split_offsets", None)


def _prepare_profile(strategy: str, options: dict) -> dict:
    if strategy not in STRATEGIES:
        raise AntiDpiError("Anti-DPI strategy is not supported by this visual editor")
    _, allowed, defaults = STRATEGIES[strategy]
    if not isinstance(options, dict) or set(options) - allowed or "strategy" in options:
        raise AntiDpiError("Unsupported Anti-DPI option for the selected strategy")
    try:
        size = len(json.dumps(options, ensure_ascii=False, allow_nan=False).encode())
    except (ValueError, TypeError) as exc:
        raise AntiDpiError("Invalid Anti-DPI options JSON") from exc
    if size > 4096:
        raise AntiDpiError("Anti-DPI profile options exceed 4096 bytes")
    result = {"strategy": strategy, **deepcopy(defaults), **deepcopy(options)}
    _drop_overridden_defaults(result, strategy, options)
    return result


def _validate_pipeline(result: dict, strategy: str) -> None:
    if strategy == "tcp_pipeline":
        stages = {"tcp_write_split", "tcp_hostname_split", "tcp_client_hello_chunk"}
        active = [key for key in stages if key in result]
        if len(active) != 1 or not isinstance(result.get("prepare"), dict):
            raise AntiDpiError("TCP pipeline requires one prepare step and exactly one write step")
        prep = result["prepare"]
        kind = prep.get("strategy")
        if not isinstance(kind, str) or kind not in {"tls_record_split", "tls_client_hello_coalesce",
                        "tls_client_hello_record_version", "http_host_case"}:
            raise AntiDpiError("TCP pipeline prepare strategy is invalid")
        result["prepare"] = profile_definition(kind, {k: v for k, v in prep.items() if k != "strategy"})
        stage = active[0]
        if not isinstance(result[stage], dict):
            raise AntiDpiError("TCP pipeline write settings must be an object")
        result[stage] = {k: v for k, v in profile_definition(stage, result[stage]).items()
                         if k != "strategy"}


def _validate_write_sizes(result: dict) -> None:
    for key in ("first_write_bytes", "chunk_bytes"):
        if key in result and (type(result[key]) is not int or not 1 <= result[key] <= 65535):
            raise AntiDpiError("Anti-DPI write length must be between 1 and 65535")
    for key in ("record_split_offsets", "additional_write_boundaries", "write_offsets"):
        if key not in result:
            continue
        values = result[key]
        if (not isinstance(values, list) or not 1 <= len(values) <= 8 or
                any(type(num) is not int or not 1 <= num <= (16383 if key == "record_split_offsets" else 65535)
                    for num in values) or values != sorted(set(values))):
            raise AntiDpiError("Anti-DPI split offsets must be increasing bounded integers")


def _validate_delays_and_version(result: dict) -> None:
    for key in ("inter_write_delay_ms", "inter_send_delay_ms"):
        if key in result and (type(result[key]) is not int or not 0 <= result[key] <= 100):
            raise AntiDpiError("Anti-DPI write delay exceeds the supported range")
    if "inter_write_delays_ms" in result and (
            not isinstance(result["inter_write_delays_ms"], list)
            or not 1 <= len(result["inter_write_delays_ms"]) <= 8
            or any(type(value) is not int or not 0 <= value <= 100
                   for value in result["inter_write_delays_ms"])):
        raise AntiDpiError("Anti-DPI write delays must be 1–8 values from 0 to 100")
    if "inter_write_delay_ms" in result and "inter_write_delays_ms" in result:
        raise AntiDpiError("Use either one write delay or per-boundary write delays")
    if "record_version" in result and (
            not isinstance(result["record_version"], str)
            or result["record_version"] not in {"tls10", "tls12"}):
        raise AntiDpiError("Anti-DPI TLS record version must be tls10 or tls12")


def _validate_marker_options(result: dict) -> None:
    for key in ("points", "sni_split"):
        if key not in result:
            continue
        if key == "points" and not isinstance(result[key], list):
            raise AntiDpiError("TCP hostname split points must be a list")
        values = result[key] if isinstance(result[key], list) else [result[key]]
        if (not 1 <= len(values) <= 8
                or any(not isinstance(value, str) or not 1 <= len(value) <= 63 for value in values)
                or any(not _valid_split_marker(value, allow_http=key == "points") for value in values)
                or len({_split_marker_identity(value) for value in values}) != len(values)):
            raise AntiDpiError("Anti-DPI split markers require 1–8 unique native marker names")


def _validate_hello_chunks(result: dict, options: dict) -> None:
    if result["strategy"] == "tls_record_split" and "client_hello_chunk_bytes" in result:
        if ("record_split_offsets" in options or "sni_split" in options
                or not isinstance(result["client_hello_chunk_bytes"], int)
                or not 1 <= result["client_hello_chunk_bytes"] <= 16383):
            raise AntiDpiError("TLS ClientHello chunking cannot be mixed with other split positions")
        result.pop("record_split_offsets", None)


def _validate_basic_host_fields(result: dict) -> None:
    for key in ("mix_domain_case", "trim_host_ows", "host_trailing_dot", "host_trailing_tab",
                "move_host_space_to_user_agent", "repeat_after_cookie"):
        if key in result and type(result[key]) is not bool:
            raise AntiDpiError("Anti-DPI toggle settings must be booleans")
    if "host_spelling" in result and (
            not isinstance(result["host_spelling"], str)
            or result["host_spelling"].lower() != "host"):
        raise AntiDpiError("HTTP Host spelling must preserve the Host header name")


def _validate_positive_options(result: dict) -> None:
    for key in ("max_initial_datagrams", "max_repeat_payload_bytes", "repeat_window_ms",
                "repeat_hop_limit", "hold_ms", "inter_send_delay_ms", "host_padding_bytes"):
        if key in result and (type(result[key]) is not int or not 1 <= result[key] <= 65535):
            raise AntiDpiError("Anti-DPI numeric option must be a positive bounded integer")
    if "initial_order" in result and (
            not isinstance(result["initial_order"], list)
            or not 1 <= len(result["initial_order"]) <= 8
            or any(type(value) is not int or not 1 <= value <= 8 for value in result["initial_order"])
            or set(result["initial_order"]) != set(range(1, len(result["initial_order"]) + 1))):
        raise AntiDpiError("QUIC Initial order must be a bounded permutation")


def _validate_repeat_options(result: dict) -> None:
    if "repeat_copies" in result and (type(result["repeat_copies"]) is not int or result["repeat_copies"] not in {1, 2}):
        raise AntiDpiError("Anti-DPI repeat copies must be 1 or 2")
    if "repeat_delay_ms" in result and (type(result["repeat_delay_ms"]) is not int or not 1 <= result["repeat_delay_ms"] <= 100):
        raise AntiDpiError("Anti-DPI repeat delay must be 1–100 ms")
    if "repeat_window_ms" in result and result["repeat_window_ms"] > 300:
        raise AntiDpiError("Anti-DPI repeat window must be 1–300 ms")
    if "max_repeat_payload_bytes" in result and result["max_repeat_payload_bytes"] > 32768:
        raise AntiDpiError("Anti-DPI repeat payload limit must be 1–32768 bytes")
    if "repeat_hop_limit" in result and result["repeat_hop_limit"] > 255:
        raise AntiDpiError("Anti-DPI repeat hop limit must be 1–255")


def _validate_datagram_options(result: dict, strategy: str) -> None:
    if "max_initial_datagrams" in result:
        minimum = 2 if strategy == "quic_initial_reorder" else 1
        if not minimum <= result["max_initial_datagrams"] <= 4:
            raise AntiDpiError("Anti-DPI initial datagram count is outside the strategy limit")
    if "hold_ms" in result and result["hold_ms"] > 100:
        raise AntiDpiError("QUIC reorder hold must be 1–100 ms")
    if "inter_send_delay_ms" in result and not 1 <= result["inter_send_delay_ms"] <= 50:
        raise AntiDpiError("QUIC inter-send delay must be 1–50 ms")
    if "host_padding_bytes" in result and result["host_padding_bytes"] > 2048:
        raise AntiDpiError("HTTP Host padding must be 1–2048 bytes")
    if "initial_order" in result:
        count = result.get("max_initial_datagrams", 2)
        if (len(result["initial_order"]) != count
                or set(result["initial_order"]) != set(range(1, count + 1))):
            raise AntiDpiError("QUIC Initial order must match max_initial_datagrams exactly")


def _validate_tcp_boundaries(result: dict, strategy: str) -> None:
    if strategy == "tcp_write_split" and "additional_write_boundaries" in result:
        first = result.get("first_write_bytes")
        values = result["additional_write_boundaries"]
        if first is None or len(values) > 7 or any(value <= first for value in values):
            raise AntiDpiError("Additional TCP write boundaries must follow the first boundary (up to 8 total)")
    if strategy == "tcp_hostname_split":
        points = result.get("points", [])
        points = points if isinstance(points, list) else [points]
        if len(points) + len(result.get("write_offsets", [])) > 8:
            raise AntiDpiError("TCP hostname split supports at most 8 combined boundaries")


def _validate_tls_boundaries(result: dict, strategy: str) -> None:
    if strategy == "tls_record_split":
        markers = result.get("sni_split", [])
        markers = markers if isinstance(markers, list) else [markers]
        if len(markers) + len(result.get("record_split_offsets", [])) > 8:
            raise AntiDpiError("TLS record split supports at most 8 combined boundaries")
        if any(isinstance(marker, str) and marker.startswith("http_") for marker in markers):
            raise AntiDpiError("TLS record split does not accept HTTP split markers")


def _validate_host_combination(result: dict, strategy: str) -> None:
    if strategy == "http_host_case":
        if result.get("trim_host_ows") and result.get("move_host_space_to_user_agent"):
            raise AntiDpiError("trim_host_ows conflicts with move_host_space_to_user_agent")
        if not any(result.get(key) for key in (
            "host_spelling", "mix_domain_case", "trim_host_ows", "move_host_space_to_user_agent",
            "host_trailing_dot", "host_trailing_tab", "host_padding_bytes",
        )):
            raise AntiDpiError("HTTP Host strategy requires at least one explicit setting")


def profile_definition(strategy: str, options: dict) -> dict:
    result = _prepare_profile(strategy, options)
    _validate_pipeline(result, strategy)
    _validate_write_sizes(result)
    _validate_delays_and_version(result)
    _validate_marker_options(result)
    _validate_hello_chunks(result, options)
    _validate_basic_host_fields(result)
    _validate_positive_options(result)
    _validate_repeat_options(result)
    _validate_datagram_options(result, strategy)
    _validate_tcp_boundaries(result, strategy)
    _validate_tls_boundaries(result, strategy)
    _validate_host_combination(result, strategy)
    return result


_BOOL_OPTIONS = frozenset({"mix_domain_case", "trim_host_ows", "host_trailing_dot", "host_trailing_tab",
                           "move_host_space_to_user_agent", "repeat_after_cookie"})
_INT_OPTIONS = frozenset({"first_write_bytes", "chunk_bytes", "client_hello_chunk_bytes",
                          "inter_write_delay_ms", "inter_send_delay_ms", "repeat_copies", "repeat_delay_ms",
                          "host_padding_bytes", "max_initial_datagrams", "max_repeat_payload_bytes",
                          "repeat_window_ms", "repeat_hop_limit", "hold_ms"})
_INT_ARRAY_OPTIONS = frozenset({"record_split_offsets", "additional_write_boundaries", "write_offsets",
                                "inter_write_delays_ms", "initial_order"})
_MARKER_OPTIONS = frozenset({"sni_split", "points"})
_PIPELINE_NESTED = frozenset({"tcp_write_split", "tcp_hostname_split", "tcp_client_hello_chunk"})


_OMITTED = object()
_PREPARE_STRATEGIES = {"tls_record_split", "tls_client_hello_coalesce",
                       "tls_client_hello_record_version", "http_host_case"}


def _public_scalar(name: str, value: Any) -> bool:
    if name in _BOOL_OPTIONS:
        return type(value) is bool
    if name in _INT_OPTIONS:
        return type(value) is int and 0 <= value <= 65535
    if not isinstance(value, str):
        return False
    return (name == "record_version" and value in {"tls10", "tls12"}
            or name == "host_spelling" and value.lower() == "host")


def _safe_marker_projection(value: Any) -> bool:
    markers = value if isinstance(value, list) else [value]
    return 1 <= len(markers) <= 8 and all(
        isinstance(item, str) and 1 <= len(item) <= 63
        and re.fullmatch(r"[a-z][a-z0-9_:+-]*", item, flags=re.ASCII)
        for item in markers
    )


def _public_profile_value(name: str, value: Any) -> Any:
    if _public_scalar(name, value):
        return value
    if (name in _INT_ARRAY_OPTIONS and isinstance(value, list) and 1 <= len(value) <= 8
            and all(type(item) is int and 0 <= item <= 65535 for item in value)):
        return list(value)
    if name in _MARKER_OPTIONS and _safe_marker_projection(value):
        return deepcopy(value)
    if isinstance(value, dict):
        if name == "prepare":
            kind = value.get("strategy")
            if isinstance(kind, str) and kind in _PREPARE_STRATEGIES:
                return {"strategy": kind, **_public_profile_options(kind, value)}
        elif name in _PIPELINE_NESTED:
            return _public_profile_options(name, value)
    return _OMITTED


def _public_profile_options(strategy: str, definition: dict) -> dict:
    """Project only typed noncredential values, including inside pipeline stages."""
    if strategy not in STRATEGIES:
        return {}
    return {
        name: projected for name in STRATEGIES[strategy][1]
        if name in definition and (projected := _public_profile_value(name, definition[name])) is not _OMITTED
    }


def _preserve_unknown_profile_fields(previous: dict, definition: dict, strategy: str) -> dict:
    previous_strategy = previous.get("strategy")
    _, allowed, _ = STRATEGIES.get(previous_strategy, ("unknown", set(), {}))
    # A redacted projection must never erase hidden malformed nested options.
    recognized = {key: value for key, value in previous.items() if key in allowed}
    if _public_profile_options(previous_strategy, previous) != recognized:
        raise AntiDpiError("Unsupported existing native option cannot be changed in the visual editor")
    unknown = {key: value for key, value in previous.items() if key != "strategy" and key not in allowed}
    if unknown and previous_strategy != strategy:
        raise AntiDpiError("Cannot switch strategy without preserving unknown native options")
    return {**deepcopy(unknown), **definition}


def upsert_profile(entries: list[dict], *, name: str, strategy: str, options: dict,
                   replace: bool = False) -> list[dict]:
    name = _checked_name(name)
    original = _profile_names(entries)
    if (name in original) != replace:
        raise AntiDpiError("Anti-DPI profile name is already present or missing")
    if name not in original and len(original) >= 32:
        raise AntiDpiError("Anti-DPI profile registry is full")
    definition = profile_definition(strategy, options)
    if replace and name in _referenced_names(entries) and original[name].get("strategy") != strategy:
        raise AntiDpiError("Detach active Anti-DPI bindings before changing profile transport or strategy")
    result = deepcopy(entries)
    settings = _global_settings(result)
    if settings is None:
        result.insert(0, {"global_settings": {"anti_dpi_profiles": {name: definition}}})
        return result
    profiles = settings.setdefault("anti_dpi_profiles", {})
    previous = profiles.get(name, {})
    if replace and isinstance(previous, dict):
        definition = _preserve_unknown_profile_fields(previous, definition, strategy)
    profiles[name] = definition
    return result


def _binding_names(value: Any) -> set[str]:
    if isinstance(value, str):
        return {value}
    if isinstance(value, dict):
        # Pass/reject decisions are not named references.
        return set().union(*(_binding_names(item) for key, item in value.items()
                             if key not in {"unmatched", "action"}))
    if isinstance(value, list):
        return set().union(*(_binding_names(item) for item in value))
    return set()


def _nested_rule_rows(entry: dict):
    rules = entry.get("rules")
    if isinstance(rules, list):
        yield from rules
    for section in ("routing", "rule_sets"):
        for obj in entry.get("document_sections", {}).get(section, {}).values():
            if isinstance(obj, dict) and isinstance(obj.get("rules"), list):
                yield from obj["rules"]


def _references_in_rule(rule: Any) -> set[str]:
    if not isinstance(rule, dict):
        return set()
    names = _binding_names(rule.get("anti_dpi"))
    auto = rule.get("anti_dpi_auto")
    if isinstance(auto, dict):
        names.update(_binding_names(auto.get("profiles", [])))
        names.update(_binding_names(auto.get("fallback_profile")))
    return names


def _referenced_names(entries: list[dict]) -> set[str]:
    """Conservatively preserve references inside imported config objects."""
    referenced: set[str] = set()
    for entry in entries:
        referenced.update(_binding_names(entry.get("anti_dpi")))
        for rule in _nested_rule_rows(entry):
            referenced.update(_references_in_rule(rule))
    return referenced


def remove_profile(entries: list[dict], name: str) -> list[dict]:
    if name not in _profile_names(entries):
        raise AntiDpiError("Anti-DPI profile does not exist")
    if name in _referenced_names(entries):
        raise AntiDpiError("Anti-DPI profile is still used by a Direct outbound or automatic rule")
    result = deepcopy(entries)
    settings = _global_settings(result)
    assert settings is not None
    del settings["anti_dpi_profiles"][name]
    # Preserve unrelated global limits, DNS, NTP and their settings.
    if not settings["anti_dpi_profiles"]:
        del settings["anti_dpi_profiles"]
    if not settings:
        result[:] = [item for item in result if "global_settings" not in item]
    return result


# These maps are typed BlazeCore ProfileBinding variants, not arbitrary JSON.
# A string names an existing profile; an action can only pass/reject traffic.
_TCP_PROTOCOLS = frozenset({"tls", "http"})
_UDP_PROTOCOLS = frozenset({"quic", "discord", "stun", "wireguard", "dtls"})


def _named_binding(registry: dict[str, dict], name: Any, transport: str | None = None) -> str:
    if (not isinstance(name, str) or name not in registry or not isinstance(registry[name], dict) or not _NAME.fullmatch(name)
            or STRATEGIES.get(registry[name].get("strategy"), (None,))[0] not in
            ({transport} if transport else {"tcp", "udp"})):
        raise AntiDpiError("Anti-DPI binding must name an existing transport-compatible profile")
    return name


def _protocol_binding(registry: dict[str, dict], value: Any, transport: str) -> dict:
    branches = _TCP_PROTOCOLS if transport == "tcp" else _UDP_PROTOCOLS
    if (not isinstance(value, dict) or not set(value) <= branches | {"unmatched"}
            or not set(value) & branches or value.get("unmatched", "pass") not in {"pass", "reject"}):
        raise AntiDpiError("Anti-DPI protocol map requires supported branches and pass/reject fallback")
    result = {}
    for key, option in value.items():
        if key == "unmatched":
            result[key] = option
        elif isinstance(option, dict) and set(option) == {"action"} and option["action"] in {"pass", "reject"}:
            result[key] = {"action": option["action"]}
        else:
            result[key] = _named_binding(registry, option, transport)
    return result


def validate_manual_binding(registry: dict[str, dict], binding: Any) -> str | dict:
    """Strictly project an editor-managed native ProfileBinding, never private imports."""
    if isinstance(binding, str):
        return _named_binding(registry, binding)
    if not isinstance(binding, dict) or not binding or set(binding) - {"tcp", "udp"}:
        raise AntiDpiError("Unsupported native Anti-DPI profile binding")
    result = {}
    for transport, value in binding.items():
        result[transport] = (_protocol_binding(registry, value, transport) if isinstance(value, dict)
                             else _named_binding(registry, value, transport))
    if len(result) == 1 and isinstance(next(iter(result.values())), str):
        raise AntiDpiError("One transport requires a scalar Anti-DPI profile reference")
    return result


def update_direct_outbound(entries: list[dict], *, name: str, binding: str | dict) -> list[dict]:
    matches = [index for index, entry in enumerate(entries)
               if isinstance(entry, dict) and entry.get("client_group") == name]
    if len(matches) != 1:
        raise AntiDpiError("Named Anti-DPI Direct outbound does not exist")
    entry = entries[matches[0]]
    if (set(entry) != {"client_group", "client_chain", "anti_dpi"}
            or entry.get("client_chain") != "direct"):
        raise AntiDpiError("Custom native Direct outbound cannot be rewritten in the visual editor")
    registry = _profile_names(entries)
    validate_manual_binding(registry, entry["anti_dpi"])
    result = deepcopy(entries)
    result[matches[0]]["anti_dpi"] = validate_manual_binding(registry, binding)
    return result


def create_direct_outbound(entries: list[dict], *, name: str, binding: str | dict) -> list[dict]:
    name = _checked_name(name)
    resolved = validate_manual_binding(_profile_names(entries), binding)
    if any(entry.get("name") == name or entry.get("client_group") == name or entry.get("pem") == name
           for entry in entries):
        raise AntiDpiError("Native entry already owns that name")
    return deepcopy(entries) + [{"client_group": name, "client_chain": "direct", "anti_dpi": resolved}]


def _safe_https_host(value: str) -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= 2048 or any(ord(char) < 33 for char in value):
        raise AntiDpiError("Automatic profile requires an HTTPS probe URL")
    try:
        parsed = urlsplit(value)
        hostname = parsed.hostname
        _ = parsed.port
    except ValueError as exc:
        raise AntiDpiError("Invalid automatic probe URL") from exc
    if (parsed.scheme != "https" or parsed.username or parsed.password or parsed.fragment
            or not hostname or len(hostname) > 253 or not re.fullmatch(r"[a-zA-Z0-9.-]+", hostname)
            or hostname.startswith("-") or ".." in hostname):
        raise AntiDpiError("Automatic probe must use a named HTTPS destination without credentials")
    return hostname.lower()


def _automatic_options_valid(auto: dict) -> bool:
    transport = auto.get("transport", "https")
    candidates = auto.get("profiles")
    fallback = auto.get("fallback_profile")
    return (
        transport in {"https", "http3"}
        and not set(auto) - {"target", "profiles", "transport", "fallback_profile"}
        and isinstance(candidates, list) and 1 <= len(candidates) <= 4
        and all(isinstance(value, str) and _NAME.fullmatch(value) for value in candidates)
        and (fallback is None or isinstance(fallback, str) and _NAME.fullmatch(fallback))
    )


def _automatic_conditions(transport: str, host: str) -> dict:
    return {"all": [{"network": "tcp" if transport == "https" else "udp"}, {"domain": [host]}]}


def is_managed_automatic_rule(rule: dict) -> bool:
    if (not isinstance(rule, dict) or set(rule) != {"conditions", "action", "client_chain", "anti_dpi_auto"}
            or rule.get("action") != "allow" or rule.get("client_chain") != "direct"):
        return False
    auto = rule.get("anti_dpi_auto")
    if not isinstance(auto, dict):
        return False
    try:
        host = _safe_https_host(auto.get("target", ""))
    except AntiDpiError:
        return False
    return bool(_automatic_options_valid(auto) and
                rule.get("conditions") == _automatic_conditions(auto.get("transport", "https"), host))


def _named_automatic_listener(entries: list[dict], inbound: str) -> int:
    matches = [index for index, item in enumerate(entries) if item.get("name") == inbound]
    if len(matches) != 1:
        raise AntiDpiError("Automatic Anti-DPI needs one named native inbound")
    return matches[0]


def _remove_existing_automatic(rules: list) -> bool:
    if not isinstance(rules, list):
        raise AntiDpiError("Automatic Anti-DPI requires native rules")
    managed = [i for i, rule in enumerate(rules) if is_managed_automatic_rule(rule)]
    if len(managed) > 1 or (managed and managed[0] != 0):
        raise AntiDpiError("Advanced native Anti-DPI rules require native editor")
    if managed:
        if len(rules) != 2:
            raise AntiDpiError("Automatic Anti-DPI rules cannot overwrite custom routing")
        rules.pop(0)
    return bool(managed)


def _require_direct_fallback(rules: list, transport: str) -> None:
    if transport not in {"https", "http3"}:
        raise AntiDpiError("Automatic Anti-DPI supports HTTPS/TCP and HTTP3/QUIC")
    if len(rules) != 1 or not isinstance(rules[0], dict) or not (
        rules[0].get("conditions") == {"any_destination": True}
        and rules[0].get("action") == "allow"
        and rules[0].get("client_chain") in ({"protocol": {"type": "direct"}}, "direct")
    ):
        raise AntiDpiError("Automatic Anti-DPI needs one default DIRECT fallback rule")


def _validate_candidate_profiles(entries: list[dict], profiles: list[str], fallback: str | None, transport: str) -> None:
    if not isinstance(profiles, list) or not 1 <= len(profiles) <= 4 or len(set(profiles)) != len(profiles):
        raise AntiDpiError("Automatic Anti-DPI needs 1–4 distinct profiles")
    registry = _profile_names(entries)
    allowed = _AUTO_TCP if transport == "https" else _AUTO_UDP
    if any(name not in registry or registry[name].get("strategy") not in allowed for name in profiles):
        raise AntiDpiError("Automatic Anti-DPI profiles are incompatible with selected transport")
    if len({json.dumps(registry[name], sort_keys=True) for name in profiles}) != len(profiles):
        raise AntiDpiError("Automatic selection requires distinct strategy configurations")
    if fallback and (fallback not in registry or registry[fallback].get("strategy") not in allowed):
        raise AntiDpiError("Automatic fallback profile is not transport-compatible")


def _automatic_rule(target: str, profiles: list[str], transport: str, fallback: str | None) -> dict:
    host = _safe_https_host(target)
    options: dict[str, Any] = {"target": target, "profiles": profiles}
    if fallback:
        options["fallback_profile"] = fallback
    if transport == "http3":
        options["transport"] = "http3"
    return {"conditions": _automatic_conditions(transport, host), "action": "allow",
            "client_chain": "direct", "anti_dpi_auto": options}


def configure_automatic(entries: list[dict], *, inbound: str, target: str,
                        profiles: list[str], transport: str = "https",
                        fallback: str | None = None, clear: bool = False) -> list[dict]:
    index = _named_automatic_listener(entries, inbound)
    result = deepcopy(entries)
    rules = result[index].get("rules")
    found = _remove_existing_automatic(rules)
    if clear:
        if not found:
            raise AntiDpiError("No managed automatic Anti-DPI rule to remove")
        return result
    _require_direct_fallback(rules, transport)
    _validate_candidate_profiles(entries, profiles, fallback, transport)
    rules.insert(0, _automatic_rule(target, profiles, transport, fallback))
    return result


def _manual_label(binding: str | dict, profiles: dict) -> str:
    if isinstance(binding, str):
        return binding if binding in profiles and _NAME.fullmatch(binding) else "custom"
    named = [f"{network}: {value}" for network, value in binding.items()
             if network in {"tcp", "udp"} and isinstance(value, str)
             and value in profiles and _NAME.fullmatch(value)]
    return ", ".join(named) if named else "protocol map"


def _manual_binding_summary(entry: Any, profiles: dict) -> dict | None:
    if (not isinstance(entry, dict) or not isinstance(entry.get("client_group"), str)
            or not isinstance(entry.get("anti_dpi"), (str, dict))):
        return None
    editable = set(entry) == {"client_group", "client_chain", "anti_dpi"} and entry.get("client_chain") == "direct"
    binding = None
    if editable:
        try:
            binding = validate_manual_binding(profiles, entry["anti_dpi"])
        except AntiDpiError:
            editable = False
    return {"name": entry["client_group"], "profile": _manual_label(entry["anti_dpi"], profiles),
            "editable": editable, "binding": deepcopy(binding)}


def _automatic_summaries(entries: list[dict]) -> list[dict]:
    return [
        {"inbound": entry["name"],
         "transport": rule["anti_dpi_auto"].get("transport", "https"),
         "profiles": list(rule["anti_dpi_auto"].get("profiles", []))}
        for entry in entries if isinstance(entry.get("name"), str)
        for rule in entry.get("rules", []) if is_managed_automatic_rule(rule)
    ]


def _profile_summaries(profiles: dict) -> list[dict]:
    return [
        {"name": name, "strategy": p.get("strategy", "unknown"),
         "transport": STRATEGIES.get(p.get("strategy"), ("unknown",))[0],
         "options": _public_profile_options(p.get("strategy", ""), p)}
        for name, p in sorted(profiles.items()) if isinstance(p, dict)
    ]


def public_overview(entries: list[dict]) -> dict:
    profiles = _profile_names(entries)
    manual = [summary for entry in entries if (summary := _manual_binding_summary(entry, profiles)) is not None]
    return {"profiles": _profile_summaries(profiles),
            "manual": manual, "automatic": _automatic_summaries(entries),
            "strategies": [{"id": name, "transport": transport, "defaults": defaults,
                             "automatic": name in _AUTO_TCP or name in _AUTO_UDP}
                           for name, (transport, _, defaults) in STRATEGIES.items()],
            "requires_manual_node_apply": True}
