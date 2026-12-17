"""Admission and live-update rules for a Core edit."""

import copy


class CoreEditConflict(ValueError):
    """The edit would invalidate an existing assignment or reference."""


class CorePresetProjectionRejected(ValueError):
    """The editable configuration cannot preserve its protected preset fields."""


def _without_live_parts(config: dict) -> dict:
    stripped = copy.deepcopy(config)
    stripped.pop("outbounds", None)
    routing = stripped.get("routing")
    if isinstance(routing, dict):
        routing.pop("rules", None)
        routing.pop("balancers", None)
        if not routing:
            del stripped["routing"]
    return stripped


def only_live_parts_changed(before: dict | None, after: dict | None) -> bool:
    """Whether an Xray core edit only touches routing rules, balancers and outbounds.

    Nodes apply such an edit to the running Xray through its API, so the panel can
    send Start without the Stop that forces a restart. A node that cannot apply it
    live still restarts on its own.
    """
    if before is None or after is None:
        return False
    if before["type"] != "xray" or after["type"] != "xray":
        return False
    if before["exclude"] != after["exclude"]:
        return False
    return _without_live_parts(before["config"]) == _without_live_parts(after["config"])
