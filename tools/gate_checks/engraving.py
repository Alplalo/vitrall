"""Gate engraving: a fourth look, Engraving, as an old scientific plate: ink hatching whose density follows
the light, on paper, the colours a light hand-laid wash. Driven by `vitrall cmd` on trypsin (cartoon, the ligand in
licorice), figures at 1200 × 900 of one view:
- `look engraving` answers `look · engraving`;
- hatching: in the drawn region's high-passed luminance, the radial power spectrum has a peak at least 4 times the
  power around it (Studio, Illustration and Swift give at most 1.6: no lines), its period at 1200 × 900 from 2.5 to 9
  px (lines a reader sees, not a grey);
- the ink follows the light: with everything one grey (`color #b0b0b0, all`), over the drawn pixels 3 px inside the
  silhouette, the share of ink (luminance under 0.4) in the third Studio draws darkest is from 0.2 to 0.9 and at least
  0.2 above its share in the third Studio draws lightest;
- the lines scale with the figure: the peak's period at 1600 × 1200 is 1.6 to 2.4 times that at 800 × 600, so a figure
  looks the same whatever its pixels (a print at 600 dpi as the view);
- the colours stay, as a wash: with the protein blue (`color #3060d0, protein`), the paper between the lines over the
  protein (drawn, luminance above 0.5) is blue (mean B − R at least 20);
- the background is the look's paper, warm (corners' luminance at least 0.85, R − B at least 6), and the background
  modifier still sets it (`background #ffffff`: corners white within 2; `background look` gives the paper back)."""
from __future__ import annotations

from pathlib import Path

from .common import fail

PROMINENCE, NONE_ABOVE = 4.0, 1.6
PERIOD = (2.5, 9.0)
SCALE = (1.6, 2.4)


def _lum(image):
    import numpy as np

    return image[..., :3].astype(float) @ np.array([0.2126, 0.7152, 0.0722]) / 255


def _box_mean(image, k: int):
    import numpy as np

    pad = k // 2
    c = np.pad(np.pad(image, pad, mode="edge").cumsum(0).cumsum(1), ((1, 0), (1, 0)))
    h, w = image.shape
    return (c[k:k + h, k:k + w] - c[:h, k:k + w] - c[k:k + h, :w] + c[:h, :w]) / (k * k)


def hatch_spectrum(luminance, drawn) -> tuple[float, float]:
    """The drawn region's strongest line period in pixels (2 to 40) and its prominence: the radial power of its
    high-passed luminance at the peak over the median power a little below and above it."""
    import numpy as np

    ys, xs = np.nonzero(drawn)
    crop = luminance[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    mask = drawn[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    n = 1 << int(np.ceil(np.log2(max(crop.shape))))
    padded = np.zeros((n, n))
    padded[:crop.shape[0], :crop.shape[1]] = (crop - _box_mean(crop, 9)) * mask
    power = np.abs(np.fft.fftshift(np.fft.fft2(padded))) ** 2
    yy, xx = np.indices(power.shape) - n // 2
    r = np.hypot(yy, xx).astype(int).ravel()
    radial = np.bincount(r, power.ravel()) / np.maximum(np.bincount(r), 1)
    low, high = max(3, n // 40), n // 2
    k = int(np.argmax(radial[low:high])) + low
    around = np.concatenate([radial[max(low, k - 12):max(low, k - 4)], radial[k + 5:k + 13]])
    return n / k, float(radial[k] / max(float(np.median(around)), 1e-12))


def _erode(mask, steps: int):
    import numpy as np

    out = mask.copy()
    for _ in range(steps):
        p = np.pad(out, 1, constant_values=False)
        out = out & p[:-2, 1:-1] & p[2:, 1:-1] & p[1:-1, :-2] & p[1:-1, 2:]
    return out


def check(gates) -> None:
    import numpy as np

    from .common import read_png

    with gates.served_view([("tryp", gates.PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        _run, cmd, _refused, _rules = gates.view_driver(vitrall)
        until("the trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))

        def figure(name: str, width: int = 1200, height: int = 900):
            said = cmd(f"png {name} {width} {height}")
            return read_png(Path(said.split(" · saved ", 1)[1]))

        cmd("draw licorice, resn BEN")
        said = cmd("look engraving")
        if said != "look · engraving":
            fail(f"engraving: `look engraving` said {said!r}, expected 'look · engraving'")
        cmd("color #b0b0b0, all")
        cmd("look studio")
        studio = _lum(figure("grey-studio"))
        cmd("look engraving")
        plate = figure("grey-engraving")
        ink = _lum(plate)
        drawn = studio < 0.97
        period, prominence = hatch_spectrum(ink, drawn)
        if prominence < PROMINENCE:
            fail(f"engraving: no hatching: the spectrum's peak is {prominence:.1f} times the power around it (at "
                 f"least {PROMINENCE}; the other looks give at most {NONE_ABOVE})")
        if not PERIOD[0] <= period <= PERIOD[1]:
            fail(f"engraving: the lines are {period:.1f} px apart at 1200 × 900 (from {PERIOD[0]} to {PERIOD[1]})")
        inner = _erode(drawn, 3)
        shade = studio[inner]
        dark, light = shade <= np.quantile(shade, 1 / 3), shade >= np.quantile(shade, 2 / 3)
        inked = ink[inner] < 0.4
        in_dark, in_light = float(inked[dark].mean()), float(inked[light].mean())
        if not 0.2 <= in_dark <= 0.9 or in_dark - in_light < 0.2:
            fail(f"engraving: the ink does not follow the light: {in_dark:.2f} of the darkest third is ink, "
                 f"{in_light:.2f} of the lightest (the first from 0.2 to 0.9, at least 0.2 above the second)")
        corner = plate[:8, :8, :3].reshape(-1, 3).astype(float).mean(0)
        if _lum(corner[None, None, :])[0, 0] < 0.85 or corner[0] - corner[2] < 6:
            fail(f"engraving: the background {corner.round(1)} is not a warm paper (luminance at least 0.85, "
                 "R − B at least 6)")

        small = _lum(figure("small", 800, 600))
        big = _lum(figure("big", 1600, 1200))
        p_small, _ = hatch_spectrum(small, small < 0.9)
        p_big, _ = hatch_spectrum(big, big < 0.9)
        if not SCALE[0] <= p_big / p_small <= SCALE[1]:
            fail(f"engraving: the lines do not scale with the figure: {p_small:.1f} px apart at 800 × 600, "
                 f"{p_big:.1f} at 1600 × 1200 (the ratio from {SCALE[0]} to {SCALE[1]})")

        cmd("color #3060d0, protein")
        washed = figure("wash")
        cmd("look studio")
        protein = _lum(figure("wash-studio")) < 0.97
        cmd("look engraving")
        paper = protein & (_lum(washed) > 0.5)
        blue = float((washed[..., 2].astype(float) - washed[..., 0].astype(float))[paper].mean())
        if blue < 20:
            fail(f"engraving: the protein's wash is not blue: mean B − R {blue:.1f} on the paper between its lines "
                 "(at least 20)")

        cmd("background #ffffff")
        white = figure("white")[:8, :8, :3].astype(int)
        if np.abs(white - 255).max() > 2:
            fail(f"engraving: `background #ffffff` leaves the corners {white.reshape(-1, 3).mean(0).round(1)}")
        cmd("background look")
        back = figure("paper")[:8, :8, :3].reshape(-1, 3).astype(float).mean(0)
        if np.abs(back - corner).max() > 3:
            fail(f"engraving: `background look` gives {back.round(1)}, not the paper {corner.round(1)}")
    print(f"engraving: hatching {prominence:.1f} times the power around it, lines {period:.1f} px apart; ink "
          f"{in_dark:.2f} in the dark third, {in_light:.2f} in the light; {p_small:.1f} → {p_big:.1f} px from 800 to "
          f"1600 wide; the wash B − R {blue:.1f}; paper {corner.round(0)}, white and back")
