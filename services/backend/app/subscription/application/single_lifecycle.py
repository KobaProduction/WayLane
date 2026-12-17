"""Delete an account or reissue its access while preserving projection order."""

from typing import Protocol


class SingleRemove[View](Protocol):
    async def before_delete(self) -> View: ...
    async def delete(self) -> None: ...
    async def withdraw(self, view: View) -> None: ...
    def notify_removed(self, view: View) -> None: ...


async def remove_account[View](port: SingleRemove[View]) -> None:
    view = await port.before_delete()
    await port.delete()
    await port.withdraw(view)
    port.notify_removed(view)


class SingleReissue[View](Protocol):
    async def prepare_rotation(self) -> None: ...
    async def rotate(self) -> None: ...
    async def reconcile(self) -> View: ...
    def notify_reissued(self, view: View) -> None: ...


async def reissue_account[View](port: SingleReissue[View]) -> View:
    await port.prepare_rotation()
    await port.rotate()
    view = await port.reconcile()
    port.notify_reissued(view)
    return view
