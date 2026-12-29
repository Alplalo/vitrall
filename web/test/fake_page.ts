// A stand-in for the page, for the tests of what the left panel holds: elements in a tree, with the focus and their events,
// which go up to those that hold them. No test of its own.
import type { TestContext } from "node:test";
import type { Part, PartChoice } from "../src/ui/part.ts";

/** The part of the target as mountPart gives it, without its buttons: `choose` is a press on one, `open` what `enable` said
 * last. */
export function fakePart(): PartChoice & { choose: (part: Part) => void; open: boolean | null } {
  let chosen: Part = "all";
  const followers: (() => void)[] = [];
  const part = { open: null as boolean | null, now: () => chosen, follow: (changed: () => void) => { followers.push(changed); },
    enable: (open: boolean) => { part.open = open; },
    choose: (one: Part) => {
      chosen = one;
      for (const changed of followers) changed();
    } };
  return part;
}

export type Told = Record<string, unknown> & { target: Fake; stopped: boolean; prevented: boolean };
type Listener = (e: Told) => void;

export class Fake {
  static focused: Fake | null = null;
  static body: Fake;
  parent: Fake | null = null;
  children: Fake[] = [];
  id = "";
  className = "";
  title = "";
  value = "";
  type = "";
  hidden = false;
  disabled = false;
  checked = false;
  tabIndex = 0;
  scrollTop = 0;
  offsetLeft = 0;
  offsetTop = 0;
  offsetHeight = 0;
  clientHeight = 0;
  scrollHeight = 0;
  onclick: ((e?: unknown) => void) | null = null;
  onchange: ((e?: unknown) => void) | null = null;
  oninput: ((e?: unknown) => void) | null = null;
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> & { setProperty(name: string, value: string): void } = Object.create({
    setProperty(this: Record<string, string>, name: string, value: string) { this[name] = value; } });
  readonly attributes = new Map<string, string>();
  readonly classList = { toggle: (name: string, on: boolean) => {
    const names = new Set(this.className.split(" ").filter(Boolean));
    names[on ? "add" : "delete"](name);
    this.className = [...names].join(" ");
  } };
  /** Where it is, as getBoundingClientRect says it. */
  box = () => ({ left: 0, top: 0, right: 100, bottom: 100 });
  readonly #listeners = new Map<string, Listener[]>();
  #text = "";

  get textContent(): string { return this.#text + this.children.map((child) => child.textContent).join(""); }
  set textContent(text: string) {
    this.replaceChildren();
    this.#text = text;
  }
  /** No element of these pages is in a label, nor in any other looked for so. */
  closest(): Fake | null { return null; }
  get parentElement(): Fake | null { return this.parent; }
  get isConnected(): boolean { return this === Fake.body || (this.parent?.isConnected ?? false); }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  append(...added: Fake[]): void {
    for (const child of added) child.parent = this;
    this.children.push(...added);
  }
  remove(): void {
    if (this.contains(Fake.focused)) Fake.focused = Fake.body;
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }
  replaceChildren(...added: Fake[]): void {
    for (const child of [...this.children]) child.remove();
    this.append(...added);
  }
  contains(other: unknown): boolean { return other === this || this.children.some((child) => child.contains(other)); }
  addEventListener(type: string, listener: Listener): void {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type: string, listener: Listener): void {
    this.#listeners.set(type, (this.#listeners.get(type) ?? []).filter((one) => one !== listener));
  }
  /** An event on this element, told to it and, but for `pointerenter`, to those that hold it, until it is stopped. */
  tell(type: string, more: Record<string, unknown> = {}): Told {
    const e: Told = { target: this, stopped: false, prevented: false, ...more };
    e.stopPropagation = () => { e.stopped = true; };
    e.preventDefault = () => { e.prevented = true; };
    for (let at: Fake | null = this; at && !e.stopped; at = type === "pointerenter" ? null : at.parent) {
      for (const listener of at.#listeners.get(type) ?? []) listener(e);
      if (type === "click") at.onclick?.(e);
    }
    return e;
  }
  /** Give it the focus: nothing happens on one that is not in the page, as in a browser. */
  focus(): void {
    const last = Fake.focused;
    if (last === this || !this.isConnected) return;
    Fake.focused = this;
    last?.tell("focusout", { relatedTarget: this });
  }
  scrollIntoView(): void {}
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number } { return this.box(); }
  /** Every element in it, itself first. */
  all(): Fake[] { return [this, ...this.children.flatMap((child) => child.all())]; }
}

/** A page of elements with these ids, in place of the browser's until the test ends. */
export function fakePage(t: TestContext, ids: readonly string[]) {
  const body = new Fake(), elements = new Map(ids.map((id) => [id, new Fake()])), told = new Fake();
  Fake.body = body;
  Fake.focused = body;
  body.append(...elements.values());
  const document = { body, get activeElement() { return Fake.focused; }, createElement: () => new Fake(),
    getElementById: (id: string) => elements.get(id),
    addEventListener: (type: string, listener: Listener) => told.addEventListener(type, listener),
    removeEventListener: (type: string, listener: Listener) => told.removeEventListener(type, listener) };
  const observed: (() => void)[] = [];
  const window = Object.assign(new Fake(), { innerWidth: 1280, innerHeight: 640 });
  const globals = { document, window, HTMLElement: Fake, Node: Fake, navigator: { platform: "Linux x86_64" },
    ResizeObserver: class { constructor(seen: () => void) { observed.push(seen); } observe(): void {} } };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  /** The keys that reach the page, past every element. */
  const reached: string[] = [];
  body.addEventListener("keydown", ({ key }) => reached.push(String(key)));
  const menu = () => body.children.find((one) => one.getAttribute("role") === "menu") ?? null;
  return {
    body, reached, menu,
    element: (id: string) => elements.get(id)!,
    /** The sizes looked at again, as the browser does when one changes. */
    resized: () => { for (const seen of observed) seen(); },
    /** That element scrolled, as the page hears of it; and the window made that high. */
    scrolled: (box: Fake) => { told.tell("scroll", { target: box }); },
    windowHigh: (innerHeight: number) => { Object.assign(window, { innerHeight }).tell("resize"); },
    /** The rows of the menu open: their words and what is at their ends. */
    rows: () => (menu()?.children ?? []).map((row) => row.children.map((part) => part.textContent)),
    row: (words: string) => menu()!.children.find((row) => row.children[0].textContent === words)!,
    /** A click, as a person's: the press first, wherever it is. */
    click: (on: Fake, more: Record<string, unknown> = {}) => {
      told.tell("pointerdown", { target: on });
      on.tell("click", more);
    },
    press: (...keys: string[]) => keys.map((key) => Fake.focused!.tell("keydown", { key })).at(-1)!,
  };
}
