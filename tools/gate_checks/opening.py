"""Report key: opening (a structure opens as cartoon, by chain or by secondary structure). The
check's first scene, a structure opened for the first time, records the representation and scheme it opened with and
how many polymer chains it has, before the scenario types `scheme element` and `style spacefill` for its own steps:
cartoon, in the chain scheme with more than one polymer chain, else in the ss scheme."""
from __future__ import annotations

from .common import fail

NEEDS: frozenset[str] = frozenset()


def check(report: dict, flags: frozenset[str]) -> None:
    opening = report.get("opening")
    if not isinstance(opening, dict):
        fail(f"no opening in the report: {opening!r}")
    if opening.get("style") != "cartoon":
        fail(f"the first scene opened as {opening.get('style')!r}, not cartoon")
    chains = opening.get("polymer_chains")
    if not isinstance(chains, int) or isinstance(chains, bool) or chains < 0:
        fail(f"the opening's polymer_chains is {chains!r}, not a count")
    expected = "chain" if chains > 1 else "ss"
    if opening.get("color") != expected:
        fail(f"the first scene ({chains} polymer chains) opened in the {opening.get('color')!r} scheme, not {expected}")
