"""One-time owner setup action order, with secrets exclusively in adapters."""
from app.admin_access.domain.owner_setup import SetupFailure, SetupOutcome
from app.admin_access.ports import OwnerSetup


async def create_owner[Owner, View](port: OwnerSetup[Owner, View]) -> View:
    if await port.owner() is not None:
        raise SetupFailure(SetupOutcome.CONFLICT, "owner already exists")
    await port.consume("create_owner")
    return port.view(await port.create())


async def _require_owner[Owner](port: OwnerSetup[Owner, object]) -> Owner:
    owner = await port.owner()
    if owner is None:
        raise SetupFailure(SetupOutcome.NOT_FOUND, "owner not found")
    return owner


async def reset_owner[Owner, View](port: OwnerSetup[Owner, View]) -> View:
    await port.consume("reset_owner")
    return port.view(await port.reset(await _require_owner(port)))


async def delete_owner[Owner](port: OwnerSetup[Owner, object]) -> None:
    await port.consume("delete_owner")
    await port.delete(await _require_owner(port))


async def upgrade_owner[Owner, View](port: OwnerSetup[Owner, View]) -> View:
    if await port.owner_exists():
        raise SetupFailure(SetupOutcome.CONFLICT, "owner already exists")
    await port.consume("upgrade_owner")
    return port.view(await port.upgrade())
