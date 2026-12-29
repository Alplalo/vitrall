"""The view in a headless browser with a script of the gate's inside its page, to use it as a person would.

The browser asks a proxy of the gate's own, which passes everything on to `vitrall serve` as it comes, but adds the
script to the page, and can hold back, slow down or refuse the requests a gate names. The script ends with `seen(DATA)`, what it
found, or with an error, which fails the gate."""
from __future__ import annotations

import contextlib
import http.client
import http.server
import json
import subprocess
import threading
import time
import urllib.parse

from . import browsers
from .common import fail

# What every script can use: `seen` ends it; `until` waits for a true value; `drag` sends a drag event with a file.
HELPERS = """
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const seen = (data) => fetch("/__seen", { method: "POST", body: JSON.stringify(data) });
const until = async (what, test, seconds = 40) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(50)) {
    const got = test();
    if (got) return got;
  }
  throw new Error(`no ${what} within ${seconds} s; the status line says ${JSON.stringify($("status").textContent)}`);
};
const shows = (id) => { const box = $(id); return !!box && box.getClientRects().length > 0; };
const fileDrag = (name, text) => { const data = new DataTransfer(); data.items.add(new File([text], name)); return data; };
const drag = (type, dataTransfer) =>
  !$("view").dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
/** Call look(when) after each drawing of the view, in the same turn, while its canvas still holds the picture. */
const onDrawing = (look) => {
  let drawn = false;
  const texture = GPUCanvasContext.prototype.getCurrentTexture;
  GPUCanvasContext.prototype.getCurrentTexture = function () { drawn = true; return texture.call(this); };
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) => raf((time) => {
    callback(time);
    if (drawn) { drawn = false; look(performance.now()); }
  });
};
"""


# The page is read, and its scripts, the view's, run next.
PARSED = 'if (document.readyState === "loading") await new Promise((done) => ' \
         'document.addEventListener("readystatechange", done, { once: true }));\n'


class Slow:
    """A slow network for the answers of one path: `rate` bytes a second for all of them together. `asked` says of each
    request, in order, its query, when it came, the bytes sent of its answer, whether that was the whole of it, and when it ended."""

    def __init__(self, path: str, rate: float):
        self.path, self.rate, self.asked = path, rate, []
        self._free, self._lock = 0.0, threading.Lock()

    def ask(self, query: str) -> dict:
        self.asked.append(entry := {"query": query, "at": time.monotonic(), "sent": 0, "whole": False, "end": None})
        return entry

    def carry(self, size: int) -> None:
        with self._lock:
            self._free = max(self._free, time.monotonic()) + size / self.rate
            due = self._free
        time.sleep(max(0.0, due - time.monotonic()))


class _Proxy(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"  # each answer ends with its connection

    def log_message(self, *_args):
        pass

    def do_GET(self):
        self._pass_on()

    def do_POST(self):
        self._pass_on()

    def _pass_on(self):
        server = self.server
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0)) or None
        path = urllib.parse.urlsplit(self.path).path
        if path == "/__seen":
            server.seen = json.loads(body)
            self.send_response(204)
            self.end_headers()
            server.ended.set()
            return
        time.sleep(server.late.get(path, 0))
        if path in server.refused:
            self.send_error(500, "refused by the gate")
            return
        slow = server.slow if server.slow and server.slow.path == path else None
        asked = slow.ask(urllib.parse.urlsplit(self.path).query) if slow else None
        to = http.client.HTTPConnection(server.address, timeout=300)
        try:
            headers = {k: v for k, v in self.headers.items() if k.lower() not in ("host", "origin", "connection")}
            to.request(self.command, self.path, body, headers | {"Connection": "close"})
            answer = to.getresponse()
            self.send_response(answer.status)
            page = answer.read().replace(b"</head>", server.script + b"</head>", 1) if path == "/" else None
            for k, v in answer.getheaders():
                if k.lower() not in ("connection", "transfer-encoding", *(("content-length",) if page else ())):
                    self.send_header(k, v)
            self.end_headers()
            if page is not None:
                self.wfile.write(page)
            else:
                while block := answer.read1(1 << (14 if slow else 16)):  # the event stream too, as it comes
                    if slow:
                        slow.carry(len(block))
                        asked["sent"] += len(block)
                    self.wfile.write(block)
                    self.wfile.flush()
                if slow:
                    asked["end"] = time.monotonic()
                    asked["whole"] = asked["sent"] == int(answer.getheader("Content-Length") or -1)
        except (ConnectionError, TimeoutError):
            pass  # the browser left
        finally:
            to.close()


def page_script(script: str) -> bytes:
    """The element that runs the script, the body of an async function, once its page is read."""
    return (f"<script>{{{HELPERS}\n(async () => {{\n{PARSED}{script}\n}})().catch((e) => seen({{ error: String(e) }}));"
            "}</script>").encode()


@contextlib.contextmanager
def headless(gates, url: str, flags: tuple[str, ...] = ()):
    """The url in a headless browser with a profile of its own, whose name it gives; stopped and removed at the end."""
    exe = gates.browser()
    tag, profile = browsers.own_profile(exe, "driven")
    time.sleep(2)  # Windows sees a port that WSL opens a moment later
    process = subprocess.Popen([exe, "--headless=new", "--no-first-run", f"--user-data-dir={profile}",
                                "--window-size=1500,900", "--remote-debugging-port=0", *flags, url],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        yield tag
    finally:
        browsers.stop(exe, tag, profile)
        process.wait(timeout=30)


def drive(gates, server, script: str, late: dict[str, float] | None = None, refused: tuple[str, ...] = (),
          seconds: float = 90, slow: Slow | None = None, width: int | None = None, height: int = 900) -> dict:
    """Open the view of `server` (a Server of the gates' module) and run the script, the body of an async function, in
    its page once it is read, before the view's own code runs: what it gave to `seen`. `late` holds back the requests
    of a path that many seconds; those of `refused` are answered with an error; those of `slow` come slowly. The
    window is `width` wide, or 1500, and `height` high."""
    proxy = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Proxy)
    proxy.daemon_threads = True
    proxy.address = urllib.parse.urlsplit(server.url).netloc
    proxy.late, proxy.refused, proxy.seen, proxy.ended = late or {}, refused, None, threading.Event()
    proxy.slow = slow
    proxy.script = page_script(script)
    threading.Thread(target=proxy.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{proxy.server_address[1]}/" + (f"#token={server.token}" if server.token else "")
    try:
        with headless(gates, url, (f"--window-size={width or 1500},{height}",)):
            if not proxy.ended.wait(seconds):
                fail(f"the page's script did not end within {seconds:.0f} s")
    finally:
        proxy.shutdown()
        proxy.server_close()
    if "error" in proxy.seen:
        fail(f"in the page: {proxy.seen['error']}")
    return proxy.seen
