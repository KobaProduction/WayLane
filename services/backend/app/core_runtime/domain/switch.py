"""Policy for one generation-fenced Core switch."""

from dataclasses import dataclass

RECOVERY = frozenset({"removing", "restoring", "reinstalling", "disabling"})


class SwitchFailed(Exception):
    """The candidate is unusable or the previous configuration could not be restored."""


@dataclass(frozen=True)
class SwitchStep:
    phase: str
    expired: bool
    source: str
    target: str
    same: bool
    disabled: bool
    configure: bool
    detached: bool

    def after_install(self, already_selected: bool) -> str:
        if self.phase == "configuring" or not self.configure or already_selected:
            return "finish"
        return "apply_xray" if self.target == "xray" else "prepare_blaze"

    def restoration(self) -> str:
        if self.disabled:
            return "disabled"
        if self.same and self.source == "xray":
            return "reinstall"
        return "deploy"

    def recovered(self, status: str) -> str:
        if self.expired or status == "error":
            return "fail"
        expected = "disabled" if self.phase == "disabling" else "running"
        if status != expected:
            return "wait"
        if self.phase == "reinstalling":
            return "apply_previous"
        return "restored"
