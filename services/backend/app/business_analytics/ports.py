from typing import Protocol

from .domain import HistoryPlan, MatrixPlan, RankedSeries, ReportWindow, SeriesPlan


class AnalyticsReportsReader(Protocol):
    async def usage_matrix(self, plan: MatrixPlan, limit: int) -> list[dict[str, object]]: ...

    async def node_history(self, plan: HistoryPlan, limit: int) -> list[dict[str, object]]: ...

    async def devices(
        self, window: ReportWindow, group_limit: int, recent_limit: int
    ) -> dict[str, list[dict[str, object]]]: ...

    async def rank_series(self, plan: SeriesPlan, limit: int) -> list[RankedSeries]: ...

    async def usage_series(
        self, plan: SeriesPlan, selected: list[RankedSeries], limit: int
    ) -> list[dict[str, object]]: ...


class AnalyticsCatalogReader(Protocol):
    async def catalog_subscriptions(self, limit: int) -> list[dict[str, object]]: ...

    async def catalog_nodes(self, limit: int) -> list[dict[str, object]]: ...
