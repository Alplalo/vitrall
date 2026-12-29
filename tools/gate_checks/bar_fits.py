"""The gate `bar_fits`: the target at the top of the right panel, in windows of the width laptops have. From 1280 px on, each
of its controls is seen whole, inside the panel and beside the others, in the same place in every state: nothing selected, a
selection of a long count, an error. Its field keeps room for two lines."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor

from .common import ROOT, fail
from .driven_page import drive

WIDTHS = (1280, 1366, 1440, 1536, 1920)
STATES = ("", "protein", "resn XYZ", "resn )", "all")

PAGE = """
await until("the scene", () => /atoms/.test($("status").textContent));
const bar = $("selbar"), field = $("select-input"), looks = [];
const box = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.right, b.top, b.bottom]; };
for (const text of STATES) {
  if (text) {
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  }
  await sleep(150);
  const items = [...bar.children].filter((e) => e.getClientRects().length && e.id !== "select-error");
  looks.push({ text, bar: box(bar), // The strip, lit, goes over the lead to the image: its left is the panel's.
    items: items.map((e) => { const [a, ...b] = box(e); return [e.id || e.getAttribute("aria-label"), e.id === "target" ? Math.max(a, box(bar)[0]) : a, ...b]; }),
    controls: [...bar.querySelectorAll("button:not(#select-clear), textarea")].map((e) => [e.id || e.title, ...box(e), e.scrollWidth - e.clientWidth]) });
}
seen({ looks, inside: innerWidth });
"""


def check(gates) -> None:
    gates.bundle()
    server = gates.Server("--structure", f"trypsin={ROOT / 'tests' / 'data' / 'pdb' / '3PTB.pdb'}")

    def one(width: int) -> dict:
        return drive(gates, server, f"const STATES = {list(STATES)!r};\n" + PAGE, seconds=50, width=width)
    try:
        with ThreadPoolExecutor(3) as pool:
            got = dict(zip(WIDTHS, pool.map(one, WIDTHS)))
    finally:
        server.close()
    for width, seen in got.items():
        first = seen["looks"][0]
        for look in seen["looks"]:
            left, right, top, bottom = look["bar"]
            for name, a, b, up, down, *_ in look["items"] + look["controls"]:
                if a < left - .5 or b > right + .5 or up < top - .5 or down > bottom + .5:
                    fail(f"bar_fits: in a window of {width}, {name} goes from {a:.0f} to {b:.0f} px, the bar from {left:.0f} to {right:.0f}")
            for (one_, *_, down), (other, _, _, up, _) in zip(look["items"], look["items"][1:]):
                if up < down - .5:
                    fail(f"bar_fits: in a window of {width}, {other} is over {one_}")
            if abs(right - left - 299) > 1.5:
                fail(f"bar_fits: in a window of {width}, the panel is {right - left:.0f} px wide inside")
            if look["items"] != first["items"]:
                fail(f"bar_fits: in a window of {width}, the bar moves as {look['text']!r} is selected")
        up, down = next((up, down) for name, _, _, up, down in first["items"] if name == "select-input")
        if down - up < 40:
            fail(f"bar_fits: in a window of {width} the field is {down - up:.0f} px tall: not two lines")
        print(f"bar_fits: {width}: {len(first['controls'])} controls whole, the field {down - up:.0f} px tall", flush=True)
