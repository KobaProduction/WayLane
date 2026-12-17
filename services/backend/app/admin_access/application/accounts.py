"""Order the existing account writes, reconciliation and post-commit events."""
from app.admin_access.domain.accounts import (
    AccountActor,
    AccountEdit,
    AccountIdentity,
    CoreOwnedSubscriptions,
    require_creatable,
    require_editable,
    require_removable,
)
from app.admin_access.ports import AccountCreation, AccountModification, AccountRemoval


async def create_account(role_id: int, storage: AccountCreation) -> None:
    require_creatable(role_id)
    await storage.insert()
    storage.notify_created()


async def edit_account(
    actor: AccountActor, target: AccountIdentity, change: AccountEdit, storage: AccountModification
) -> None:
    require_editable(actor, target, change)
    was_blocked = await storage.sync_blocked()
    await storage.update()
    await storage.reconcile(was_blocked)
    storage.notify_modified()


async def remove_account(target: AccountIdentity, storage: AccountRemoval) -> None:
    require_removable(target)
    if await storage.has_provider_subscriptions():
        raise CoreOwnedSubscriptions("Core-managed subscription lifecycle must be changed through VPN Core")
    await storage.delete()
    storage.notify_removed()
