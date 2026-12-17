"""Batch workflows: incomplete or inaccessible selections must not be partially applied."""

from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class TemplateState:
    id: int
    name: str
    disabled: bool


class MissingTemplate(Exception):
    pass


class TemplateBatchStore(Protocol):
    async def find_allowed(self, requested: list[int]) -> list[TemplateState]: ...
    async def delete(self, templates: list[TemplateState]) -> None: ...
    async def set_disabled(self, templates: list[TemplateState], *, disabled: bool) -> None: ...


async def _select(store: TemplateBatchStore, requested: list[int]) -> list[TemplateState]:
    rows = await store.find_allowed(requested)
    if not set(requested).issubset({row.id for row in rows}):
        raise MissingTemplate
    return rows


async def remove_selected(store: TemplateBatchStore, requested: list[int]) -> list[str]:
    rows = await _select(store, requested)
    await store.delete(rows)
    return [row.name for row in rows]


async def toggle_selected(store: TemplateBatchStore, requested: list[int], *, disabled: bool) -> list[str]:
    rows = await _select(store, requested)
    changes = [row for row in rows if row.disabled != disabled]
    await store.set_disabled(changes, disabled=disabled)
    return [row.name for row in changes]
