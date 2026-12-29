"""The server's connections: HTTP/1.1 keep-alive, closed when they cannot be reused or are left idle."""
import http.client
import json
import select
import socket
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from vitrall import server
from vitrall.server import Inbox, Library, start


def closed_by_server(raw: socket.socket, wait: float = 5.0) -> bool:
    """True when the server closes the connection within `wait` seconds."""
    raw.settimeout(wait)
    try:
        return raw.recv(1) == b""
    except ConnectionResetError:
        return True
    except TimeoutError:
        return False


def still_open(raw: socket.socket) -> bool:
    """True when the connection has nothing to read, so it has not been closed (nor sent anything unasked)."""
    return not select.select([raw], [], [], 0.1)[0]


class KeepAliveTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        self.web = root / "web"
        (self.web / "static").mkdir(parents=True)
        (self.web / "dist").mkdir()
        (self.web / "static" / "index.html").write_text("<!doctype html><title>t</title>")
        (self.web / "dist" / "app.js").write_text("export {};")
        self.library = Library()
        self.library.add("membrane", "structure", lambda: b"VTRL...")
        self.inbox = Inbox(root / "results")
        self.server = self.serve()

    def serve(self):
        started = start(self.web, self.library, self.inbox)
        self.addCleanup(started.server_close)
        self.addCleanup(started.shutdown)
        return started

    def connect(self, served=None) -> tuple[http.client.HTTPConnection, socket.socket]:
        """A connection and a duplicate of its socket, to watch it once http.client lets it go."""
        conn = http.client.HTTPConnection("127.0.0.1", (served or self.server).server_address[1], timeout=10)
        conn.connect()
        raw = conn.sock.dup()
        self.addCleanup(raw.close)
        self.addCleanup(conn.close)
        return conn, raw

    def ask(self, conn, method, path, body=None, headers=None):
        conn.request(method, path, body=body, headers=headers or {})
        response = conn.getresponse()
        return response, response.read()

    def assertKept(self, conn, sock, raw, response, body):
        self.assertEqual(int(response.getheader("Content-Length")), len(body))
        self.assertIsNone(response.getheader("Connection"))
        self.assertFalse(response.will_close)
        self.assertIs(conn.sock, sock)  # http.client would have opened a new one
        self.assertTrue(still_open(raw))

    def test_several_gets_on_one_connection(self):
        conn, raw = self.connect()
        sock = conn.sock
        expected = [("/api/scenes", 200, "application/json"),
                    ("/api/scene/membrane", 200, "application/octet-stream"),
                    ("/app.js", 200, "text/javascript; charset=utf-8"),
                    ("/missing", 404, "application/json"),
                    ("/api/scenes", 200, "application/json")]
        for path, status, kind in expected:
            response, body = self.ask(conn, "GET", path)
            self.assertEqual(response.status, status, path)
            self.assertEqual(response.version, 11)
            self.assertEqual(response.getheader("Content-Type"), kind)
            self.assertKept(conn, sock, raw, response, body)
        self.assertEqual(json.loads(body), [{"name": "membrane", "kind": "structure"}])

    def test_post_then_get(self):
        conn, raw = self.connect()
        sock = conn.sock
        report = b'{"ok": true}'
        response, body = self.ask(conn, "POST", "/api/report/run1", body=report)
        self.assertEqual(response.status, 200)
        self.assertEqual(Path(json.loads(body)["saved"]).read_bytes(), report)
        self.assertKept(conn, sock, raw, response, body)
        response, body = self.ask(conn, "GET", "/api/scenes")
        self.assertEqual(response.status, 200)
        self.assertEqual(json.loads(body), [{"name": "membrane", "kind": "structure"}])
        self.assertKept(conn, sock, raw, response, body)

    def test_connection_close_is_honoured(self):
        conn, raw = self.connect()
        response, body = self.ask(conn, "GET", "/api/scenes", headers={"Connection": "close"})
        self.assertEqual(response.status, 200)
        self.assertEqual(int(response.getheader("Content-Length")), len(body))
        self.assertTrue(closed_by_server(raw))

    def send_length(self, conn, value: str):
        """A POST of a report announcing this Content-Length, its body not sent."""
        conn.putrequest("POST", "/api/report/run1")
        conn.putheader("Content-Length", value)
        conn.endheaders()
        response = conn.getresponse()
        return response, response.read()

    def test_too_large_post_closes(self):
        conn, raw = self.connect()
        response, body = self.send_length(conn, str(server.MAX_UPLOAD + 1))
        self.assertEqual(response.status, 413)
        self.assertEqual(json.loads(body), {"error": "too large"})
        self.assertEqual(int(response.getheader("Content-Length")), len(body))
        self.assertEqual(response.getheader("Connection"), "close")
        self.assertTrue(closed_by_server(raw))

    def test_invalid_content_length_closes(self):
        for value in ("abc", "-1", "+5", "1.5", "0x10", ""):
            with self.subTest(value=value):
                conn, raw = self.connect()
                response, body = self.send_length(conn, value)
                self.assertEqual(response.status, 400)
                self.assertEqual(json.loads(body), {"error": "invalid Content-Length"})
                self.assertEqual(int(response.getheader("Content-Length")), len(body))
                self.assertEqual(response.getheader("Connection"), "close")
                self.assertTrue(closed_by_server(raw))

    def test_idle_connection_closes(self):
        with mock.patch.object(server, "IDLE_SECONDS", 0.5):
            served = self.serve()
        conn, raw = self.connect(served)
        sock = conn.sock
        for _ in range(2):
            response, body = self.ask(conn, "GET", "/api/scenes")
            self.assertEqual(response.status, 200)
            self.assertIs(conn.sock, sock)
        idle = time.monotonic()
        self.assertTrue(closed_by_server(raw))
        # The server's idle time started when it sent the response, a little before `idle`: a wide margin.
        self.assertGreater(time.monotonic() - idle, 0.2)


if __name__ == "__main__":
    unittest.main()
