from typing import Protocol

from .domain import Ranking, TrafficSnapshot


class TrafficReader(Protocol):
    async def read(self, plan: Ranking) -> TrafficSnapshot: ...
