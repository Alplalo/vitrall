"""Two `vitrall check` reports compared, timings aside: a refactor must leave the report as it was."""
from __future__ import annotations

import re

# Report keys that hold timings. `played` counts the frames drawn while the trajectory played for a set time.
TIMING_KEYS = {"fps", "ms", "played"}


def report_differences(want, got, ignore=(), path: str = "") -> list[str]:
    """Where two reports differ, timings aside: keys in TIMING_KEYS or ending in _ms, 'N ms' inside texts, the
    gate's temporary folder's name inside texts, and the top-level keys in ignore. Floats compare to 1e-6 relative."""
    if isinstance(want, str) and isinstance(got, str):
        want, got = (re.sub(r"\d+(\.\d+)? ms\b", "N ms", s) for s in (want, got))
        # A gate's own temporary folder (where `png` saves during the check) is named anew on every run.
        want, got = (re.sub(r"vitrall-gate-[A-Za-z0-9_]+", "vitrall-gate-X", s) for s in (want, got))
    if isinstance(want, dict) and isinstance(got, dict):
        out = []
        for k in sorted(set(want) | set(got), key=str):
            if k in TIMING_KEYS or k.endswith("_ms") or (not path and k in ignore):
                continue
            if k not in want or k not in got:
                out.append(f"{path}.{k} is {'new' if k not in want else 'missing'}")
            else:
                out += report_differences(want[k], got[k], path=f"{path}.{k}")
        return out
    if isinstance(want, list) and isinstance(got, list):
        if len(want) != len(got):
            return [f"{path} has {len(got)} items, expected {len(want)}"]
        return [d for i, (a, b) in enumerate(zip(want, got)) for d in report_differences(a, b, path=f"{path}[{i}]")]
    if isinstance(want, float) and isinstance(got, float):
        return [] if abs(want - got) <= 1e-6 * max(1.0, abs(want), abs(got)) else [f"{path}: {got} vs {want}"]
    return [] if want == got else [f"{path}: {str(got)[:80]} vs {str(want)[:80]}"]
