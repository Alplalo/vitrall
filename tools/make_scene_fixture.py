"""Write tests/data/tiny.vtrl, the scene both test suites share, with this checkout's encoder.

The Python tests check that it is current, and the view's tests decode it. Run it after changing
the scene format:

    python tools/make_scene_fixture.py

It imports this checkout's src/ (not an installed vitrall), and writes nothing when the file is
already current, so it can also run as a gate.
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "tests")]

from vitrall import scene  # noqa: E402
import test_scene  # noqa: E402

if __name__ == "__main__":
    path = ROOT / "tests" / "data" / "tiny.vtrl"
    data = scene.encode(test_scene.tiny())
    if path.is_file() and path.read_bytes() == data:
        print(f"{path.relative_to(ROOT)} is current ({len(data)} bytes)")
    else:
        path.write_bytes(data)
        print(f"wrote {path.relative_to(ROOT)} ({len(data)} bytes)")
