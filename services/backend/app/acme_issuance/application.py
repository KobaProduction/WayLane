from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta

from .domain import (
    ACME_RENEW_BEFORE,
    ACME_TIMEOUT_SECONDS,
    Claim,
    DnsAccountInput,
    DnsAccountLinked,
    DnsAccountMissing,
    DnsAccountPatch,
    DueSelection,
    IssuanceInputs,
    IssuedCertificate,
    OrderActive,
    OrderMissing,
    OrderRequest,
    PendingOrder,
    TlsPresetMissing,
    prepare_order,
    safe_failure,
)
from .ports import AcmeDnsAccounts, AcmeIssuanceStore, AcmeIssuer, AcmeOrderCommands, AcmePublisher


class Issuance:
    def __init__(
        self,
        store: AcmeIssuanceStore,
        issuer: AcmeIssuer,
        clock: Callable[[], datetime],
        new_id: Callable[[], str],
    ) -> None:
        self.store = store
        self.issuer = issuer
        self.clock = clock
        self.new_id = new_id

    async def issue(self, order_id: str) -> None:
        now = self.clock()
        claim = Claim(order_id, self.new_id(), now, now + timedelta(seconds=ACME_TIMEOUT_SECONDS + 30))
        if not await self.store.claim(claim):
            return
        try:
            requested = await self.store.read_attempt(order_id)
            certificate = await self.issuer.obtain(requested)
            async with self.store.publication() as publisher:
                await self._publish(publisher, claim, requested, certificate)
        except Exception as exc:
            await self.store.fail_if_claimed(claim, safe_failure(exc), self.clock() + timedelta(hours=1))

    async def _publish(
        self, publisher: AcmePublisher, claim: Claim, requested: IssuanceInputs, certificate: IssuedCertificate
    ) -> None:
        current = await publisher.lock_order(claim.order_id)
        if current is None or not current.owns(claim):
            return
        preset_id = current.preset_id or self.new_id()
        previous = await publisher.preset_revision(preset_id) if current.preset_id else None
        if previous is None:
            await publisher.create_preset(preset_id, requested.name, certificate)
        elif previous.fingerprint_sha256 != certificate.fingerprint_sha256:
            await self._rotate(publisher, preset_id, previous.revision + 1, certificate)
        await publisher.stage_ready(
            claim.order_id, preset_id, certificate.encrypted_state, certificate.not_after - ACME_RENEW_BEFORE,
        )
        await publisher.commit()

    async def _rotate(
        self, publisher: AcmePublisher, preset_id: str, revision: int, certificate: IssuedCertificate,
    ) -> None:
        now = self.clock()
        await publisher.rotate_preset(preset_id, revision, now, certificate)
        await publisher.stage_refresh(preset_id, now)

    async def due(self) -> list[str]:
        now = self.clock()
        return await self.store.due_orders(DueSelection(now, now - timedelta(minutes=1)))


async def issue_due(load_due: Callable[[], Awaitable[list[str]]], issue: Callable[[str], Awaitable[None]]) -> int:
    jobs = await load_due()
    for order_id in jobs:
        await issue(order_id)
    return len(jobs)


async def enqueue_due(load_due: Callable[[], Awaitable[list[str]]], enqueue: Callable[[str], None]) -> int:
    jobs = await load_due()
    for order_id in jobs:
        enqueue(order_id)
    return len(jobs)


async def request_certificate(
    commands: AcmeOrderCommands,
    body: OrderRequest,
    new_id: Callable[[], str],
    enqueue: Callable[[str], None],
) -> str:
    request = prepare_order(body)
    if not await commands.dns_account_exists(request.dns_account_id):
        raise DnsAccountMissing
    if request.preset_id and not await commands.preset_exists(request.preset_id):
        raise TlsPresetMissing
    order_id = new_id()
    await commands.commit_pending(PendingOrder(order_id, request))
    enqueue(order_id)
    return order_id


async def change_auto_renew(commands: AcmeOrderCommands, order_id: str, enabled: bool) -> None:
    if not await commands.order_exists(order_id):
        raise OrderMissing
    await commands.update_auto_renew(order_id, enabled)
    await commands.commit()


async def renew_certificate(
    commands: AcmeOrderCommands, order_id: str, enqueue: Callable[[str], None]
) -> None:
    if not await commands.order_exists(order_id):
        raise OrderMissing
    enqueue(order_id)


async def unlink_order(commands: AcmeOrderCommands, order_id: str) -> None:
    if not await commands.remove_if_inactive(order_id):
        if await commands.order_exists(order_id):
            raise OrderActive
        raise OrderMissing
    await commands.commit()


async def create_dns_account(accounts: AcmeDnsAccounts, account_id: str, body: DnsAccountInput) -> dict[str, object]:
    await accounts.create(account_id, body)
    return await require_dns_account(accounts, account_id)


async def edit_dns_account(accounts: AcmeDnsAccounts, account_id: str, patch: DnsAccountPatch) -> dict[str, object]:
    if not await accounts.edit(account_id, patch):
        raise DnsAccountMissing
    return await require_dns_account(accounts, account_id)


async def require_dns_account(accounts: AcmeDnsAccounts, account_id: str) -> dict[str, object]:
    row = await accounts.metadata(account_id)
    if row is None:
        raise DnsAccountMissing
    return row


async def remove_dns_account(accounts: AcmeDnsAccounts, account_id: str) -> None:
    if not await accounts.remove_if_unlinked(account_id):
        await require_dns_account(accounts, account_id)
        raise DnsAccountLinked
    await accounts.commit()
