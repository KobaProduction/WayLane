from typing import Protocol

from .domain import Ranking


class TrafficReader(Protocol):
    async def read(self, plan: Ranking) -> tuple[list[dict], dict, list[dict]]: ...
