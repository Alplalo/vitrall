import assert from "node:assert/strict";
import { test } from "node:test";
import { createDrops, type DropsHost, dropText, planDrop } from "../src/app/drops.ts";
import { addRefusal, type Entry } from "../src/session/joining.ts";

const entry = (name: string, kind = "structure"): Entry => ({ name, kind });
const lyso = entry("lyso"), lig = entry("lig"), cage = entry("cage");
const md = entry("md", "trajectory"), membrane = entry("membrane", "trajectory");
const vina = entry("vina", "poses"), water = entry("water", "orbital");
const file = (name: string) => new File(["x"], name);

test("dropText says where files would go", () => {
  assert.equal(dropText([]), "Drop to open");
  assert.equal(dropText([lyso, lig]), "Drop to add beside lyso");
  assert.equal(dropText([vina]), "Drop to add beside vina");
  assert.equal(dropText([water]), "Drop to open in place of water");
});

test("planDrop adds beside what is open, whatever can be", () => {
  assert.deepEqual(planDrop([lyso], [lig]), { open: null, add: [lig], wait: [] });
  assert.deepEqual(planDrop([vina], [lig, md]), { open: null, add: [lig, md], wait: [] });
  assert.deepEqual(planDrop([lyso, md], [vina, membrane, lig]), { open: null, add: [lig], wait: [vina, membrane] });
});

test("planDrop opens the first with nothing open, an orbital open, or nothing that can be added", () => {
  assert.deepEqual(planDrop([], [lyso, vina, lig]), { open: lyso, add: [lig], wait: [vina] });
  assert.deepEqual(planDrop([water], [lyso, lig]), { open: lyso, add: [lig], wait: [] });
  assert.deepEqual(planDrop([lyso], [vina]), { open: vina, add: [], wait: [] });
  assert.deepEqual(planDrop([lyso], [water, vina]), { open: water, add: [], wait: [vina] });
  // A second trajectory takes the place of what is shown.
  assert.deepEqual(planDrop([lyso, md], [membrane]), { open: membrane, add: [], wait: [] });
  assert.deepEqual(planDrop([lyso], []), { open: null, add: [], wait: [] });
});

/** A view of these objects, the answers of its server and the loads that fail given; `log` is what was asked of it,
 * in order. */
function fakeView(open: Entry[], answers: (Entry[] | Error)[], failing: string[] = []) {
  const log: string[] = [];
  const status = { textContent: "" as string | null };
  let objects = [...open];
  let openings = 0;
  /** What happens as a line is dispatched, besides. */
  const during: Record<string, () => void> = {};
  const host: DropsHost = {
    status,
    objects: () => objects,
    post: async (files) => {
      log.push(`post ${files.map((f) => f.name).join(" ")} (${status.textContent})`);
      const answer = answers.shift();
      if (!answer) throw new Error("no answer");
      if (answer instanceof Error) throw answer;
      return answer;
    },
    list: ({ name }) => { log.push(`list ${name}`); },
    idle: async () => undefined,
    openings: () => openings,
    dispatch: (line, stopped) => {
      log.push(line);
      const [verb, name] = line.split(" ");
      const added = [lyso, lig, cage, md, membrane, vina, water].find((e) => e.name === name) ?? entry(name);
      if (verb === "open") openings++;
      const refusal = verb === "add" ? addRefusal(objects, added) : null;
      if (refusal) return { result: { ok: false, position: 4, message: refusal.message }, load: null };
      const load = (async () => {
        await new Promise((resolve) => setImmediate(resolve));
        during[line]?.();
        if (verb === "add" && stopped()) return false;
        if (failing.includes(name)) {
          status.textContent = `Error: ${name} failed`;
          throw new Error(`${name} failed`);
        }
        objects = verb === "open" ? [added] : [...objects, added];
        status.textContent = `${verb} done ${name}`;
        log.push(`drawn ${name}`);
        return verb === "open" ? undefined : true;
      })();
      return { result: { ok: true, text: line }, load };
    },
    error: (e) => { status.textContent = String(e); },
    summary: () => `N atoms in ${objects.length} objects`,
  };
  return { host, log, status, during, names: () => objects.map((o) => o.name), elsewhere: () => { openings++; } };
}

test("take adds beside what is shown, one after another, by the lines that anybody types: the camera is theirs", async () => {
  const { host, log, status } = fakeView([lyso], [[lig, cage]]);
  await createDrops(host).take([file("lig.sdf"), file("cage.pdb")]);
  assert.deepEqual(log, ["post lig.sdf cage.pdb (taking 2 files…)", "list lig", "list cage", "add lig", "drawn lig",
    "add cage", "drawn cage"]);
  assert.equal(status.textContent, "N atoms in 3 objects");
});

test("take adds those that can be added, and says what waits", async () => {
  const { host, log, status } = fakeView([lyso], [[lig, vina, entry("far")]]);
  await createDrops(host).take([file("all.pdb")]);
  assert.deepEqual(log.slice(-4), ["add lig", "drawn lig", "add far", "drawn far"]);
  assert.equal(status.textContent, "N atoms in 3 objects · vina (poses) waits in the scenes' menu, in the title bar");
});

test("take opens the first with nothing open: alone, its opening's status stays; the others join it", async () => {
  const alone = fakeView([], [[lyso]]);
  await createDrops(alone.host).take([file("3PTB.pdb")]);
  assert.deepEqual(alone.log, ["post 3PTB.pdb (taking 3PTB.pdb…)", "list lyso", "open lyso", "drawn lyso"]);
  assert.equal(alone.status.textContent, "open done lyso");
  const joined = fakeView([water], [[lyso, lig]]);
  await createDrops(joined.host).take([file("a"), file("b")]);
  assert.deepEqual(joined.log.slice(3), ["open lyso", "drawn lyso", "add lig", "drawn lig"]);
  assert.deepEqual(joined.names(), ["lyso", "lig"]);
  assert.equal(joined.status.textContent, "N atoms in 2 objects");
});

test("take opens a docking in place of what is shown, and what waits follows its status", async () => {
  const { host, names, status } = fakeView([lyso], [[vina, water]]);
  await createDrops(host).take([file("a"), file("b")]);
  assert.deepEqual(names(), ["vina"]);
  assert.equal(status.textContent, "open done vina · water (orbital) waits in the scenes' menu, in the title bar");
});

test("a drop refused says why, word for word, and changes nothing", async () => {
  const { host, log, names, status } = fakeView([lyso], [new Error("notes.txt: unknown extension")]);
  await createDrops(host).take([file("notes.txt")]);
  assert.deepEqual(log, ["post notes.txt (taking notes.txt…)"]);
  assert.deepEqual(names(), ["lyso"]);
  assert.equal(status.textContent, "notes.txt: unknown extension");
});

test("one that fails stops nothing: its error is the last status", async () => {
  const adding = fakeView([lyso], [[lig, cage]], ["lig"]);
  await createDrops(adding.host).take([file("a"), file("b")]);
  assert.deepEqual(adding.names(), ["lyso", "cage"]);
  assert.equal(adding.status.textContent, "Error: lig failed");
  // An opening that fails leaves what was shown: the next is shown as if it had come alone.
  const opening = fakeView([], [[lyso, lig, cage]], ["lyso"]);
  await createDrops(opening.host).take([file("a")]);
  assert.deepEqual(opening.log.slice(4), ["open lyso", "open lig", "drawn lig", "add cage", "drawn cage"]);
  assert.equal(opening.status.textContent, "Error: lyso failed");
});

test("a line refused is said as the panel says it", async () => {
  const { host, during, names, status } = fakeView([lyso], [[lig, cage]]);
  during["add lig"] = () => { (host.objects() as Entry[]).push(cage); }; // opened by hand meanwhile
  await createDrops(host).take([file("a")]);
  assert.deepEqual(names(), ["lyso", "cage", "lig"]);
  assert.equal(status.textContent, "error at 4: 'cage' is already open");
});

test("it stops once the person opens something else", async () => {
  const adding = fakeView([lyso], [[lig, cage]]);
  adding.during["add lig"] = () => {
    adding.elsewhere();
    adding.status.textContent = "loading other…";
  };
  await createDrops(adding.host).take([file("a")]);
  assert.deepEqual([adding.names(), adding.log.at(-1)], [["lyso"], "add lig"]);
  assert.equal(adding.status.textContent, "loading other…");
  const opening = fakeView([], [[lyso, lig]]);
  opening.during["open lyso"] = opening.elsewhere;
  await createDrops(opening.host).take([file("a")]);
  assert.equal(opening.log.at(-1), "drawn lyso");
});

test("what the person opens while the files are sent stays: the entries are only listed", async () => {
  for (const open of [[], [lyso], [water]]) {
    const { host, log, status, elsewhere } = fakeView(open, []);
    let answer: (entries: Entry[]) => void = () => undefined;
    host.post = () => new Promise((resolve) => { answer = resolve; });
    const taking = createDrops(host).take([file("out.pdbqt")]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(status.textContent, "taking out.pdbqt…");
    elsewhere();
    status.textContent = "loading other…";
    answer([vina]);
    await taking;
    assert.deepEqual(log, ["list vina"]);
    assert.equal(status.textContent, "loading other…");
  }
});

test("so does what they open while the entries wait for the work in progress", async () => {
  const { host, log, elsewhere } = fakeView([lyso], [[lig]]);
  host.idle = async () => { elsewhere(); };
  await createDrops(host).take([file("lig.sdf")]);
  assert.deepEqual(log.slice(1), ["list lig"]);
});

test("a drop waiting its turn stops for what the person opened since it was made, not for another drop's opening", async () => {
  const own = fakeView([], [[lyso], [lig]]);
  const drops = createDrops(own.host);
  void drops.take([file("1")]);
  await drops.take([file("2")]);
  assert.deepEqual(own.names(), ["lyso", "lig"]);
  const other = fakeView([], [[lyso], [vina]]);
  other.during["open lyso"] = other.elsewhere;
  const waiting = createDrops(other.host);
  void waiting.take([file("1")]);
  await waiting.take([file("2")]);
  assert.deepEqual(other.log.slice(-3), ["drawn lyso", "post 2 (open done lyso)", "list vina"]);
  assert.equal(other.status.textContent, "open done lyso");
  // What was opened before the files were given stops nothing.
  const after = fakeView([lyso], [[lig]]);
  after.elsewhere();
  await createDrops(after.host).take([file("1")]);
  assert.deepEqual(after.names(), ["lyso", "lig"]);
});

test("files that waited for the view stop for what was opened since they were given, not since they are taken", async () => {
  const { host, log, elsewhere } = fakeView([lyso], [[lig], [cage]]);
  const drops = createDrops(host);
  const given = drops.opened();
  elsewhere();
  await drops.take([file("1")], given);
  assert.deepEqual(log, ["post 1 ()", "list lig"]);
  await drops.take([file("2")], drops.opened());
  assert.deepEqual(log.slice(2), ["post 2 (taking 2…)", "list cage", "add cage", "drawn cage"]);
});

test("drops are taken one at a time, in the order made, one refused not stopping the next", async () => {
  const { host, log, names } = fakeView([lyso], [[lig], new Error("no"), [cage]]);
  const drops = createDrops(host);
  void drops.take([file("1")]);
  void drops.take([file("2")]);
  void drops.take([file("3")]);
  await drops.ended;
  assert.deepEqual(log, ["post 1 (taking 1…)", "list lig", "add lig", "drawn lig", "post 2 (taking 2…)",
    "post 3 (taking 3…)", "list cage", "add cage", "drawn cage"]);
  assert.deepEqual(names(), ["lyso", "lig", "cage"]);
  assert.equal(drops.what(), "Drop to add beside lyso");
});
