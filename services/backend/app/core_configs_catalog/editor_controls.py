"""Safe controls for named BlazeCore JSON v1. Never serialize PEM bodies or unknown settings."""
import re
from copy import deepcopy


_RELOAD = "reload_grace_secs"
_CERT_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}")


def _settings(entries):
    items = [item["global_settings"] for item in entries if "global_settings" in item]
    if len(items) > 1 or (items and not isinstance(items[0], dict)):
        raise ValueError("Unsupported global settings shape")
    return items[0] if items else {}


def _reload_view(entries):
    try:
        settings = _settings(entries)
    except ValueError:
        return {"mode": "unsupported"}
    if _RELOAD not in settings:
        return {"mode": "default", "seconds": 300}
    seconds = settings[_RELOAD]
    if type(seconds) is not int or not 0 <= seconds <= 86400:
        return {"mode": "unsupported"}
    return {"mode": "explicit", "seconds": seconds}


def editor_controls(entries):
    names = [entry["pem"] for entry in entries if "pem" in entry]
    safe = sorted(name for name in names if isinstance(name, str) and _CERT_NAME.fullmatch(name))
    return {"reload_grace": _reload_view(entries), "certificate_names": safe,
            "other_certificates": len(names) - len(safe)}


def edit_reload_grace(entries, change):
    if change["operation"] != "reload_grace" or set(change) != {"operation", "seconds"}:
        raise ValueError("Expected a typed reload-grace mutation")
    seconds = change["seconds"]
    if seconds is not None and (type(seconds) is not int or not 0 <= seconds <= 86400):
        raise ValueError("Reload grace must be a whole number from 0 to 86400")
    if _reload_view(entries)["mode"] == "unsupported":
        raise ValueError("Existing reload grace cannot safely be changed")
    result = deepcopy(entries)
    settings = next((entry["global_settings"] for entry in result if "global_settings" in entry), None)
    if seconds is None:
        if settings is not None:
            settings.pop(_RELOAD, None)
    elif settings is None:
        result.append({"global_settings": {_RELOAD: seconds}})
    else:
        settings[_RELOAD] = seconds
    return result
