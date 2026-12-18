"""The single decision and saved edit are committed together by the adapter."""

from collections.abc import Callable
from uuid import UUID

from ..domain.approvals import Decision, Receipt, ReviewConflict
from ..ports.approvals import ApprovalStore, ReviewedEditor


async def make_decision(store: ApprovalStore, editor: ReviewedEditor, proposal: UUID, fingerprint: str,
                        decision: Decision, operator: str, clock: Callable[[], int]) -> Receipt | None:
    receipt = await store.lock(proposal)
    if receipt is None:
        return None
    review = receipt.review
    if receipt.state != "pending" or not review.matches(fingerprint):
        raise ReviewConflict("Review changed or was already decided")
    revision = None
    now = clock()
    if review.expires <= now:
        state = "expired"
    elif decision == "decline":
        state = "declined"
    else:
        revision = await editor.save(review)
        state = "applied" if revision is not None else "stale"
    await store.finish(review, state, operator, now, revision)
    return Receipt(review, state, revision)
