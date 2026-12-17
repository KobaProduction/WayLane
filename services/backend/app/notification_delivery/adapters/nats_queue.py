import asyncio
import heapq
import json
import time
from contextlib import suppress
from itertools import count
from uuid import uuid4

import nats
from nats import errors as nats_errors
from nats.js.api import AckPolicy, ConsumerConfig, DiscardPolicy, RawStreamMsg, RetentionPolicy, StreamConfig
from nats.js.client import JetStreamContext
from nats.js.errors import APIError, NotFoundError

from app.nats import is_nats_enabled
from app.nats.client import create_nats_client, get_jetstream_context
from app.notification_delivery.domain import backlog_limit, has_retry_headroom, queue_accepts_message
from app.observability.adapters.logging import get_logger

logger = get_logger("Notification")

PUBLISH_TIMEOUT_MAX_ATTEMPTS = 3
PUBLISH_TIMEOUT_BASE_DELAY = 0.1
QUEUE_MAX_MESSAGES = 10_000
QUEUE_MAX_BYTES = 64 * 1024 * 1024
ACK_WAIT = 60
RETRY_METADATA_RESERVE = 128
# JetStream "store failed" error. With DiscardPolicy.NEW a stream at its limits
# rejects a publish with this code and "maximum messages/bytes exceeded".
JS_STREAM_STORE_FAILED = 10077


def is_stream_full_error(error: APIError) -> bool:
    return error.err_code == JS_STREAM_STORE_FAILED and "maximum" in (error.description or "")


class NotificationDelivery:
    """A reservation that is returned to the queue unless explicitly settled."""

    def __init__(self, data: dict):
        self.data = data
        self.settled = False
        self._heartbeat_task = None

    async def ack(self):
        raise NotImplementedError

    async def retry(self, item: dict, delay: float = 0):
        raise NotImplementedError

    async def prepare(self, item: dict):
        """Reserve space for retry metadata before making an external request."""
        raise NotImplementedError

    async def release(self, delay: float = 1):
        raise NotImplementedError

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        if self._heartbeat_task is not None:
            self._heartbeat_task.cancel()
            with suppress(asyncio.CancelledError):
                await self._heartbeat_task
        if not self.settled:
            await self.release()


class NotificationQueue:
    async def enqueue(self, item: dict):
        """Add an item. Raises asyncio.QueueFull when the bounded queue has no room."""
        raise NotImplementedError

    async def dequeue(self, timeout: float | None = None) -> NotificationDelivery | None:
        raise NotImplementedError


class NatsNotificationDelivery(NotificationDelivery):
    def __init__(self, queue, message, data, checkpoint=None):
        super().__init__(data)
        self.queue = queue
        self.message = message
        self.checkpoint = checkpoint
        self._owner = None
        self._lease_lost = False

    @property
    def checkpoint_subject(self):
        return f"{self.queue.RETRY_SUBJECT}.{self.message.metadata.sequence.stream}"

    async def __aenter__(self):
        self._owner = asyncio.current_task()
        self._heartbeat_task = asyncio.create_task(self._heartbeat())
        return self

    async def __aexit__(self, *args):
        try:
            await super().__aexit__(*args)
        finally:
            if self._lease_lost and not self._owner.uncancel():
                raise RuntimeError("Notification reservation renewal failed")

    async def ack(self):
        if self.checkpoint is not None:
            await self._save_checkpoint(self.data, completed=True)
        await self.message.ack_sync()
        self.settled = True
        await self._discard_completed_records()

    async def _discard_completed_records(self) -> None:
        # LimitsPolicy streams need explicit deletion after the broker accepts the ACK.
        if self.queue._retention == RetentionPolicy.LIMITS:
            try:
                await self.queue._js.delete_msg(self.queue.STREAM_NAME, self.message.metadata.sequence.stream)
            except Exception:
                logger.exception("Could not remove acknowledged notification from stream")
        if self.checkpoint is not None:
            try:
                await self.queue._js.delete_msg(self.queue.RETRY_STREAM, self.checkpoint.seq)
            except Exception:
                logger.exception("Could not remove completed notification retry state")

    async def _checkpoint_capacity_header(self, size: int) -> str:
        info = await self.queue._js.stream_info(self.queue.RETRY_STREAM)
        stored_size_bound = size + len(self.checkpoint_subject.encode()) + 1024
        if not has_retry_headroom(info.state.bytes, info.config.max_bytes, pending=stored_size_bound):
            raise asyncio.QueueFull
        # The stream sequence fences the capacity observation across schedulers.
        return str(info.state.last_seq).zfill(20)

    async def _save_checkpoint(self, item: dict, completed: bool = False):
        data = json.dumps({"data": item, "completed": completed}).encode()
        revision = self.checkpoint.seq if self.checkpoint is not None else 0
        size = len(self.checkpoint.data) if self.checkpoint is not None else len(data) + RETRY_METADATA_RESERVE
        if len(data) > size:
            raise ValueError("Notification retry metadata exceeded its reservation")
        # Fixed-size records never consume more capacity on retry.
        headers = {"Nats-Expected-Last-Subject-Sequence": str(revision).zfill(20)}
        data = data.ljust(size)
        if self.checkpoint is None:
            headers["Nats-Expected-Last-Sequence"] = await self._checkpoint_capacity_header(size)
        ack = await self.queue._js.publish(self.checkpoint_subject, data, headers=headers)
        self.checkpoint = RawStreamMsg(subject=self.checkpoint_subject, data=data, seq=ack.seq)
        self.data = item

    async def prepare(self, item: dict):
        if self.checkpoint is None:
            try:
                await self._save_checkpoint(item)
            except asyncio.QueueFull:
                await self.queue._prune_retry_state()
                raise
            except APIError as error:
                # Failed cleanup after a crash must not permanently occupy slots.
                if error.code == 503 or error.err_code == 10071:
                    await self.queue._prune_retry_state()
                    raise asyncio.QueueFull from error
                raise

    async def retry(self, item: dict, delay: float = 0):
        await self._save_checkpoint(item)
        await self.release(delay)

    async def release(self, delay: float = 1):
        await self.message.nak(delay=max(delay, 0.01))
        self.settled = True

    async def _heartbeat(self):
        while True:
            await asyncio.sleep(ACK_WAIT / 3)
            if self.settled:
                return
            try:
                await self.message.in_progress()
                await self.queue._nc.flush(timeout=ACK_WAIT / 6)
            except Exception:
                logger.exception("Could not extend notification acknowledgement deadline")
                self._lease_lost = True
                self._owner.cancel()
                return


class NatsNotificationQueue(NotificationQueue):
    def __init__(
        self,
        stream_name: str = "NOTIFICATIONS",
        subject: str = "notifications.queue",
        consumer_name: str = "notification_workers",
    ):
        self.STREAM_NAME = stream_name
        self.SUBJECT = subject
        self.CONSUMER_NAME = consumer_name
        self.RETRY_STREAM = f"{stream_name}_RETRY_STATE"
        self.RETRY_SUBJECT = f"{subject}.retry_state"
        self._prune_sequence = 1
        self._nc: nats.NATS | None = None
        self._js: JetStreamContext | None = None
        self._consumer: JetStreamContext.PullSubscription | None = None
        self._retention = RetentionPolicy.WORK_QUEUE

    async def initialize(self, create_consumer: bool = True):
        if not is_nats_enabled():
            raise RuntimeError("NATS is not enabled")
        self._nc = await create_nats_client()
        if not self._nc:
            raise RuntimeError("Failed to create NATS client")
        try:
            self._js = await get_jetstream_context(self._nc)
            await self._initialize_stream(create_consumer)
        except BaseException:
            await self._nc.close()
            self._nc = self._js = self._consumer = None
            raise

    async def _initialize_stream(self, create_consumer: bool):
        info = await self._get_or_create_stream()
        consumer = await self._find_stream_consumer(info)
        info = await self._purge_read_prefix(info, consumer)
        config = self._bounded_stream_config(info)
        await self._js.update_stream(config)
        if create_consumer:
            await self._initialize_retry_state(config)
            await self._subscribe_with_capacity(consumer, config.max_msgs)

    async def _get_or_create_stream(self):
        try:
            return await self._js.stream_info(self.STREAM_NAME)
        except NotFoundError:
            # add_stream is idempotent when several producers start together.
            return await self._js.add_stream(
                StreamConfig(
                    name=self.STREAM_NAME,
                    subjects=[self.SUBJECT],
                    retention=RetentionPolicy.WORK_QUEUE,
                    discard=DiscardPolicy.NEW,
                    max_msgs=QUEUE_MAX_MESSAGES,
                    max_bytes=QUEUE_MAX_BYTES,
                )
            )

    async def _find_stream_consumer(self, info):
        self._retention = info.config.retention
        if info.config.subjects != [self.SUBJECT] or info.state.consumer_count > 1:
            raise RuntimeError(f"Notification stream {self.STREAM_NAME} must have a dedicated subject and consumer")
        if self._retention not in (RetentionPolicy.LIMITS, RetentionPolicy.WORK_QUEUE):
            raise RuntimeError(f"Unsupported notification retention policy: {self._retention}")
        if info.state.consumer_count:
            # Never delete messages owned by a different durable consumer.
            return await self._js.consumer_info(self.STREAM_NAME, self.CONSUMER_NAME)
        return None

    async def _purge_read_prefix(self, info, consumer):
        if self._retention != RetentionPolicy.LIMITS or consumer is None:
            return info
        # Only the contiguous acknowledged prefix is safe to purge.
        await self._js.purge_stream(self.STREAM_NAME, seq=consumer.ack_floor.stream_seq + 1)
        return await self._js.stream_info(self.STREAM_NAME)

    @staticmethod
    def _bounded_stream_config(info):
        config = info.config
        config.max_msgs = backlog_limit(config.max_msgs, QUEUE_MAX_MESSAGES, info.state.messages)
        config.max_bytes = backlog_limit(config.max_bytes, QUEUE_MAX_BYTES, info.state.bytes)
        config.discard = DiscardPolicy.NEW
        return config

    async def _subscribe_with_capacity(self, existing, capacity: int):
        consumer = (
            existing.config
            if existing is not None
            else ConsumerConfig(durable_name=self.CONSUMER_NAME, filter_subject=self.SUBJECT)
        )
        consumer.ack_policy = AckPolicy.EXPLICIT
        consumer.ack_wait = ACK_WAIT
        # Delayed NAKs still count as pending and must not starve ready messages.
        consumer.max_ack_pending = capacity
        await self._js.add_consumer(self.STREAM_NAME, consumer)
        self._consumer = await self._js.pull_subscribe(
            subject=self.SUBJECT, durable=self.CONSUMER_NAME, stream=self.STREAM_NAME
        )

    def _retry_stream_config(self, queue_config):
        return StreamConfig(
            name=self.RETRY_STREAM,
            subjects=[f"{self.RETRY_SUBJECT}.*"],
            retention=RetentionPolicy.LIMITS,
            discard=DiscardPolicy.NEW,
            max_msgs=queue_config.max_msgs,
            max_bytes=queue_config.max_bytes,
            max_msgs_per_subject=1,
            num_replicas=queue_config.num_replicas,
            storage=queue_config.storage,
        )

    def _validate_retry_stream(self, info, expected):
        config = info.config
        compatible = (
            config.subjects == expected.subjects
            and not info.state.consumer_count
            and config.retention == RetentionPolicy.LIMITS
            and config.max_msgs_per_subject == 1
            and config.discard == DiscardPolicy.NEW
            and not config.discard_new_per_subject
            and not config.max_age
            and config.max_msgs is not None
            and config.max_msgs > 0
            and config.max_bytes is not None
            and config.max_bytes > 0
        )
        if not compatible:
            raise RuntimeError(f"Incompatible notification retry stream {self.RETRY_STREAM}")

    async def _recover_retry_headroom(self, info):
        # Bound startup recovery by the observed number of records.
        self._prune_sequence = 1
        await self._prune_retry_state(limit=info.state.messages)
        updated = await self._js.stream_info(self.RETRY_STREAM)
        if not has_retry_headroom(updated.state.bytes, updated.config.max_bytes):
            raise RuntimeError(f"Insufficient notification retry headroom in {self.RETRY_STREAM}")

    async def _initialize_retry_state(self, config):
        expected = self._retry_stream_config(config)
        try:
            info = await self._js.stream_info(self.RETRY_STREAM)
        except NotFoundError:
            await self._js.add_stream(expected)
        else:
            self._validate_retry_stream(info, expected)
            if not has_retry_headroom(info.state.bytes, info.config.max_bytes):
                await self._recover_retry_headroom(info)
                return
        await self._prune_retry_state()

    async def _prune_retry_state(self, limit: int = 100):
        """Incrementally reclaim checkpoints whose original message was acknowledged."""
        for _ in range(limit):
            try:
                checkpoint = await self._js.get_msg(
                    self.RETRY_STREAM, seq=self._prune_sequence, subject=f"{self.RETRY_SUBJECT}.*", next=True
                )
            except NotFoundError:
                self._prune_sequence = 1
                break
            self._prune_sequence = checkpoint.seq + 1
            original_sequence = int(checkpoint.subject.rsplit(".", 1)[1])
            try:
                await self._js.get_msg(self.STREAM_NAME, seq=original_sequence)
            except NotFoundError:
                await self._js.delete_msg(self.RETRY_STREAM, checkpoint.seq)

    async def _publish(self, data: bytes, message_id: str):
        if not self._js:
            raise RuntimeError("JetStream context not available")
        for attempt in range(PUBLISH_TIMEOUT_MAX_ATTEMPTS):
            try:
                await self._js.publish(self.SUBJECT, data, headers={"Nats-Msg-Id": message_id})
                return
            except (TimeoutError, nats_errors.TimeoutError):
                if attempt == PUBLISH_TIMEOUT_MAX_ATTEMPTS - 1:
                    raise
                await asyncio.sleep(PUBLISH_TIMEOUT_BASE_DELAY * (2**attempt))

    async def enqueue(self, item: dict):
        try:
            await self._publish(json.dumps(item).encode(), uuid4().hex)
        except APIError as error:
            if is_stream_full_error(error):
                raise asyncio.QueueFull from error
            raise

    async def _fetch_one(self, timeout: float | None):
        if not self._consumer:
            raise RuntimeError("Consumer not available")
        try:
            messages = await self._consumer.fetch(1, timeout=timeout if timeout is not None else 1)
        except (TimeoutError, nats_errors.TimeoutError):
            return None
        return messages[0] if messages else None

    async def _decode_notification(self, message):
        try:
            data = json.loads(message.data)
            if not isinstance(data, dict):
                raise TypeError("Notification must be an object")
        except (ValueError, TypeError):
            logger.error("Discarding malformed notification in %s", self.STREAM_NAME)
            await NatsNotificationDelivery(self, message, {}).ack()
            return None
        return data

    async def _resume_delivery(self, message, data):
        subject = f"{self.RETRY_SUBJECT}.{message.metadata.sequence.stream}"
        try:
            checkpoint = await self._js.get_msg(self.RETRY_STREAM, subject=subject)
        except NotFoundError:
            checkpoint = None
        if checkpoint is None:
            return NatsNotificationDelivery(self, message, data)
        state = json.loads(checkpoint.data)
        delivery = NatsNotificationDelivery(self, message, state["data"], checkpoint)
        if state["completed"]:
            await delivery.ack()
            return None
        return delivery

    async def dequeue(self, timeout: float | None = None) -> NotificationDelivery | None:
        message = await self._fetch_one(timeout)
        if message is None:
            return None
        data = await self._decode_notification(message)
        if data is None:
            return None
        try:
            return await self._resume_delivery(message, data)
        except BaseException:
            await message.nak(delay=1)
            raise


class InMemoryNotificationDelivery(NotificationDelivery):
    def __init__(self, queue, data, size, retry_size=0):
        super().__init__(data)
        self.queue = queue
        self.size = size
        self.retry_size = retry_size

    async def ack(self):
        self.queue._size -= self.size
        self.queue._retry_size -= self.retry_size
        self.queue._count -= 1
        self.settled = True

    async def prepare(self, item: dict):
        size = len(json.dumps(item).encode())
        extra = 0 if self.retry_size else RETRY_METADATA_RESERVE
        retry_size = max(self.retry_size, size + extra - self.size)
        if self.queue._retry_size - self.retry_size + retry_size > self.queue.max_bytes:
            raise asyncio.QueueFull
        self.queue._retry_size += retry_size - self.retry_size
        self.retry_size = retry_size
        self.data = item

    async def retry(self, item: dict, delay: float = 0):
        data = json.dumps(item).encode()
        retry_size = max(self.retry_size, len(data) - self.size)
        if self.queue._retry_size - self.retry_size + retry_size > self.queue.max_bytes:
            raise asyncio.QueueFull
        self.queue._retry_size += retry_size - self.retry_size
        self.queue._put(json.loads(data), self.size, delay, retry_size)
        self.settled = True

    async def release(self, delay: float = 1):
        self.queue._put(self.data, self.size, delay, self.retry_size)
        self.settled = True


class InMemoryNotificationQueue(NotificationQueue):
    def __init__(self, maxsize: int = QUEUE_MAX_MESSAGES, max_bytes: int = QUEUE_MAX_BYTES):
        self.maxsize = maxsize
        self.max_bytes = max_bytes
        self._items = []
        self._sequence = count()
        self._changed = asyncio.Event()
        # Reservations count towards capacity, so retries never need a free slot.
        self._count = 0
        self._size = 0
        # Retry metadata has a separate bounded budget, like the NATS journal.
        # A full input queue must still permit the first delivery to reserve it.
        self._retry_size = 0

    def _put(self, item: dict, size: int, delay: float, retry_size: int = 0):
        heapq.heappush(self._items, (time.monotonic() + max(delay, 0), next(self._sequence), item, size, retry_size))
        self._changed.set()

    async def enqueue(self, item: dict):
        data = json.dumps(item).encode()
        if not queue_accepts_message(
            self._count, self.maxsize, self._size, self.max_bytes, len(data)
        ):
            raise asyncio.QueueFull
        self._count += 1
        self._size += len(data)
        self._put(json.loads(data), len(data), 0)

    def _take_ready(self, now: float) -> NotificationDelivery | None:
        if not self._items or self._items[0][0] > now:
            return None
        _, _, item, size, retry_size = heapq.heappop(self._items)
        return InMemoryNotificationDelivery(self, item, size, retry_size)

    def _next_wait(self, now: float, remaining: float | None) -> float | None:
        if not self._items:
            return remaining
        delay = self._items[0][0] - now
        return min(remaining, delay) if remaining is not None else delay

    async def dequeue(self, timeout: float | None = None) -> NotificationDelivery | None:
        deadline = time.monotonic() + timeout if timeout is not None else None
        while True:
            self._changed.clear()
            now = time.monotonic()
            if (delivery := self._take_ready(now)) is not None:
                return delivery
            remaining = deadline - now if deadline is not None else None
            if remaining is not None and remaining <= 0:
                return None
            try:
                await asyncio.wait_for(self._changed.wait(), timeout=self._next_wait(now, remaining))
            except TimeoutError:
                if deadline is not None and time.monotonic() >= deadline:
                    return None
