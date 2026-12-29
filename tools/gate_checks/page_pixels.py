"""The page as it is seen: a headless browser on it, spoken to by its own debugging port (Chromium's), with nothing but
the standard library. A Page runs a script in the page, says it is of another platform or size, and gives its picture."""
from __future__ import annotations

import base64
import contextlib
import json
import os
import socket
import struct
import tempfile
import time
import urllib.request
from pathlib import Path

from .common import fail, read_png
from .driven_page import headless

SCALE = 2  # the picture's pixels for one of the page's
HELPERS = r"""
const $ = (id) => document.getElementById(id), sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const until = async (what, test, seconds = 40) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(50)) { const got = test(); if (got) return got; }
  throw new Error(`no ${what} within ${seconds} s; the status line says ${JSON.stringify($("status")?.textContent)}`);
};
const box = (el) => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; };
const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";
/** A command typed in the console, and its answer. */
const enter = async (line) => {
  const input = $("console-input"), log = $("console-log"), n = log.childElementCount;
  input.value = line; input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  return until(`answer to ${line}`, () => { const last = log.lastElementChild; return log.childElementCount > n && !last.className.includes("console-command") && last.textContent; });
};
/** The letters of an element that are seen: none out of a box that cuts them, nor under its ellipsis (…, in their place). */
const seenText = (el) => {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange();
  let text = "";
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    let left = -Infinity, right = Infinity, cut = false;
    for (let at = node.parentElement; at; at = at === el ? null : at.parentElement) {
      const style = getComputedStyle(at), b = at.getBoundingClientRect();
      if (style.overflowX === "visible") continue;
      const short = style.textOverflow === "ellipsis" && at.scrollWidth > at.clientWidth;
      left = Math.max(left, b.left); right = Math.min(right, b.right - (short ? 7 : 0));
    }
    for (let k = 0; k < node.data.length; k++) {
      range.setStart(node, k); range.setEnd(node, k + 1);
      const b = range.getBoundingClientRect();
      if (b.left >= left - .6 && b.right <= right + .6) text += node.data[k]; else if (!cut) { cut = true; text += "…"; }
    }
  }
  return text;
};
"""


class Page:
    """A tab, by its debugging socket."""

    def __init__(self, port: int):
        for end in iter(lambda start=time.monotonic(): time.monotonic() - start < 30, False):
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/json", timeout=5) as answer:
                    tab = next(t for t in json.load(answer) if t["type"] == "page")
                break
            except (OSError, StopIteration):
                time.sleep(.1)
        else:
            fail("the browser does not answer at its debugging port")
        path = tab["webSocketDebuggerUrl"].split("/", 3)[3]
        self._socket, self._id, self._got = socket.create_connection(("127.0.0.1", port), timeout=90), 0, b""
        key = base64.b64encode(os.urandom(16)).decode()
        self._socket.sendall(f"GET /{path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                             f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n".encode())
        while b"\r\n\r\n" not in self._got:
            self._got += self._socket.recv(4096)
        head, self._got = self._got.split(b"\r\n\r\n", 1)
        if b" 101 " not in head.split(b"\r\n")[0]:
            fail(f"the browser's debugging port refused: {head[:200]!r}")
        self.call("Page.enable")

    def _take(self, size: int) -> bytes:
        parts, have = [self._got], len(self._got)
        while have < size:
            parts.append(self._socket.recv(1 << 20))
            if not parts[-1]:
                fail("the browser closed its debugging port")
            have += len(parts[-1])
        whole = b"".join(parts)
        self._got = whole[size:]
        return whole[:size]

    def _message(self) -> dict:
        data = b""
        while True:
            first, second = self._take(2)
            size = second & 127
            size = struct.unpack(">H", self._take(2))[0] if size == 126 else struct.unpack(">Q", self._take(8))[0] if size == 127 else size
            part = self._take(size)
            if first & 15 < 3:
                data += part
                if first & 128:
                    return json.loads(data)

    def call(self, method: str, **params) -> dict:
        self._id += 1
        data, mask = json.dumps({"id": self._id, "method": method, "params": params}).encode(), os.urandom(4)
        size = struct.pack(">BB", 129, 128 | len(data)) if len(data) < 126 else struct.pack(">BBH", 129, 254, len(data)) \
            if len(data) < 65536 else struct.pack(">BBQ", 129, 255, len(data))
        self._socket.sendall(size + mask + bytes(b ^ mask[k % 4] for k, b in enumerate(data)))
        while (said := self._message()).get("id") != self._id:
            pass
        if "error" in said:
            fail(f"{method}: {said['error']}")
        return said["result"]

    def size(self, width: int, height: int) -> None:
        self.call("Emulation.setDeviceMetricsOverride", width=width, height=height, deviceScaleFactor=SCALE, mobile=False)

    def platform(self, name: str) -> None:
        agent = self.call("Runtime.evaluate", expression="navigator.userAgent")["result"]["value"]
        self.call("Emulation.setUserAgentOverride", userAgent=agent.replace("HeadlessChrome", "Chrome"), platform=name)

    def run(self, script: str):
        """What the script, the body of an async function, returns in the page."""
        said = self.call("Runtime.evaluate", expression=f"(async () => {{ {HELPERS}\n{script}\n}})()", awaitPromise=True, returnByValue=True)
        if "exceptionDetails" in said:
            wrong = said["exceptionDetails"]
            fail(f"in the page: {wrong.get('exception', {}).get('description') or wrong['text']}")
        return said["result"].get("value")

    def picture(self):
        """The page's pixels as float (height, width, 3), SCALE for each of the page's."""
        data = base64.b64decode(self.call("Page.captureScreenshot", format="png")["data"])
        with tempfile.TemporaryDirectory() as folder:
            (path := Path(folder) / "page.png").write_bytes(data)
            return read_png(path)[:, :, :3].astype(float)


@contextlib.contextmanager
def opened(gates, server, width: int, height: int, platform: str | None = None):
    """The view of `server` in a window of that size, on that platform, once its page is up."""
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
    with headless(gates, "about:blank", (f"--remote-debugging-port={port}",)):
        page = Page(port)
        page.size(width, height)
        if platform:
            page.platform(platform)
        page.call("Page.navigate", url=server.url + "/" + (f"#token={server.token}" if server.token else ""))
        time.sleep(.3)
        page.run('await until("page", () => document.readyState === "complete" && $("status") && !/^starting/i.test($("status").textContent)); '
                 'await document.fonts.ready;')
        yield page
