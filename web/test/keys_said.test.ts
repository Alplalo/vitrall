// How the page writes a key on a Mac and elsewhere (ui/keys_said.ts); the menus' and the palette's own tests have it there.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { keySaid, onMac, sayKeys } from "../src/ui/keys_said.ts";

/** A computer of that platform, and a page of these elements, until the test ends. */
function on(t: TestContext, platform: string | undefined, page: Record<string, object[]> = {}): void {
  const globals = { navigator: { platform }, document: { querySelectorAll: (selector: string) => page[selector] } };
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
}

test("a key is written as the computer writes it: with its signs on a Mac, by its name elsewhere", () => {
  const keys = ["Ctrl+K", "Ctrl K", "Ctrl+O", "Ctrl+Z", "Ctrl+Shift+Z", "g", "space", "→", "]"];
  assert.deepEqual(keys.map((key) => keySaid(key, true)), ["⌘K", "⌘K", "⌘O", "⌘Z", "⇧⌘Z", "g", "space", "→", "]"]);
  assert.deepEqual(keys.map((key) => keySaid(key, false)), keys);
  assert.equal(keySaid("Open a file from your disk (Ctrl+O)", true), "Open a file from your disk (⌘O)");
});

test("the computer is a Mac by its platform's first letters; one that says none is not", (t) => {
  for (const [platform, mac] of [["MacIntel", true], ["Linux x86_64", false], ["Win32", false], [undefined, false]] as const) {
    on(t, platform);
    assert.deepEqual([onMac(), keySaid("Ctrl+K")], [mac, mac ? "⌘K" : "Ctrl+K"], platform);
  }
});

test("the keys that index.html names are written over on a Mac alone, in its tooltips and on the title bar's button", (t) => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  const page = () => ({ "[title]": [...html.matchAll(/ title="([^"]*)"/g)].map(([, title]) => ({ title })),
    kbd: [...html.matchAll(/<kbd>([^<]*)<\/kbd>/g)].map(([, textContent]) => ({ textContent })) });
  const said = ({ "[title]": titled, kbd }: ReturnType<typeof page>) =>
    [titled.map(({ title }) => title).filter((title) => /Ctrl|⌘/.test(title)), kbd.map(({ textContent }) => textContent)];
  const mac = page(), other = page();
  on(t, "MacIntel", mac);
  sayKeys();
  assert.deepEqual(said(mac), [["Find a command (⌘K)", "Open a file from your disk (⌘O)"], ["⌘K"]]);
  assert.deepEqual(mac["[title]"].length, other["[title]"].length);
  on(t, "Linux x86_64", other);
  sayKeys();
  assert.deepEqual(said(other), [["Find a command (Ctrl+K)", "Open a file from your disk (Ctrl+O)"], ["Ctrl K"]]);
});
