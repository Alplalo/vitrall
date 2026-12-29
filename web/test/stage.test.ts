import assert from "node:assert/strict";
import { test } from "node:test";
import { Stage } from "../src/session/stage.ts";

/** A promise settled from outside. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A stage counting its redraws, with a log of its export events (whether the export is available at each). */
function logged() {
  const host = { redraws: 0, redraw: () => void host.redraws++ };
  const stage = new Stage(host);
  const exports: boolean[] = [];
  stage.on("export", () => exports.push(stage.exportable));
  return { stage, host, exports };
}

test("a new stage has nothing queued, captured, refreshed, installing, incoming or presented", () => {
  const { stage } = logged();
  assert.equal(stage.capturing, null);
  assert.equal(stage.refreshing, null);
  assert.equal(stage.installing, false);
  assert.equal(stage.incoming, null);
  assert.equal(stage.presented, "");
  assert.equal(stage.exportable, true);
  assert.equal(stage.present(), false);
});

test("the queue runs its work one at a time in order, and goes on after a failure", async () => {
  const { stage } = logged();
  const log: string[] = [];
  const first = deferred<string>();
  const a = stage.enqueue(async () => {
    log.push("a starts");
    const value = await first.promise;
    log.push("a ends");
    return value;
  });
  const b = stage.enqueue(async () => {
    log.push("b");
    throw new Error("b failed");
  });
  const c = stage.enqueue(async () => {
    log.push("c");
    return 3;
  });
  await tick();
  assert.deepEqual(log, ["a starts"]); // b and c wait for a
  first.resolve("A");
  assert.equal(await a, "A");
  await assert.rejects(b, /b failed/);
  assert.equal(await c, 3);
  assert.deepEqual(log, ["a starts", "a ends", "b", "c"]);
  // Work queued once the queue is empty runs too.
  assert.equal(await stage.enqueue(async () => "d"), "d");
});

test("quiet() waits while an export or a refresh is in progress", async () => {
  const { stage } = logged();
  await stage.quiet(); // nothing in progress
  const exporting = deferred<string>();
  const capture = stage.capture(exporting.promise);
  assert.equal(stage.capturing, exporting.promise);
  let quiet = false;
  const waiting = stage.quiet().then(() => {
    quiet = true;
  });
  await tick();
  assert.equal(quiet, false);
  // The export ends while a refresh starts: quiet() waits for both.
  const refreshing = deferred<string>();
  const refresh = stage.refresh(refreshing.promise);
  assert.equal(stage.refreshing, refreshing.promise);
  exporting.resolve("png");
  assert.equal(await capture, "png");
  assert.equal(stage.capturing, null);
  await tick();
  assert.equal(quiet, false);
  // A failed refresh ends it all the same.
  refreshing.reject(new Error("refresh failed"));
  await assert.rejects(refresh, /refresh failed/);
  assert.equal(stage.refreshing, null);
  await waiting;
  assert.equal(quiet, true);
});

test("quiet(then) runs then at once when nothing is in progress, and returns its outcome", async () => {
  const { stage } = logged();
  let ran = false;
  const quiet = stage.quiet(() => {
    ran = true;
    return 7;
  });
  assert.equal(ran, true); // before quiet() returned
  assert.equal(await quiet, 7);
  await assert.rejects(stage.quiet(() => {
    throw new Error("superseded");
  }), /superseded/);
});

test("an install waiting behind a refresh goes before a second refresh waiting behind the same one", async () => {
  const { stage } = logged();
  const log: string[] = [];
  /** What main.ts's refreshOrbital does: one at a time, and none while a scene is being installed. */
  const refreshOrbital = async (name: string, job: Promise<void>) => {
    while (stage.refreshing) await stage.refreshing.catch(() => undefined);
    if (stage.installing) return log.push(`${name} skipped`);
    log.push(`${name} starts`);
    await stage.refresh(job);
  };
  const first = deferred();
  const refreshing = refreshOrbital("first", first.promise);
  // An opening reaches its install while the first refresh runs; then a second refresh is asked for.
  const work = stage.enqueue(() => stage.quiet(() => {
    log.push("install");
    stage.install("molecule");
  }));
  await tick();
  const second = refreshOrbital("second", Promise.resolve());
  await tick();
  assert.deepEqual(log, ["first starts"]);
  first.resolve();
  await Promise.all([refreshing, work, second]);
  assert.deepEqual(log, ["first starts", "install", "second skipped"]);
  assert.equal(stage.refreshing, null);
  assert.equal(stage.incoming?.ready, true);
});

test("capture and refresh clear what they hold only if it is still their job", async () => {
  const { stage } = logged();
  const one = deferred(), two = deferred();
  const first = stage.refresh(one.promise);
  const second = stage.refresh(two.promise);
  one.resolve();
  await first;
  assert.equal(stage.refreshing, two.promise);
  two.resolve();
  await second;
  assert.equal(stage.refreshing, null);
  const three = deferred(), four = deferred();
  const third = stage.capture(three.promise);
  const fourth = stage.capture(four.promise);
  three.resolve();
  await third;
  assert.equal(stage.capturing, four.promise);
  four.resolve();
  await fourth;
  assert.equal(stage.capturing, null);
});

test("a scene installed is presented only once the work installing it ended, then calls drawn", async () => {
  const { stage, host } = logged();
  let drawn = 0;
  const installed = deferred();
  const work = stage.enqueue(async () => {
    stage.install("membrane", () => drawn++);
    await installed.promise;
  });
  await tick();
  assert.equal(stage.installing, true);
  assert.equal(stage.incoming?.name, "membrane");
  assert.equal(stage.incoming?.ready, false);
  assert.equal(stage.present(), false); // not ready: nothing happens
  assert.equal(stage.incoming?.name, "membrane");
  assert.equal(stage.presented, "");
  assert.equal(drawn, 0);
  assert.equal(host.redraws, 0);
  installed.resolve();
  await work;
  assert.equal(stage.installing, false);
  assert.equal(stage.incoming?.ready, true);
  assert.equal(host.redraws, 1);
  assert.equal(stage.present(), true);
  assert.equal(stage.presented, "membrane");
  assert.equal(stage.incoming, null);
  assert.equal(drawn, 1);
  assert.equal(stage.present(), false); // presented once
  assert.equal(drawn, 1);
  // Work that installs nothing neither redraws nor makes anything ready.
  await stage.enqueue(async () => undefined);
  assert.equal(host.redraws, 1);
});

test("a failed work that installed its scene still makes it ready", async () => {
  const { stage, host } = logged();
  await assert.rejects(stage.enqueue(async () => {
    stage.install("poses");
    throw new Error("failed after install");
  }), /failed after install/);
  assert.equal(stage.installing, false);
  assert.equal(stage.incoming?.ready, true);
  assert.equal(host.redraws, 1);
  assert.equal(stage.present(), true);
  assert.equal(stage.presented, "poses");
});

test("whenDrawn replaces what a scene installed and not yet drawn calls as it is presented", async () => {
  const { stage } = logged();
  const calls: string[] = [];
  const call = (name: string) => () => {
    calls.push(name);
  };
  assert.equal(stage.whenDrawn(call("none")), false); // nothing incoming
  await stage.enqueue(async () => stage.install("pose 2", call("first")));
  assert.equal(stage.whenDrawn(call("second")), true);
  assert.equal(calls.join(), "");
  assert.equal(stage.present(), true);
  assert.equal(calls.join(), "second");
  assert.equal(stage.whenDrawn(call("late")), false); // drawn already
  assert.equal(calls.join(), "second");
});

test("the export becomes unavailable on each install and available again as the scene is presented", async () => {
  const { stage, exports } = logged();
  await stage.enqueue(async () => {
    stage.install("first");
    assert.equal(stage.exportable, false);
    stage.install("second"); // emitted on every install
  });
  assert.deepEqual(exports, [false, false]);
  assert.equal(stage.exportable, false);
  stage.present();
  assert.deepEqual(exports, [false, false, true]);
  assert.equal(stage.exportable, true);
  assert.equal(stage.presented, "second");
  stage.present(); // nothing to present: no event
  assert.deepEqual(exports, [false, false, true]);
  // Unsubscribed, a listener hears nothing more.
  const heard: boolean[] = [];
  const off = stage.on("export", () => heard.push(stage.exportable));
  stage.install("third");
  off();
  stage.install("fourth");
  assert.deepEqual(heard, [false]);
  assert.deepEqual(exports, [false, false, true, false, false]);
});
