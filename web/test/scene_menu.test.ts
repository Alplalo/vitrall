// The scenes' button of the title bar and its menu (ui/scene_menu.ts), on a stand-in for the page.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type CommandResult, Commands } from "../src/session/commands.ts";
import { registerSceneCommands, type SceneHost } from "../src/session/scene_commands.ts";
import { createSceneMenu, rowText, type SceneEntry } from "../src/ui/scene_menu.ts";
import { Fake, fakePage } from "./fake_page.ts";

const LISTED: SceneEntry[] = [{ name: "lyso", kind: "structure" }, { name: "md", kind: "trajectory" },
  { name: "dock", kind: "poses" }];

/** The scenes of a view: the one shown (none at first), those sessions made, and what each open or kept holds. */
interface View {
  shown: string | null;
  sessions: string[];
  held: Record<string, string[]>;
}

/** The button on a page, over a view with nothing open, and the lines its menu dispatches, run by `run`. */
function mounted(t: TestContext, listed = LISTED, run: (line: string) => CommandResult | null = () => null) {
  const page = fakePage(t, ["scene"]), button = page.element("scene"), { click, menu: hung } = page;
  const view: View = { shown: null, sessions: [], held: {} };
  const lines: string[] = [];
  const menu = createSceneMenu(button as unknown as HTMLElement,
    { listed, shown: () => view.shown, sessions: () => view.sessions,
      objects: (key) => view.held[key]?.map((name) => ({ name })) ?? null, dispatch: (line) => {
        lines.push(line);
        return run(line);
      } });
  /** Show the scene of that key, holding these objects. */
  const show = (key: string, ...objects: string[]) => {
    view.shown = key;
    view.held[key] = objects;
    menu.refresh();
  };
  /** The key of the scene the button names, and what it says. */
  const named = () => {
    assert.equal(button.title, button.children[0].textContent, "its title is not its words");
    return [button.dataset.scene, button.children[0].textContent];
  };
  /** The rows of its menu, opened and closed again. */
  const rows = () => {
    click(button);
    const got = page.rows();
    click(button);
    return got;
  };
  /** The words of the row ticked, and of the one with the focus, as the menu opens. */
  const ticked = () => {
    click(button);
    const on = hung()!.children.filter((row) => row.getAttribute("aria-checked") === "true").map((row) => row.children[0].textContent);
    const focus = Fake.focused!.children[0].textContent;
    click(button);
    return [on, focus];
  };
  /** A person's choice: the row that starts with these words. */
  const choose = (words: string) => {
    click(button);
    click(hung()!.children.find((row) => row.children[0].textContent.split(/ \+ |: /)[0] === words)!);
  };
  return { button, view, lines, menu, show, named, rows, ticked, choose, hung, click };
}

test("a row says the key and, when the scene holds others than the object of that name alone, its objects", () => {
  const row = (...names: string[]) => rowText("mio", names.map((name) => ({ name })));
  assert.equal(rowText("mio", null), "mio"); // never opened
  assert.equal(row(), "mio");
  assert.equal(row("mio"), "mio");
  assert.equal(row("mio", "4G73"), "mio + 4G73");
  assert.equal(row("4G73"), "mio: 4G73"); // its own closed
  assert.equal(row("wt"), "mio: wt"); // or renamed
  assert.equal(row("wt", "4G73"), "mio: wt + 4G73");
  assert.equal(row("mio", "4G73", "1ABC"), "mio + 4G73 + 1ABC");
  assert.equal(row("mio", "4G73", "1ABC", "a", "b"), "mio + 4G73 + 1ABC + 2 more");
});

test("the button names the first scene of the start, by its key; its menu lists them in their order, with what each is", (t) => {
  const { button, named, rows, ticked, lines, menu } = mounted(t);
  assert.deepEqual([button.hidden, named(), button.textContent], [false, ["lyso", "lyso"], "lyso▾"]);
  assert.deepEqual(rows(), [["lyso", "structure"], ["md", "trajectory"], ["dock", "poses"]]);
  assert.deepEqual(ticked(), [["lyso"], "lyso"]);
  assert.deepEqual([menu.openings, lines], [0, []]);
});

test("a scene listed later goes last, the button naming what it named", (t) => {
  const { menu, show, named, rows } = mounted(t);
  show("md", "md");
  menu.list({ name: "cage", kind: "orbital" });
  assert.deepEqual([rows().slice(3), named()], [[["cage", "calculation"]], ["md", "md"]]);
});

test("the button is not there while no scene is listed; with some, and nothing open, it says Scenes and none is ticked", (t) => {
  const { button, menu, named, ticked } = mounted(t, []);
  assert.deepEqual([button.hidden, named()], [true, ["", "Scenes"]]);
  menu.list({ name: "cage", kind: "orbital" });
  menu.list({ name: "lyso", kind: "structure" });
  assert.deepEqual([button.hidden, named(), ticked()], [false, ["", "Scenes"], [[], "cage"]]);
});

test("the button says the objects of the scene shown, without its key; its key alone while another is being opened", (t) => {
  const { menu, show, named, rows, ticked } = mounted(t);
  show("lyso", "4G73", "4G74");
  assert.deepEqual([named(), rows()[0]], [["lyso", "4G73 + 4G74"], ["lyso: 4G73 + 4G74", "structure"]]);
  assert.deepEqual(ticked(), [["lyso: 4G73 + 4G74"], "lyso: 4G73 + 4G74"]);
  show("dock", "dock", "lig");
  menu.nameOpening("lyso"); // left before: its objects are in its row, not on the button yet
  assert.deepEqual([named(), rows()[0][0], ticked()[0]], [["lyso", "lyso"], "lyso: 4G73 + 4G74", ["lyso: 4G73 + 4G74"]]);
  menu.nameOpening("dock"); // started again, the one shown
  assert.deepEqual(named(), ["dock", "dock"]);
  menu.nameShown(menu.openings);
  assert.deepEqual(named(), ["dock", "dock + lig"]);
});

test("an opening asked for is counted and named, and dispatches nothing", (t) => {
  const { named, lines, menu } = mounted(t);
  menu.nameOpening("md");
  assert.deepEqual([named(), menu.openings], [["md", "md"], 1]);
  menu.nameOpening("md"); // asked for again: another opening
  assert.equal(menu.openings, 2);
  assert.deepEqual(lines, []);
});

test("the rows follow the objects of the scene shown and of those left, whatever was opened first in them", (t) => {
  const { named, menu, show, rows } = mounted(t), words = () => rows().map(([said]) => said);
  show("lyso", "lyso");
  assert.deepEqual([named(), words()], [["lyso", "lyso"], ["lyso", "md", "dock"]]);
  show("lyso", "lyso", "lig");
  assert.deepEqual([named()[1], words()[0]], ["lyso + lig", "lyso + lig"]);
  show("md", "md");
  assert.deepEqual([named(), words()], [["md", "md"], ["lyso + lig", "md", "dock"]]);
  show("lyso", "lig"); // its first object closed: the same scene
  assert.deepEqual([named(), words()[0], menu.openings], [["lyso", "lig"], "lyso: lig", 0]);
});

test("a session's scene gets a row of its own, once, named as it opens", (t) => {
  const { named, view, menu, show, rows } = mounted(t);
  show("lyso", "lyso", "lig");
  menu.nameOpening("fig1.vitrall");
  assert.deepEqual(named(), ["lyso", "lyso + lig"]); // no row yet
  view.sessions = ["fig1.vitrall"];
  show("fig1.vitrall", "lyso", "dna");
  menu.nameShown(menu.openings);
  assert.deepEqual([named(), rows().slice(3)], [["fig1.vitrall", "lyso + dna"], [["fig1.vitrall: lyso + dna", "session"]]]);
  show("lyso", "lyso");
  assert.deepEqual([named()[0], rows().length], ["lyso", 4]);
  delete view.held["fig1.vitrall"]; // its styles alone kept
  menu.refresh();
  assert.deepEqual(rows()[3], ["fig1.vitrall", "session"]);
});

test("a change of the objects leaves the button to the opening asked for, until it ends", (t) => {
  const { named, menu, show, rows } = mounted(t);
  show("lyso", "lyso");
  menu.nameOpening("dock");
  show("lyso", "lyso", "lig");
  assert.deepEqual([named(), rows()[0][0]], [["dock", "dock"], "lyso + lig"]);
  menu.nameShown(menu.openings); // it failed
  assert.deepEqual(named(), ["lyso", "lyso + lig"]);
});

test("a scene shown that has no row changes nothing", (t) => {
  const { named, show } = mounted(t);
  show("dock", "dock");
  show("cage", "cage");
  assert.deepEqual(named(), ["dock", "dock"]);
});

test("with nothing open it names none, unless another opening was asked for", (t) => {
  const { named, menu } = mounted(t);
  menu.nameOpening("dock");
  const { openings } = menu;
  menu.nameOpening("md");
  menu.nameShown(openings); // dock failed
  assert.deepEqual(named(), ["md", "md"]);
  menu.nameShown(menu.openings); // and so did md
  assert.deepEqual(named(), ["", "Scenes"]);
});

test("a menu open as the scenes change closes, the focus on the button", (t) => {
  const { button, menu, show, hung, click, rows } = mounted(t);
  for (const change of [() => show("lyso", "lyso", "lig"), () => menu.nameOpening("md"),
    () => menu.list({ name: "4hhb", kind: "structure" })]) { // by another window
    click(button);
    assert.ok(hung());
    change();
    assert.deepEqual([hung(), Fake.focused === button], [null, true]);
  }
  assert.deepEqual(rows().at(-1), ["4hhb", "structure"]);
});

/** The button with the registry's own `open`, the server having `scenes`, and `md` open, its frame shown without its water
 * while `lacking`. `water(came)` ends the request on its way; `choose` is the person's choice; `opened`: the scenes whose
 * opening was asked for; `refused`: the lines refused. */
function choosing(t: TestContext, scenes = LISTED.map((s) => s.name)) {
  const commands = new Commands(), opened: string[] = [], refused: string[] = [], shown = { lacking: true };
  const requests: ((came: boolean) => void)[] = [];
  commands.waitFor(() => (!shown.lacking ? null : new Promise<void>((resolve, reject) => {
    requests.push((came) => {
      if (!came) return reject(new Error("the server answered 500"));
      shown.lacking = false;
      resolve();
    });
  })), () => "md");
  const mount = mounted(t, LISTED, (line) => commands.dispatch(line, "panel")), { menu } = mount;
  registerSceneCommands(commands, { scenes, objects: [], playback: {}, poses: {}, open: (name: string) => {
    menu.nameOpening(name);
    opened.push(name);
  } } as unknown as SceneHost);
  commands.onDispatch((line, _origin, result) => { if (result && !result.ok) refused.push(line); });
  mount.show("md", "md", "lyso");
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  const water = async (came: boolean) => {
    requests.shift()!(came);
    await settled();
  };
  return { ...mount, commands, shown, opened, refused, water };
}

test("a choice refused in its turn, the water it waited for not come, gives the button back to the scene shown", async (t) => {
  const { named, menu, opened, refused, choose, water } = choosing(t);
  choose("dock");
  assert.deepEqual([named(), refused], [["dock", "dock"], []]); // it waits
  menu.refresh(); // the objects may change meanwhile
  assert.deepEqual(named(), ["dock", "dock"]);
  await water(false);
  assert.deepEqual([named(), opened, refused], [["md", "md + lyso"], [], ["open dock"]]);
  choose("dock");
  await water(true);
  assert.deepEqual([named(), opened, refused.length], [["dock", "dock"], ["dock"], 1]);
});

test("a choice refused at once gives the button back to the scene shown", (t) => {
  const { named, shown, opened, refused, choose } = choosing(t, ["lyso", "md"]);
  shown.lacking = false;
  choose("dock");
  assert.deepEqual([named(), opened, refused], [["md", "md + lyso"], [], ["open dock"]]);
});

test("a choice refused once another opening was asked for leaves the button to that one", async (t) => {
  const { named, menu, opened, refused, choose, water } = choosing(t);
  choose("dock");
  menu.nameOpening("lyso"); // by anyone
  await water(false);
  assert.deepEqual([named()[0], refused], ["lyso", ["open dock"]]);
  // Another choice, waiting too: it is named until its own turn.
  choose("dock");
  choose("lyso");
  await water(false);
  assert.deepEqual([named()[0], opened, refused.length], ["lyso", [], 2]);
  await water(true);
  assert.deepEqual([named()[0], opened], ["lyso", ["lyso"]]);
});

test("the person's choice is dispatched as an open line, which counts it when it runs", (t) => {
  const { button, named, choose, lines, menu, hung } = mounted(t);
  choose("dock");
  assert.deepEqual([lines, menu.openings, named()], [["open dock"], 0, ["dock", "dock"]]);
  assert.deepEqual([hung(), Fake.focused === button], [null, true]);
});
