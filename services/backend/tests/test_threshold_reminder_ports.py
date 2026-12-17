from contextlib import asynccontextmanager
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest

from app.db.models import ReminderType
from app.jobs import review_subscriptions as job
from app.notification_delivery.application import queue_threshold_reminders
from app.notification_delivery.domain import ThresholdCandidate, ThresholdKind
from app.notification_delivery.ports import ThresholdReminders


@pytest.mark.asyncio
async def test_failed_reminder_commit_neither_enqueues_nor_advances_to_later_thresholds():
    candidate = ThresholdCandidate(uuid4(), 82.4, None)
    reminders = Mock(spec=ThresholdReminders)
    reminders.find_due = AsyncMock(return_value=[candidate])
    reminders.record = AsyncMock(side_effect=RuntimeError("fixture commit failure"))
    enqueue = AsyncMock()
    reminders.prepare.return_value = enqueue

    with pytest.raises(RuntimeError, match="fixture commit failure"):
        await queue_threshold_reminders(ThresholdKind.usage, [80, 90], reminders)

    reminders.find_due.assert_awaited_once_with(ThresholdKind.usage, 80)
    reminders.prepare.assert_called_once_with(ThresholdKind.usage, [candidate])
    reminders.record.assert_awaited_once_with(ThresholdKind.usage, 80, [candidate])
    enqueue.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("job_name", "query_name", "threshold_attr", "threshold", "reminder", "action", "detail", "value"),
    [
        ("usage_percent_notification_job", "get_usage_percentage_reached_subscriptions", "usage_percent",
         80, ReminderType.data_usage, "subscription.usage_threshold", "used_percent", 82.4),
        ("days_left_notification_job", "get_days_left_reached_subscriptions", "days_left",
         3, ReminderType.expiration_date, "subscription.expiry_threshold", "days_left", 3),
    ],
)
async def test_existing_job_keeps_uuid_only_reminder_event_and_order(
    monkeypatch, job_name, query_name, threshold_attr, threshold, reminder, action, detail, value
):
    db = object()
    seen = []
    user = SimpleNamespace(
        uuid=uuid4(), expire=datetime.now(UTC), usage_percentage=value, days_left=value,
        username="never include username", contact="never include contact",
    )
    panel_event_class = job.notification.wh.PanelEvent

    @asynccontextmanager
    async def session():
        yield db

    async def find(on_db, value):
        assert (on_db, value) == (db, threshold)
        seen.append("query")
        return [user]

    def render(**fields):
        assert fields == {"action": action, "resource": "subscription",
                          "subscription_uuid": user.uuid, "details": {detail: value}}
        seen.append("event")
        return panel_event_class(**fields)

    async def record(on_db, data):
        assert on_db is db and data == [
            {"subscription_uuid": user.uuid, "type": reminder, "threshold": threshold, "expires_at": user.expire}
        ]
        seen.append("commit")

    async def enqueue(events):
        assert len(events) == 1
        event = events[0]
        assert event.subscription_uuid == user.uuid and event.details == {detail: value}
        assert event.resource_id is None and event.actor is None
        seen.append("enqueue")

    monkeypatch.setattr(job, "webhook_settings", AsyncMock(return_value=SimpleNamespace(
        enable=True, **{threshold_attr: [threshold]}
    )))
    monkeypatch.setattr(job, "GetDB", session)
    monkeypatch.setattr(job, query_name, find)
    monkeypatch.setattr(job.notification.wh, "PanelEvent", render)
    monkeypatch.setattr(job, "bulk_create_notification_reminders", record)
    monkeypatch.setattr(job.notification.wh, "bulk_notify", enqueue)

    await getattr(job, job_name)()
    assert seen == ["query", "event", "commit", "enqueue"]
