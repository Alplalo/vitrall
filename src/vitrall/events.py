"""The events the server tells the views connected to it: a hub of subscriptions, one per event stream.

Events.publish(kind, data) delivers (kind, data) to every current subscription, in the order published. Each
subscription has a queue of its own, without bound, so a slow subscriber never blocks publish. Events.close()
ends every subscription; one asked for afterwards comes already closed.
"""
from __future__ import annotations

import collections
import threading

__all__ = ["Events", "Subscription"]


class Subscription:
    """The events published since it was opened, read one at a time with get."""

    def __init__(self, events: "Events"):
        self._events = events
        self._ready = threading.Condition(threading.Lock())
        self._queue: collections.deque[tuple[str, dict]] = collections.deque()
        self._closed = False

    @property
    def closed(self) -> bool:
        with self._ready:
            return self._closed

    def get(self, timeout: float | None = None) -> tuple[str, dict] | None:
        """The next (kind, data); None when nothing came within timeout seconds (None waits for ever) or when
        the subscription is closed, at once then."""
        with self._ready:
            self._ready.wait_for(lambda: self._queue or self._closed, timeout)
            if self._closed or not self._queue:
                return None
            return self._queue.popleft()

    def close(self) -> None:
        """End the subscription: its get returns None at once, and it is no longer counted."""
        self._events._drop(self)
        self._end()

    def _put(self, item: tuple[str, dict]) -> None:
        with self._ready:
            if not self._closed:
                self._queue.append(item)
                self._ready.notify_all()

    def _end(self) -> None:
        with self._ready:
            self._closed = True
            self._queue.clear()
            self._ready.notify_all()


class Events:
    """Thread-safe: publish, subscribe, count and close may be called from any thread."""

    def __init__(self):
        self._lock = threading.Lock()
        self._subscriptions: list[Subscription] = []
        self._closed = False

    def publish(self, kind: str, data: dict, only: Subscription | None = None) -> int:
        """Deliver (kind, data) to every current subscription, or to `only` alone, if it is still one; data is a
        JSON-able dict. Returns the number of subscriptions it was delivered to."""
        with self._lock:  # held while delivering, so every subscription sees the events in one order
            to = [subscription for subscription in self._subscriptions if only in (None, subscription)]
            for subscription in to:
                subscription._put((kind, data))
            return len(to)

    def subscribe(self) -> Subscription:
        """A new subscription, receiving what is published from now on (already closed once Events is)."""
        subscription = Subscription(self)
        with self._lock:
            if not self._closed:
                self._subscriptions.append(subscription)
                return subscription
        subscription._end()
        return subscription

    def count(self) -> int:
        """The open subscriptions."""
        with self._lock:
            return len(self._subscriptions)

    def first(self) -> Subscription | None:
        """Of the open subscriptions, the one opened first; None when there is none."""
        with self._lock:
            return self._subscriptions[0] if self._subscriptions else None

    def close(self) -> None:
        """End every subscription: their get returns at once and they are dropped."""
        with self._lock:
            self._closed = True
            ended, self._subscriptions = self._subscriptions, []
        for subscription in ended:
            subscription._end()

    def _drop(self, subscription: Subscription) -> None:
        with self._lock:
            if subscription in self._subscriptions:
                self._subscriptions.remove(subscription)
