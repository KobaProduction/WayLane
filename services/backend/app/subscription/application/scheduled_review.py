from app.subscription.domain.scheduled_review import can_persist_automatic_status
from app.subscription.ports.scheduled_review import ScheduledReviewEffects


async def apply_scheduled_review[Subject](
    subscriptions: list[Subject], status: str, effects: ScheduledReviewEffects[Subject]
) -> None:
    if not subscriptions:
        return
    if can_persist_automatic_status(status):
        subscriptions = await effects.persist(subscriptions, status)
    if not subscriptions:
        return
    await effects.sync(subscriptions)
    for subscription in subscriptions:
        await effects.notify(subscription, status)
