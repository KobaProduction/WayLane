"""Eligibility rows and count-only events from the current approved binding."""

from typing import Protocol

from .domain import Candidate


class AdmissionSource(Protocol):
    async def tags(self, node: str) -> list[str]: ...
    async def eligible(self, tags: list[str]) -> list[Candidate]: ...
    def observe(self, node: str, managed_inbounds: int, client_bindings: int, candidate_bindings: int) -> None: ...
