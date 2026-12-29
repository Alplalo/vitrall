"""How fast the view is, from outside: what a person waits for in it, in a headless browser, without its code's help.

    python tools/measure.py [--gpu high|default] [--trajectory TOPOLOGY,NETCDF] [--cases CASE,...] [--out FILE]

It is no gate: a time depends on the machine, on its power plan and on what else runs. Compare two versions with runs
on the same machine, one after the other, several of each. It asks the server directly (the page is this checkout's,
with a script added), so what the network layer costs is in the times.

- opening: from the page's address to the first picture, with what the scene's request took of it.
- playback, at the speed asked for, which must be one of the menu's: `cold`, frames never asked for; `cached`, the same
  ones again, without a request; `sustained`, once the view's cache is full, so that each block is asked for and
  another let go. A trajectory that fits in the cache has no `sustained`: it says so.
- navigation: jumps of the frame slider to blocks not in the cache and to blocks in it; a burst of ten positions, as
  when it is dragged, until the last is drawn; and the view turned with the mouse.
- poses: from the click on a pose to its picture, the first time and the second.

A picture is there when the view has handed it to the GPU; `done_ms` is the time from then until the page hears that it
is done (a median), whatever waited before it included: `vitrall bench` has the GPU's own times. Memory is that of the
server (its peak) and of all the browser's processes (private bytes, the highest seen every second); the GPU's own is
not measured. Without a trajectory it makes one of the membrane, larger than the cache."""
from __future__ import annotations

import argparse
import contextlib
import json
import os
import platform
import shutil
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gates  # noqa: E402
from gate_checks.driven_page import headless, page_script  # noqa: E402

CASES = ("opening", "playback", "navigation", "poses")
CACHE = 512 * 1024 * 1024  # what the view keeps (web/src/core/frames.ts): only says which frames are cold
MADE_FRAMES = 150
GPUS = {"default": (), "high": ("--force-high-performance-gpu",), "low": ("--force-low-power-gpu",)}

# `seen` posts the report to the server itself; the adapter is the one the view asked its device of.
PAGE = """
const token = new URLSearchParams(location.hash.slice(1)).get("token") ?? "";
const post = (name, data) => fetch(`/api/report/${name}`, { method: "POST", body: JSON.stringify(data),
  headers: { "X-Vitrall-Token": token } });
try {
const out = { gpu: null, user_agent: navigator.userAgent, phases: [] };
let device = null;
const ask = GPUAdapter.prototype.requestDevice;
GPUAdapter.prototype.requestDevice = async function (...of) {
  const { vendor, architecture, description } = this.info;
  out.gpu = { vendor, architecture, description };
  return (device = await ask.apply(this, of));
};
const drawings = []; // [when, the frame's label, the pose's label, how long until it was done, a scene is open]
onDrawing((at) => {
  const drawing = [at, $("frame-label").textContent, $("pose-label").textContent, null,
    /atoms/.test($("status").textContent)];
  drawings.push(drawing);
  device?.queue.onSubmittedWorkDone().then(() => (drawing[3] = performance.now() - at));
});
const asked = [];
new PerformanceObserver((list) => asked.push(...list.getEntries())).observe({ type: "resource", buffered: true });
const requests = (from, to = Infinity) => asked.filter((r) => /\\/api\\/(frames|pose|scene)\\//.test(r.name) &&
  r.startTime >= from && r.startTime < to);
const median = (of) => of.length ? [...of].sort((a, b) => a - b)[Math.floor(of.length / 2)] : null;
/** Do something and wait for the first drawing after it of which test is true: ms. */
const drawnAfter = async (act, test, seconds = 120) => {
  const from = drawings.length, start = performance.now();
  act();
  for (const end = start + seconds * 1000; !drawings.slice(from).some(test); await new Promise(requestAnimationFrame)) {
    if (performance.now() > end) throw new Error(`no drawing within ${seconds} s`);
  }
  return drawings.slice(from).find(test)[0] - start;
};
const phase = async (name, work) => {
  const start = performance.now(), epoch = Date.now(), from = drawings.length;
  const found = await work();
  await sleep(300); // the last requests' entries
  const mine = requests(start);
  out.phases.push({ name, epoch: [epoch, Date.now()], ...found, requests: mine.length,
    megabytes: mine.reduce((sum, r) => sum + r.encodedBodySize, 0) / 1e6,
    request_ms: median(mine.map((r) => r.duration)),
    done_ms: median(drawings.slice(from).map((d) => d[3]).filter((ms) => ms !== null)) });
};
const settled = () => until("refined view", () => $("fps").textContent === "refined");
const frames = () => Number($("frame").max) + 1;
const slide = (k) => { $("frame").value = k; $("frame").dispatchEvent(new Event("input")); };
const showing = (k) => (d) => d[1].startsWith(`frame ${k + 1} /`);
const seek = (k) => drawnAfter(() => slide(k), showing(k));

/** Play from the frame shown until `count` more were: how long each stayed, and whether they came one by one. */
const play = async (count) => {
  const from = drawings.length, n = frames(), number = (d) => Number(/frame (\\d+)/.exec(d[1])[1]) - 1;
  const at = Number($("frame").value), limit = performance.now() + 60000;
  const changes = () => {
    const got = [];
    for (const d of drawings.slice(from)) if (number(d) !== (got.length ? number(got.at(-1)) : at)) got.push(d);
    return got;
  };
  $("play").click();
  while (changes().length < count && performance.now() < limit) await sleep(50);
  $("play").click();
  const got = changes().slice(0, count);
  const stays = got.slice(1).map((d, i) => d[0] - got[i][0]).sort((a, b) => a - b);
  return { asked_fps: FPS, frames: got.length, one_by_one: got.every((d, i) => number(d) === (at + 1 + i) % n),
    shown_fps: 1000 * stays.length / stays.reduce((a, b) => a + b, 0), median_ms: median(stays),
    p95_ms: stays[Math.floor(stays.length * 0.95)], longest_ms: stays.at(-1),
    late: stays.filter((ms) => ms > 1500 / FPS).length / stays.length };
};

const opening = await until("first picture", () => drawings.find((d) => d[4]), OPENING);
await settled();
const scene = requests(0).find((r) => r.name.includes("/api/scene/"));
out.opening = { picture_ms: opening[0], server_ms: scene.responseStart - scene.requestStart,
  download_ms: scene.responseEnd - scene.responseStart, megabytes: scene.encodedBodySize / 1e6,
  status: $("status").textContent };

if (CASES.includes("poses") && shows("poses-panel")) {
  for (const [scene, pause] of [["dock", 400], ["dock-again", 0]]) {
    if ($("scene").dataset.scene !== scene) {
      const from = drawings.length;
      $("scene").click();
      [...document.querySelectorAll(".menu.hung .menu-row")].find((r) => r.children[0].textContent === scene).click();
      await until("second docking", () => drawings.length > from && $("status").textContent.startsWith(scene));
      await settled();
    }
    const rows = Array.from($("pose-list").children);
    const how = pause ? `a pose every ${pause} ms` : "poses without a pause";
    for (const name of [`${how}, new`, `${how}, seen`]) {
      await phase(name, async () => {
        const ms = [];
        for (const row of [...rows.slice(1), rows[0]]) {
          const before = $("pose-label").textContent;
          ms.push(await drawnAfter(() => row.click(), (d) => d[2] !== before));
          await sleep(pause);
        }
        return { each: ms, median_ms: median(ms), longest_ms: Math.max(...ms) };
      });
    }
  }
}
if (shows("playback")) {
  const n = frames(), block = Math.max(1, Math.min(64, Math.floor(32 * 1024 * 1024 / FRAME_BYTES)));
  const kept = Math.floor(CACHE / (block * FRAME_BYTES)), blocks = Math.ceil(n / block);
  out.trajectory = { frames: n, block, blocks, blocks_kept: kept };
  if (!Array.from($("speed").options, (o) => o.value).includes(String(FPS))) throw new Error(`the menu has no ${FPS} fps`);
  $("speed").value = String(FPS);
  $("speed").dispatchEvent(new Event("change"));
  if (CASES.includes("playback")) {
    const count = Math.min(SECONDS * FPS, n - 1, Math.floor(kept * 0.8) * block);
    await phase("playback, cold", () => play(count));
    await seek(0);
    await settled();
    await phase("playback, cached", () => play(count));
  }
  /** The blocks the cache cannot hold any more or yet: all but the ones asked for or drawn last. */
  const away = () => {
    const used = new Map();
    const use = (b, at) => used.set(b, Math.max(at, used.get(b) ?? 0));
    for (const r of requests(0)) { const k = /start=(\\d+)/.exec(r.name); if (k) use(Math.floor(k[1] / block), r.startTime); }
    for (const d of drawings) { const k = /frame (\\d+)/.exec(d[1]); if (k) use(Math.floor((k[1] - 1) / block), d[0]); }
    const held = new Set([...used].sort((a, b) => b[1] - a[1]).slice(0, kept + 1).map(([b]) => b));
    return Array.from({ length: blocks }, (_, b) => b).filter((b) => !held.has(b));
  };
  const spread = (of, count) => Array.from({ length: Math.min(count, of.length) },
    (_, i) => of[Math.floor(i * of.length / Math.min(count, of.length))]);
  const last = (b) => Math.min(b * block, n - 1);
  if (CASES.includes("navigation")) {
    const far = spread(away(), 8).reverse();
    for (const name of ["slider, not in the cache", "slider, in the cache"]) {
      await phase(name, async () => {
        const ms = [];
        if (!far.length) return { not_measured: "all of it is in the cache" };
        for (const b of far) { ms.push(await seek(last(b))); await settled(); }
        return { each: ms, median_ms: median(ms), longest_ms: Math.max(...ms) };
      });
    }
    await phase("slider dragged", async () => {
      const to = spread(away(), 10).map(last);
      if (!to.length) return { not_measured: "all of it is in the cache" };
      const from = drawings.length;
      for (const k of to.slice(0, -1)) { slide(k); await sleep(30); }
      const ms = await seek(to.at(-1));
      return { positions: to.length, last_ms: ms, pictures: drawings.length - from };
    });
  }
  if (CASES.includes("playback") && blocks > kept + 1) {
    for (let b = 0; b <= kept; b++) await seek(last(b));
    await settled();
    await phase("playback, sustained", () => play(Math.min(SECONDS * FPS, 600)));
  } else if (CASES.includes("playback")) out.phases.push({ name: "playback, sustained", not_measured: "it fits in the cache" });
}
if (CASES.includes("navigation")) {
  await phase("view turned", async () => {
    const view = $("view"), box = view.getBoundingClientRect(), from = drawings.length, end = performance.now() + 3000;
    const send = (type, x) => view.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: box.y + box.height / 2,
      button: type === "pointermove" ? -1 : 0, buttons: 1, pointerId: 1, bubbles: true }));
    let x = box.x + box.width / 2;
    send("pointerdown", x);
    while (performance.now() < end) { send("pointermove", (x += 3)); await new Promise(requestAnimationFrame); }
    send("pointerup", x);
    const at = drawings.slice(from).map((d) => d[0]), gaps = at.slice(1).map((t, i) => t - at[i]).sort((a, b) => a - b);
    return { pictures: at.length, median_ms: median(gaps), p95_ms: gaps[Math.floor(gaps.length * 0.95)], longest_ms: gaps.at(-1) };
  });
}
await post("measure", out);
} catch (e) { await post("measure", { error: String(e) }); }
"""


def browser_memory(tag: str, samples: list[tuple[float, float]], done: threading.Event) -> None:
    """Every second, (when, the private megabytes of the browser's processes): one PowerShell, not one a second."""
    if not gates.browser().lower().endswith(".exe"):
        return
    script = ("while ($true) { $n = ((Get-CimInstance Win32_Process -Filter \"Name='msedge.exe' OR Name='chrome.exe'\" |"
              f" Where-Object {{ $_.CommandLine -like '*{tag}*' }}) | Measure-Object PrivatePageCount -Sum).Sum;"
              " [Console]::Out.WriteLine($n); Start-Sleep -Milliseconds 900 }")
    process = subprocess.Popen(["powershell.exe", "-NoProfile", "-Command", script], cwd="/mnt/c", text=True,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    threading.Thread(target=lambda: (done.wait(), process.kill()), daemon=True).start()
    for line in process.stdout:
        with contextlib.suppress(ValueError):
            samples.append((time.time() * 1000, float(line) / 1e6))


def peak_of_server(pid: int) -> float:
    text = Path(f"/proc/{pid}/status").read_text()
    return int(text.split("VmHWM:")[1].split()[0]) / 1000


def view(words: list[str], page: str, flags: tuple[str, ...], seconds: float) -> dict:
    """`vitrall serve` of this checkout on these entries, its page with the script added, opened once: its report."""
    folder = Path(tempfile.mkdtemp(prefix="vitrall-measure-"))
    try:
        web = folder / "web"
        shutil.copytree(gates.ROOT / "web" / "static", web / "static")
        shutil.copytree(gates.ROOT / "web" / "dist", web / "dist")
        index = web / "static" / "index.html"
        index.write_bytes(index.read_bytes().replace(b"</head>", page_script(page) + b"</head>", 1))
        run = ("import sys; from pathlib import Path; from vitrall import cli; cli.WEB = Path(sys.argv[1]); "
               "sys.exit(cli.main(sys.argv[2:]))")
        process = subprocess.Popen([sys.executable, "-B", "-c", run, str(web), "serve", *words, "--results",
                                    str(folder / "results")], cwd=gates.ROOT, env=gates.environment(), text=True,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        try:
            line = process.stdout.readline()
            if " at http://" not in line:
                gates.fail(f"vitrall serve did not start: {line}")
            report, samples, done = folder / "results" / "measure.json", [], threading.Event()
            with headless(gates, line.split(" at ", 1)[1].split()[0], flags) as tag:
                threading.Thread(target=browser_memory, args=(tag, samples, done), daemon=True).start()
                end = time.time() + seconds
                while not report.exists():
                    if process.poll() is not None or time.time() > end:
                        gates.fail(f"no measures within {seconds:.0f} s")
                    time.sleep(0.2)
                time.sleep(0.2)
                got = json.loads(report.read_text())
                done.set()
            if "error" in got:
                gates.fail(f"in the page: {got['error']}")
            for each in got["phases"]:
                if "epoch" in each:
                    start, stop = each.pop("epoch")
                    each["browser_mb"] = max((mb for at, mb in samples if start <= at <= stop + 1000), default=None)
            got["memory"] = {"server_peak_mb": peak_of_server(process.pid),
                             "browser_peak_mb": max((mb for _, mb in samples), default=None)}
            return got
        finally:
            process.terminate()
            process.wait(timeout=20)
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def show(name: str, got: dict) -> None:
    def short(value) -> str:
        return f"{value:.1f}" if isinstance(value, float) else str(value)

    print(f"\n{name}: {got['gpu']}, {got['opening'].pop('status')}")
    rows = [{"name": "opening", **got["opening"]}, *got["phases"], {"name": "memory", **got["memory"]}]
    for row in rows:
        print(f"  {row['name']:27} " + ", ".join(f"{k} {short(v)}" for k, v in row.items() if k not in ("name", "each")))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--gpu", choices=GPUS, default="high", help="the GPU asked of the browser (default: high)")
    parser.add_argument("--trajectory", help="TOPOLOGY,NETCDF to measure on, only read (default: one made)")
    parser.add_argument("--cases", default=",".join(CASES))
    parser.add_argument("--fps", type=int, default=30, help="one of the speed menu's (default: 30)")
    parser.add_argument("--seconds", type=float, default=6, help="of each playback (default: 6)")
    parser.add_argument("--timeout", type=float, default=300)
    parser.add_argument("--out", type=Path, help="the measures, as JSON")
    args = parser.parse_args()
    cases = args.cases.split(",")
    if unknown := set(cases) - set(CASES):
        parser.error(f"no case {', '.join(sorted(unknown))}: {', '.join(CASES)}")
    gates.own_import()
    gates.bundle()
    sys.path.insert(0, str(gates.ROOT / "src"))
    from vitrall.readers.netcdf import NetCDF

    git = subprocess.run(["git", "describe", "--always", "--dirty"], cwd=gates.ROOT, capture_output=True, text=True)
    result = {"version": git.stdout.strip(), "when": time.strftime("%Y-%m-%dT%H:%M:%S"), "machine": platform.node(),
              "cpus": os.cpu_count(), "asked_gpu": args.gpu, "scenes": {}}
    folder = Path(tempfile.mkdtemp(prefix="vitrall-measure-"))
    try:
        scenes = {}
        if set(cases) - {"poses"}:
            if args.trajectory:
                top, path = args.trajectory.split(",")
            else:
                top, path = gates.TOPOLOGY, gates.synthetic_trajectory(folder, MADE_FRAMES)[0]
            scenes[Path(path).stem] = (["--trajectory", f"run={top},{path}"],
                                       NetCDF.open(path).variables["coordinates"].shape[0] * 12)
        if "poses" in cases:
            dock = f"{gates.POSE_FIXTURES / '3PTB_receptor.pdbqt'},{gates.POSE_FIXTURES / 'benzamidine_vina_out.pdbqt'}"
            scenes["docking"] = (["--poses", f"dock={dock}", "--poses", f"dock-again={dock}"], 1)
        for name, (words, frame_bytes) in scenes.items():
            consts = dict(CASES=cases, FPS=args.fps, SECONDS=args.seconds, FRAME_BYTES=frame_bytes, CACHE=CACHE,
                          OPENING=args.timeout)
            page = f"const {', '.join(f'{k} = {json.dumps(v)}' for k, v in consts.items())};\n"
            page += PAGE
            result["scenes"][name] = view(words, page, GPUS[args.gpu], args.timeout)
            show(name, result["scenes"][name])
        if args.out:
            args.out.write_text(json.dumps(result, indent=1, ensure_ascii=False) + "\n")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except gates.GateFailure as e:
        sys.exit(f"measure: {e}")
