"""The server's token and Origin rule: with a token every /api request must carry it; a POST that carries an
Origin must come from the page itself; the page and its static files are free."""
import http.client
import json
import socket
import tempfile
import unittest
from pathlib import Path

from vitrall.server import Inbox, Library, start

TOKEN = "a-token_0123456789abcdefABCDEF"


def closed_by_server(raw: socket.socket, wait: float = 5.0) -> bool:
    """True when the server closes the connection within `wait` seconds."""
    raw.settimeout(wait)
    try:
        return raw.recv(1) == b""
    except ConnectionResetError:
        return True
    except TimeoutError:
        return False


class TokenTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.web = self.root / "web"
        (self.web / "static").mkdir(parents=True)
        (self.web / "dist").mkdir()
        (self.web / "static" / "index.html").write_text("<!doctype html><title>t</title>")
        (self.web / "static" / "style.css").write_text("body {}")
        (self.web / "dist" / "app.js").write_text("export {};")
        self.library = Library()
        self.library.add("membrane", "structure", lambda: b"VTRL...")
        self.inbox = Inbox(self.root / "results")

    def serve(self, token):
        served = start(self.web, self.library, self.inbox, token=token)
        self.addCleanup(served.server_close)
        self.addCleanup(served.shutdown)
        return served

    def connect(self, served) -> tuple[http.client.HTTPConnection, socket.socket]:
        """A connection and a duplicate of its socket, to watch it once http.client lets it go."""
        conn = http.client.HTTPConnection("127.0.0.1", served.server_address[1], timeout=10)
        conn.connect()
        raw = conn.sock.dup()
        self.addCleanup(raw.close)
        self.addCleanup(conn.close)
        return conn, raw

    def ask(self, served, method, path, body=None, headers=None):
        conn, _ = self.connect(served)
        conn.request(method, path, body=body, headers=headers or {})
        response = conn.getresponse()
        return response, response.read()

    def assertRefused(self, response, body, status, error):
        self.assertEqual(response.status, status)
        self.assertEqual(response.getheader("Content-Type"), "application/json")
        self.assertEqual(json.loads(body), {"error": error})
        self.assertEqual(response.getheader("Connection"), "close")

    def test_api_needs_the_token(self):
        served = self.serve(TOKEN)
        report = json.dumps({"ok": True}).encode()
        for headers in ({}, {"X-Vitrall-Token": "wrong"}, {"X-Vitrall-Token": ""},
                        {"X-Vitrall-Token": TOKEN + "x"}, {"X-Vitrall-Token": TOKEN[:-1]}):
            for method, path, body in (("GET", "/api/scenes", None), ("GET", "/api/scene/membrane", None),
                                       ("GET", "/api/scene/missing", None), ("GET", "/api/scenes?x=1", None),
                                       ("POST", "/api/report/r", report), ("POST", "/api/image/r", b"png"),
                                       ("POST", "/api/nothing", b""), ("PUT", "/api/scenes", b"")):
                with self.subTest(headers=headers, method=method, path=path):
                    response, answer = self.ask(served, method, path, body, headers)
                    self.assertRefused(response, answer, 401, "token required")
        self.assertFalse((self.root / "results").exists() and any((self.root / "results").iterdir()))

    def test_api_with_the_token(self):
        served = self.serve(TOKEN)
        headers = {"X-Vitrall-Token": TOKEN}
        response, body = self.ask(served, "GET", "/api/scenes", headers=headers)
        self.assertEqual(response.status, 200)
        self.assertEqual(json.loads(body), [{"name": "membrane", "kind": "structure"}])
        response, body = self.ask(served, "GET", "/api/scene/membrane", headers=headers)
        self.assertEqual((response.status, body), (200, b"VTRL..."))
        response, body = self.ask(served, "GET", "/api/scene/missing", headers=headers)
        self.assertEqual((response.status, json.loads(body)), (404, {"error": "no such scene"}))
        response, body = self.ask(served, "POST", "/api/report/r", b'{"ok": true}', headers)
        self.assertEqual(response.status, 200)
        self.assertEqual(json.loads((self.root / "results" / "r.json").read_text()), {"ok": True})
        response, body = self.ask(served, "POST", "/api/report/r", b'{"ok": true}',
                                  headers | {"Origin": f"http://127.0.0.1:{served.server_address[1]}"})
        self.assertEqual(response.status, 200)

    def test_page_and_static_files_are_free(self):
        served = self.serve(TOKEN)
        for path, kind in (("/", "text/html; charset=utf-8"), ("/index.html", "text/html; charset=utf-8"),
                           ("/app.js", "text/javascript; charset=utf-8"), ("/style.css", "text/css; charset=utf-8"),
                           ("/?check=check", "text/html; charset=utf-8")):
            with self.subTest(path=path):
                response, body = self.ask(served, "GET", path)
                self.assertEqual(response.status, 200)
                self.assertEqual(response.getheader("Content-Type"), kind)
        response, body = self.ask(served, "GET", "/missing")
        self.assertEqual((response.status, json.loads(body)), (404, {"error": "not found"}))
        response, body = self.ask(served, "GET", "/api")  # not under /api/: a missing file, as today
        self.assertEqual((response.status, json.loads(body)), (404, {"error": "not found"}))

    def test_without_a_token_nothing_is_checked(self):
        served = self.serve(None)
        response, body = self.ask(served, "GET", "/api/scenes")
        self.assertEqual(response.status, 200)
        response, body = self.ask(served, "GET", "/api/scenes", headers={"X-Vitrall-Token": "anything"})
        self.assertEqual(response.status, 200)
        response, body = self.ask(served, "POST", "/api/report/r", b"{}")
        self.assertEqual(response.status, 200)
        self.assertIsNone(response.getheader("Connection"))

    def test_origin_rule(self):
        for token in (TOKEN, None):
            served = self.serve(token)
            port = served.server_address[1]
            headers = {"X-Vitrall-Token": token} if token else {}
            for origin, host, status in ((None, f"localhost:{port}", 200),
                                         (f"http://localhost:{port}", f"localhost:{port}", 200),
                                         (f"http://127.0.0.1:{port}", f"127.0.0.1:{port}", 200),
                                         (f"http://evil.example:{port}", f"localhost:{port}", 403),
                                         (f"http://localhost:{port + 1}", f"localhost:{port}", 403),
                                         (f"https://localhost:{port}", f"localhost:{port}", 403),
                                         (f"http://localhost:{port}/", f"localhost:{port}", 403),
                                         ("null", f"localhost:{port}", 403),
                                         ("", f"localhost:{port}", 403)):
                with self.subTest(token=token, origin=origin, host=host):
                    conn, _ = self.connect(served)
                    conn.putrequest("POST", "/api/report/r", skip_host=True)
                    conn.putheader("Host", host)
                    if origin is not None:
                        conn.putheader("Origin", origin)
                    for key, value in headers.items():
                        conn.putheader(key, value)
                    conn.putheader("Content-Length", "2")
                    conn.endheaders(b"{}")
                    response = conn.getresponse()
                    body = response.read()
                    if status == 200:
                        self.assertEqual(response.status, 200, body)
                    else:
                        self.assertRefused(response, body, 403, "cross-origin request")
            # A GET is never checked for its Origin.
            response, body = self.ask(served, "GET", "/api/scenes",
                                      headers=headers | {"Origin": "http://evil.example"})
            self.assertEqual(response.status, 200)

    def test_post_without_host_but_with_origin_is_refused(self):
        served = self.serve(None)
        conn, _ = self.connect(served)
        conn.putrequest("POST", "/api/report/r", skip_host=True)
        conn.putheader("Origin", f"http://localhost:{served.server_address[1]}")
        conn.putheader("Content-Length", "2")
        conn.endheaders(b"{}")
        response = conn.getresponse()
        self.assertRefused(response, response.read(), 403, "cross-origin request")

    def test_refused_post_closes_its_connection_with_its_body_unread(self):
        served = self.serve(TOKEN)
        port = served.server_address[1]
        # The body, if it were read as the next request, would be a valid request for /api/scenes.
        smuggled = f"GET /api/scenes HTTP/1.1\r\nHost: localhost:{port}\r\nX-Vitrall-Token: {TOKEN}\r\n\r\n".encode()
        for headers, status in (({}, 401), ({"X-Vitrall-Token": "wrong"}, 401),
                                ({"X-Vitrall-Token": TOKEN, "Origin": "http://evil.example"}, 403)):
            with self.subTest(headers=headers):
                conn, raw = self.connect(served)
                conn.request("POST", "/api/report/r", body=smuggled, headers=headers)
                response = conn.getresponse()
                response.read()
                self.assertEqual(response.status, status)
                self.assertEqual(response.getheader("Connection"), "close")
                self.assertTrue(response.will_close)
                self.assertTrue(closed_by_server(raw))
        self.assertFalse((self.root / "results").exists() and any((self.root / "results").iterdir()))

    def test_refused_get_closes_its_connection(self):
        served = self.serve(TOKEN)
        conn, raw = self.connect(served)
        conn.request("GET", "/api/scenes")
        response = conn.getresponse()
        response.read()
        self.assertEqual(response.status, 401)
        self.assertTrue(response.will_close)
        self.assertTrue(closed_by_server(raw))

    def test_accepted_requests_keep_their_connection(self):
        served = self.serve(TOKEN)
        conn, _ = self.connect(served)
        sock = conn.sock
        headers = {"X-Vitrall-Token": TOKEN}
        for method, path, body in (("GET", "/api/scenes", None), ("POST", "/api/report/r", b"{}"),
                                   ("GET", "/app.js", None), ("GET", "/api/scene/membrane", None)):
            conn.request(method, path, body=body, headers=headers)
            response = conn.getresponse()
            response.read()
            self.assertEqual(response.status, 200, path)
            self.assertFalse(response.will_close)
        self.assertIs(conn.sock, sock)


if __name__ == "__main__":
    unittest.main()
