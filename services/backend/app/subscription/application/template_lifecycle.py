"""Apply a single authorized template change and publish only after persistence."""

from typing import Protocol


class TemplateCreate[Row](Protocol):
    async def validate_new_groups(self) -> None: ...
    async def create(self) -> Row: ...
    def created(self, row: Row) -> None: ...


async def create_template[Row](port: TemplateCreate[Row]) -> Row:
    await port.validate_new_groups()
    row = await port.create()
    port.created(row)
    return row


class TemplateEdit[Row](Protocol):
    async def lookup(self) -> Row: ...
    def edits_groups(self) -> bool: ...
    async def validate_changed_groups(self, row: Row) -> None: ...
    async def update(self, row: Row) -> Row: ...
    def updated(self, row: Row) -> None: ...


async def update_template[Row](port: TemplateEdit[Row]) -> Row:
    original = await port.lookup()
    if port.edits_groups():
        await port.validate_changed_groups(original)
    saved = await port.update(original)
    port.updated(saved)
    return saved


class TemplateDelete[Row](Protocol):
    async def lookup(self) -> Row: ...
    async def delete(self, row: Row) -> None: ...
    def removed(self, row: Row) -> None: ...


async def delete_template[Row](port: TemplateDelete[Row]) -> None:
    row = await port.lookup()
    await port.delete(row)
    port.removed(row)
