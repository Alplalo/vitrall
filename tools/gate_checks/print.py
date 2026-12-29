"""The gate `print`: figures for print, every option optional, driven by `vitrall cmd` on trypsin.

`png NAME 85mm` is 1004 px wide (85 mm at the default 300 dpi) with its pHYs chunk saying 300 dpi (11811 px per metre),
its height the view's aspect, so the figure is what the view frames; `png NAME 85mm 60mm dpi 600` is 2008×1417 at
600 dpi; `8.5cm` is `85mm`; a figure in pixels carries no pHYs unless `dpi N` is given. The framing is always the
view's, chosen by hand. `transparent` leaves the background at alpha 0 and the molecule at 255, and the figure laid
over the look's background is the opaque one (within 3 per channel on 99% of the pixels); over a dark background
too (#14171a, whose blue the GPU may round a byte away), the corners at alpha 0. Without these words a figure is what
it was: `png NAME W H` opaque, no pHYs. Past 8192 px, a dpi outside 72–2400, a length without a number, a number
alone and an unknown word (`fit` among them) are refused."""
from __future__ import annotations

import struct
import zlib
from pathlib import Path

from .common import fail, read_png

PPM_300 = 11811  # 300 dpi in pixels per metre, rounded
PPM_600 = 23622


def phys(path: Path) -> tuple[int, int, int] | None:
    """The PNG's pHYs (x, y, unit), or None; every chunk's CRC checked on the way."""
    data = path.read_bytes()
    at, found = 8, None
    while at < len(data):
        length, kind = struct.unpack(">I4s", data[at:at + 8])
        body = data[at + 8:at + 8 + length]
        (crc,) = struct.unpack(">I", data[at + 8 + length:at + 12 + length])
        if zlib.crc32(kind + body) & 0xFFFFFFFF != crc:
            fail(f"print: {path.name}: the {kind.decode(errors='replace')} chunk's CRC is wrong")
        if kind == b"pHYs":
            if length != 9:
                fail(f"print: {path.name}: a pHYs of {length} bytes")
            found = struct.unpack(">IIB", body)
        at += 12 + length
    return found


def check(gates) -> None:
    import numpy as np

    entries = gates.PDB_ENTRIES
    with gates.served_view([("tryp", entries / "3PTB.pdb")]) as (vitrall, until):
        _run, cmd, refused, _rules = gates.view_driver(vitrall)

        def saved(line: str) -> Path:
            said = cmd(line)
            if " · saved " not in said:
                fail(f"print: `{line}` said {said!r}: no ' · saved PATH' at its end")
            return Path(said.split(" · saved ", 1)[1])

        def size(path: Path) -> tuple[int, int]:
            image = read_png(path)
            return image.shape[1], image.shape[0]

        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("scheme element")

        # The defaults, unchanged: pixels, opaque, no pHYs.
        plain = saved("png print-plain 800 600")
        if size(plain) != (800, 600):
            fail(f"print: `png print-plain 800 600` saved {size(plain)}")
        if phys(plain) is not None:
            fail(f"print: a figure in pixels without `dpi` carries a pHYs {phys(plain)}")
        opaque = read_png(plain)
        if opaque.shape[2] == 4 and (opaque[:, :, 3] != 255).any():
            fail("print: `png NAME W H` is no longer opaque")
        corners = np.concatenate([opaque[:8, :8, :3].reshape(-1, 3), opaque[-8:, -8:, :3].reshape(-1, 3)])
        background = np.median(corners, axis=0)

        # Lengths and dpi.
        a = saved("png print-a 85mm")
        w, h = size(a)
        if w != 1004:
            fail(f"print: `png print-a 85mm` is {w} px wide, expected 1004 (85 mm at 300 dpi)")
        if not 0.3 * w <= h <= 1.0 * w:
            fail(f"print: `png print-a 85mm` is {w}×{h}: its height should follow the view's aspect")
        if phys(a) != (PPM_300, PPM_300, 1):
            fail(f"print: `png print-a 85mm` has pHYs {phys(a)}, expected ({PPM_300}, {PPM_300}, 1)")
        b = saved("png print-b 85mm 60mm dpi 600")
        if size(b) != (2008, 1417) or phys(b) != (PPM_600, PPM_600, 1):
            fail(f"print: `png print-b 85mm 60mm dpi 600` is {size(b)} with pHYs {phys(b)}, expected (2008, 1417) "
                 f"at ({PPM_600}, {PPM_600}, 1)")
        c = saved("png print-c 8.5cm 6cm dpi 600")
        if size(c) != (2008, 1417):
            fail(f"print: `png print-c 8.5cm 6cm dpi 600` is {size(c)}, expected 8.5 cm as 85 mm: (2008, 1417)")
        d = saved("png print-d 1200 900 dpi 300")
        if size(d) != (1200, 900) or phys(d) != (PPM_300, PPM_300, 1):
            fail(f"print: `png print-d 1200 900 dpi 300` is {size(d)} with pHYs {phys(d)}")

        # transparent: the background gone, the rest as drawn.
        clear = read_png(saved("png print-clear 800 600 transparent"))
        if clear.shape[2] != 4:
            fail("print: `transparent` saved an image without an alpha channel")
        alpha = clear[:, :, 3].astype(int)
        if alpha[:8, :8].max() > 0 or alpha[-8:, -8:].max() > 0:
            fail("print: `transparent` left the corners (background) opaque")
        if float((alpha == 255).mean()) < 0.05:
            fail(f"print: `transparent`: only {float((alpha == 255).mean()):.1%} of the pixels opaque; the molecule "
                 f"should be")
        over = (clear[:, :, :3].astype(float) * alpha[..., None] + background * (255 - alpha[..., None])) / 255
        off = np.abs(over - opaque[:, :, :3].astype(float)).max(-1)
        if float((off <= 3).mean()) < 0.99:
            fail(f"print: `transparent` laid over the look's background differs from the opaque figure by more than "
                 f"3 on {float((off > 3).mean()):.1%} of the pixels")

        cmd("background #14171a")  # a dark background whose blue (0.1) the GPU may round a byte either way
        dark = read_png(saved("png print-dark 800 600 transparent"))
        if dark.shape[2] != 4 or dark[:8, :8, 3].max() > 0 or dark[-8:, -8:, 3].max() > 0:
            fail("print: `transparent` over a dark background left the corners (background) not fully transparent")
        cmd("background look")

        # Refused.
        for line, words in (("png print-x 300mm dpi 1200", "8192"), ("png print-x 85mm dpi 10", "dpi"),
                            ("png print-x mm", ""), ("png print-x 640", ""), ("png print-x 85mm sparkle", "sparkle"),
                            ("png print-x 85mm fit", "fit")):
            refused(line, words)
    print("print: lengths and dpi (pHYs), transparent, each optional; the view's framing; the defaults as they were")
