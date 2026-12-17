from unittest.mock import AsyncMock, Mock, call

import pytest

from app.notification_delivery.application import publish_configured_event, publish_webhook_messages
from app.notification_delivery.domain import NotificationFlag


@pytest.mark.asyncio
async def test_event_flag_denial_does_not_evaluate_the_payload():
    flag = NotificationFlag("subscription", "create")
    preferences = Mock(enabled=AsyncMock(side_effect=[False, True]))
    callback = AsyncMock()
    await publish_configured_event(flag, preferences, callback)
    callback.assert_not_awaited()
    await publish_configured_event(flag, preferences, callback)
    callback.assert_awaited_once_with()
    assert preferences.enabled.await_args_list == [call(flag), call(flag)]


@pytest.mark.asyncio
async def test_batch_checks_the_transport_pref_once_and_keeps_delivery_order():
    publisher = Mock(enabled=AsyncMock(side_effect=[False, True]), enqueue=AsyncMock())
    await publish_webhook_messages(["earlier", "later"], publisher)
    publisher.enqueue.assert_not_awaited()
    await publish_webhook_messages(["earlier", "later"], publisher)
    assert publisher.enabled.await_count == 2
    assert publisher.enqueue.await_args_list == [call("earlier"), call("later")]
