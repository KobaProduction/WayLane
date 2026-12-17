"""Public renderer exports remain available without loading them for domain-only imports."""

from importlib import import_module

_MODULES = {
    "BaseSubscription": "base",
    "ClashConfiguration": "clash",
    "ClashMetaConfiguration": "clash",
    "OutlineConfiguration": "outline",
    "SingBoxConfiguration": "singbox",
    "StandardLinks": "links",
    "WireGuardConfiguration": "wireguard",
    "XrayConfiguration": "xray",
}

__all__ = list(_MODULES)


def __getattr__(name: str):
    if name not in _MODULES:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    value = getattr(import_module(f"{__name__}.{_MODULES[name]}"), name)
    globals()[name] = value
    return value


def __dir__():
    return sorted(set(globals()) | set(__all__))
