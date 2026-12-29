"""The events the server tells its views: the Events hub, and GET /api/events on a server started with a token; and
Presence, the requests in progress, those streams among them."""
import http.client
import json
import socket
import struct
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

from vitrall import server
from vitrall.events import Events
from vitrall.server import Inbox, Library, Presence, start

PDB = Path(__file__).parent / "data" / "pdb"
TOKEN = "events-token_0123456789abcdef"


def wait_until(condition, seconds: float = 10.0) -> bool:
    """True once condition() is, within seconds."""
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if condition():
            return True
        time.sleep(0.01)
    return condition()


class EventsTest(unittest.TestCase):
    def setUp(self):
        self.events = Events()
        self.addCleanup(self.events.close)

    def test_order(self):
        subscription = self.events.subscribe()
        for k in range(5):
            self.events.publish("step", {"k": k})
        self.assertEqual([subscription.get(1) for _ in range(5)], [("step", {"k": k}) for k in range(5)])
        self.assertIsNone(subscription.get(0.05))

    def test_several_subscribers(self):
        first, second = self.events.subscribe(), self.events.subscribe()
        self.assertEqual(self.events.count(), 2)
        self.assertEqual(self.events.publish("a", {"n": 1}), 2)  # the subscriptions it was delivered to
        late = self.events.subscribe()  # receives only what is published from now on
        self.assertEqual(self.events.count(), 3)
        self.assertEqual(self.events.publish("b", {"n": 2}), 3)
        for subscription in (first, second):
            self.assertEqual([subscription.get(1), subscription.get(1)], [("a", {"n": 1}), ("b", {"n": 2})])
        self.assertEqual(late.get(1), ("b", {"n": 2}))
        for subscription in (first, second, late):
            self.assertIsNone(subscription.get(0))

    def test_one_subscriber_alone(self):
        self.assertIsNone(self.events.first())
        first, second = self.events.subscribe(), self.events.subscribe()
        self.assertIs(self.events.first(), first)
        self.assertEqual(self.events.publish("a", {}, first), 1)
        self.assertEqual((first.get(1), second.get(0)), (("a", {}), None))
        first.close()
        self.assertEqual(self.events.publish("b", {}, first), 0)
        self.assertIsNone(second.get(0))
        self.assertIs(self.events.first(), second)

    def test_timeouts(self):
        subscription = self.events.subscribe()
        started = time.monotonic()
        self.assertIsNone(subscription.get(0.2))
        self.assertGreater(time.monotonic() - started, 0.15)
        self.assertIsNone(subscription.get(0))
        # An event published while get waits ends the wait.
        threading.Timer(0.1, self.events.publish, ("late", {})).start()
        self.assertEqual(subscription.get(10), ("late", {}))

    def test_a_slow_subscriber_does_not_block_publish(self):
        subscription = self.events.subscribe()
        for k in range(10000):
            self.events.publish("step", {"k": k})
        self.assertEqual([subscription.get(1)[1]["k"] for _ in range(10000)], list(range(10000)))

    def test_close(self):
        subscriptions = [self.events.subscribe() for _ in range(2)]
        self.events.publish("pending", {})
        got = []
        waiting = threading.Thread(target=lambda: got.append(subscriptions[0].get(30)))
        subscriptions[0].get(1)  # the pending event, so the thread waits
        waiting.start()
        time.sleep(0.1)
        started = time.monotonic()
        self.events.close()
        waiting.join(10)
        self.assertLess(time.monotonic() - started, 5)
        self.assertEqual(got, [None])
        self.assertEqual(self.events.count(), 0)
        for subscription in subscriptions:
            self.assertTrue(subscription.closed)
            self.assertIsNone(subscription.get(30))  # at once
        self.assertEqual(self.events.publish("after", {}), 0)
        later = self.events.subscribe()
        self.assertTrue(later.closed)
        self.assertEqual(self.events.count(), 0)
        started = time.monotonic()
        self.assertIsNone(later.get(30))
        self.assertLess(time.monotonic() - started, 5)

    def test_a_subscription_closed_by_its_owner(self):
        kept, closed = self.events.subscribe(), self.events.subscribe()
        self.assertEqual(self.events.count(), 2)
        closed.close()
        self.assertEqual(self.events.count(), 1)
        self.assertTrue(closed.closed)
        self.assertFalse(kept.closed)
        self.assertEqual(self.events.publish("a", {}), 1)
        self.assertIsNone(closed.get(30))  # at once
        self.assertEqual(kept.get(1), ("a", {}))
        closed.close()  # a second close changes nothing
        self.assertEqual(self.events.count(), 1)


class PresenceTest(unittest.TestCase):
    def setUp(self):
        self.now = 100.0
        self.presence = Presence(lambda: self.now)

    def test_idle_grows_from_the_last_end(self):
        presence = self.presence
        self.now = 103.0
        self.assertEqual(presence.idle(), 3.0)  # no request yet: since it was made
        presence.begin()
        self.now = 110.0
        self.assertEqual(presence.idle(), 0.0)
        presence.end()
        self.assertEqual(presence.idle(), 0.0)
        self.now = 112.5
        self.assertEqual(presence.idle(), 2.5)
        presence.begin()
        self.assertEqual(presence.idle(), 0.0)
        presence.end()
        self.now = 113.5
        self.assertEqual(presence.idle(), 1.0)

    def test_nested_requests(self):
        presence = self.presence
        presence.begin()
        presence.begin()
        self.now = 120.0
        presence.end()
        self.now = 130.0
        self.assertEqual(presence.idle(), 0.0)  # one is still in progress
        presence.end()
        self.now = 134.0
        self.assertEqual(presence.idle(), 4.0)

    def test_seen_only_by_a_stream(self):
        presence = self.presence
        self.assertFalse(presence.seen)
        presence.begin()
        presence.end()
        self.assertFalse(presence.seen)
        presence.begin()
        presence.stream()
        self.assertTrue(presence.seen)
        presence.end()
        self.now = 1000.0
        self.assertTrue(presence.seen)  # for ever


class StreamTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        self.web = root / "web"
        (self.web / "static").mkdir(parents=True)
        (self.web / "dist").mkdir()
        (self.web / "static" / "index.html").write_text("<!doctype html><title>t</title>")
        self.library = Library()
        self.library.add("membrane", "structure", lambda: b"VTRL...")
        self.inbox = Inbox(root / "results")
        self.served = self.serve()

    def serve(self):
        served = start(self.web, self.library, self.inbox, token=TOKEN)
        self.addCleanup(served.server_close)
        self.addCleanup(served.shutdown)
        self.addCleanup(served.events.close)  # first: ends the streams still open
        return served

    def open_stream(self, token: str | None = TOKEN, served=None) -> http.client.HTTPResponse:
        conn = http.client.HTTPConnection("127.0.0.1", (served or self.served).server_address[1], timeout=10)
        self.addCleanup(conn.close)
        conn.request("GET", "/api/events", headers={"X-Vitrall-Token": token} if token is not None else {})
        response = conn.getresponse()
        self.addCleanup(response.close)
        return response

    def message(self, response) -> list[str]:
        """The lines of the next message (up to its blank line); [] when the stream has ended."""
        lines = []
        while True:
            line = response.readline()
            if not line:
                return lines
            if line == b"\n":
                return lines
            self.assertTrue(line.endswith(b"\n"), line)
            lines.append(line[:-1].decode())

    def post_library(self, paths: list[str], **fields) -> tuple[int, dict]:
        conn = http.client.HTTPConnection("127.0.0.1", self.served.server_address[1], timeout=30)
        self.addCleanup(conn.close)
        conn.request("POST", "/api/library", body=json.dumps({"paths": paths, **fields}).encode(),
                     headers={"X-Vitrall-Token": TOKEN})
        response = conn.getresponse()
        return response.status, json.loads(response.read())

    def test_needs_the_token(self):
        for token in (None, "wrong"):
            with self.subTest(token=token):
                response = self.open_stream(token)
                self.assertEqual((response.status, json.loads(response.read())), (401, {"error": "token required"}))
        self.assertEqual(self.served.events.count(), 0)

    def test_the_first_comment(self):
        response = self.open_stream()
        self.assertEqual(response.status, 200)
        self.assertEqual(response.getheader("Content-Type"), "text/event-stream")
        self.assertEqual(response.getheader("Cache-Control"), "no-store")
        self.assertEqual(response.getheader("Connection"), "close")
        self.assertIsNone(response.getheader("Content-Length"))
        self.assertEqual(self.message(response), [": vitrall"])
        self.assertEqual(self.served.events.count(), 1)

    def test_an_entry_added_arrives_as_its_event(self):
        streams = [self.open_stream(), self.open_stream()]
        for response in streams:
            self.assertEqual(self.message(response), [": vitrall"])
        path = str(PDB / "1L2Y.pdb")
        self.assertEqual(self.post_library([path]),
                         (200, {"name": "1L2Y", "kind": "structure", "views": 2, "add": False}))
        self.assertEqual(self.post_library([path], add=True),
                         (200, {"name": "1L2Y_2", "kind": "structure", "views": 2, "add": True}))
        for response in streams:
            for name, add in (("1L2Y", False), ("1L2Y_2", True)):
                lines = self.message(response)
                self.assertEqual(lines[0], "event: library")
                self.assertTrue(lines[1].startswith("data: "))
                self.assertEqual(json.loads(lines[1][len("data: "):]), {"name": name, "kind": "structure", "add": add})
                self.assertEqual(len(lines), 2)
        # A refused entry publishes nothing.
        status, _ = self.post_library([str(PDB / "missing.pdb")])
        self.assertEqual(status, 400)
        status, _ = self.post_library([path], add="yes")
        self.assertEqual(status, 400)
        self.served.events.publish("marker", {})
        for response in streams:
            self.assertEqual(self.message(response), ["event: marker", "data: {}"])

    def test_pings(self):
        with mock.patch.object(server, "PING_SECONDS", 0.05):
            response = self.open_stream()
            self.assertEqual(self.message(response), [": vitrall"])
            for _ in range(3):
                self.assertEqual(self.message(response), [": ping"])
            self.served.events.publish("between", {"x": 1})
            deadline = time.monotonic() + 10
            message = self.message(response)
            while message == [": ping"] and time.monotonic() < deadline:  # pings may come before the event
                message = self.message(response)
        self.assertEqual(len(message), 2)
        self.assertEqual(message[0], "event: between")
        self.assertTrue(message[1].startswith("data: "))
        self.assertEqual(json.loads(message[1][len("data: "):]), {"x": 1})

    def test_the_idle_timeout_does_not_end_a_stream_still_writing(self):
        with mock.patch.object(server, "IDLE_SECONDS", 0.3):
            served = self.serve()
        with mock.patch.object(server, "PING_SECONDS", 0.05):
            response = self.open_stream(served=served)
            self.assertEqual(self.message(response), [": vitrall"])
            started = time.monotonic()
            while time.monotonic() - started < 1.0:
                self.assertEqual(self.message(response), [": ping"])
        self.assertEqual(served.events.count(), 1)

    def test_the_stream_ends_when_events_closes(self):
        response = self.open_stream()
        self.assertEqual(self.message(response), [": vitrall"])
        self.served.events.close()
        self.assertEqual(self.message(response), [])
        self.assertEqual(response.read(), b"")
        self.assertEqual(self.served.events.count(), 0)

    def test_a_client_that_disconnects_is_no_longer_counted(self):
        with mock.patch.object(server, "PING_SECONDS", 0.05):
            kept, gone = self.open_stream(), self.open_stream()
            for response in (kept, gone):
                self.assertEqual(self.message(response), [": vitrall"])
            self.assertEqual(self.served.events.count(), 2)
            gone.close()  # http.client passed the connection to the response: this closes its socket
            self.assertTrue(wait_until(lambda: self.served.events.count() == 1))
            self.assertEqual(self.message(kept), [": ping"])
        self.assertEqual(self.post_library([str(PDB / "1L2Y.pdb")]),
                         (200, {"name": "1L2Y", "kind": "structure", "views": 1, "add": False}))

    def raw_stream(self) -> socket.socket:
        """The socket of a client whose event stream has started."""
        raw = socket.create_connection(("127.0.0.1", self.served.server_address[1]), timeout=10)
        self.addCleanup(raw.close)
        raw.sendall(f"GET /api/events HTTP/1.1\r\nHost: localhost\r\nX-Vitrall-Token: {TOKEN}\r\n\r\n".encode())
        got = b""
        while b": vitrall\n\n" not in got:
            chunk = raw.recv(4096)
            self.assertTrue(chunk, got)
            got += chunk
        return raw

    def idle(self) -> bool:
        return self.served.presence.idle() > 0

    def test_a_client_that_closes_ends_its_stream_without_any_event(self):
        for reset in (False, True):  # PING_SECONDS is its own, 15: no write tells
            with self.subTest(reset=reset):
                raw = self.raw_stream()
                self.assertEqual(self.served.events.count(), 1)
                self.assertTrue(self.served.presence.seen)
                self.assertEqual(self.served.presence.idle(), 0.0)
                if reset:  # closed with a reset, which breaks the server's socket
                    raw.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
                raw.close()
                self.assertTrue(wait_until(lambda: self.served.events.count() == 0, 5))
                self.assertTrue(wait_until(self.idle, 5))

    def test_a_client_that_stays_keeps_its_stream(self):
        with mock.patch.object(server, "PING_SECONDS", 0.1), mock.patch.object(server, "GONE_SECONDS", 0.02):
            started = time.monotonic()  # before the stream: a pause of this test never shortens the time measured
            response = self.open_stream()
            self.assertEqual(self.message(response), [": vitrall"])
            for _ in range(5):
                self.assertEqual(self.message(response), [": ping"])
            self.assertGreater(time.monotonic() - started, 0.35)  # a ping each PING_SECONDS, not each look
        self.assertEqual(self.served.events.count(), 1)
        self.assertEqual(self.served.presence.idle(), 0.0)

    def test_bytes_the_client_sends_do_not_end_its_stream(self):
        with mock.patch.object(server, "PING_SECONDS", 0.1), mock.patch.object(server, "GONE_SECONDS", 0.02):
            raw = self.raw_stream()
            raw.sendall(b"anything")
            got = b""
            while got.count(b": ping\n\n") < 3:
                chunk = raw.recv(4096)
                self.assertTrue(chunk, got)
                got += chunk
        self.assertEqual(self.served.events.count(), 1)

    def test_each_request_is_in_progress_until_answered(self):
        presence = self.served.presence
        during = []

        def build():
            during.append(presence.idle())
            return b"VTRL..."

        def broken():
            during.append(presence.idle())
            raise RuntimeError("a build that fails")

        self.library.add("looked", "structure", build)
        self.library.add("broken", "structure", broken)
        conn = http.client.HTTPConnection("127.0.0.1", self.served.server_address[1], timeout=10)
        self.addCleanup(conn.close)
        conn.request("GET", "/api/scene/looked", headers={"X-Vitrall-Token": TOKEN})
        self.assertEqual(conn.getresponse().read(), b"VTRL...")
        self.assertIsNotNone(conn.sock)  # kept: waiting for its next request is none in progress
        self.assertTrue(wait_until(self.idle, 5))
        conn.request("GET", "/api/scene/broken", headers={"X-Vitrall-Token": TOKEN})
        response = conn.getresponse()
        self.assertEqual((response.status, json.loads(response.read())),
                         (422, {"error": "broken: a build that fails"}))
        self.assertTrue(wait_until(self.idle, 5))
        self.assertEqual(during, [0.0, 0.0])
        self.assertFalse(presence.seen)

    def test_refused_requests_count_too(self):
        presence = self.served.presence
        for method, path, headers, status in (("GET", "/api/events", {}, 401),
                                              ("POST", "/api/report/x", {"X-Vitrall-Token": TOKEN,
                                                                         "Origin": "http://elsewhere"}, 403),
                                              ("PUT", "/", {}, 501)):
            with self.subTest(status=status), mock.patch.object(presence, "begin", wraps=presence.begin) as begin, \
                    mock.patch.object(presence, "end", wraps=presence.end) as end:
                conn = http.client.HTTPConnection("127.0.0.1", self.served.server_address[1], timeout=10)
                self.addCleanup(conn.close)
                conn.request(method, path, headers=headers)
                response = conn.getresponse()
                response.read()
                self.assertEqual(response.status, status)
                self.assertTrue(wait_until(lambda: end.call_count == 1, 5))
                self.assertEqual(begin.call_count, 1)
        self.assertFalse(presence.seen)


if __name__ == "__main__":
    unittest.main()
