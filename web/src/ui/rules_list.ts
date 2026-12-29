// The panel's Style rules section, everything in force top to bottom: the base row (the sticks' thickness under it is
// ui/style_panel.ts's), the list of style rules, and the clipping plane row with its ×; and Reset styles. Each style rule's row is a layer: its on box (`rule N off|on`), a
// colour rule's swatch (`rule N = color #rrggbb, TEXT`, with `, PART` for a rule on one part), a representation rule's
// menu (`rule N = draw KEY, TEXT`) or an opacity rule's range (`rule N = opacity V, TEXT`, with `, PART` likewise, at
// release; while dragged, the label follows it, draggedLabel), its label (a click puts `rule N = LINE` in the console's input, to be rewritten; 'surface opacity 40% · protein')
// and its × (`remove N`); a row dropped
// on another moves it there (`rule N to M`), dragged by all but its controls (a range drags alone), and Alt+↑ or Alt+↓ on its focused box moves it one place (`rule N up`,
// `rule N down`). Each control dispatches the line a person could type; Reset styles dispatches `reset`. The rows'
// model and the lines are pure (ruleRow, onBoxLine, …), without DOM.
import { type ColorPart, type Representation, REPRESENTATION_NAMES, REPRESENTATIONS, type RuleSetting }
  from "../core/style.ts";
import type { Scene } from "../core/scene.ts";
import { swallowedSet } from "../core/select.ts";
import { indexText, keptText, otherwise, wordsOnce } from "../session/kept_text.ts";
import { setsOn } from "../session/selection_commands.ts";
import type { Session, SessionRule } from "../session/session.ts";
import { ruleSessionLine } from "../session/session_commands.ts";
import { $ } from "./dom.ts";
import { baseText, clipText, ruleText, schemeText } from "./in_force.ts";

export interface RulesListOptions {
  /** The base style and the rules: the rows follow the Session's 'style' and 'rules' events. */
  readonly session: Session;
  /** Run a panel action's command line. */
  readonly dispatch: (line: string) => void;
  /** Run what reads the scene before it sends its line in its turn, as the lines are (Commands.inTurn): null, not run,
   * when there is nothing to wait for; rejects when it is not run, or its line is refused. */
  readonly inTurn: (run: () => void) => Promise<void> | null;
  /** The front clipping plane, Å in front of the camera's target, or null: the camera's `front`. */
  readonly front: () => number | null;
  /** Call `listener` after every line dispatched (commands.onDispatch): the plane is the camera's, set by lines. */
  readonly onDispatch: (listener: () => void) => void;
}

/** '#f0962c'. */
export const hexColor = (rgb: readonly number[]) => `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

/**
 * A setting as the rows and the answers name it: 'hide', 'ball & stick', 'colour #f0962c', 'colour chain', 'cartoon off':
 * a representation by its button's text in lower case, a scheme as the base row names it (schemeText); an opacity by its
 * percent ('opacity 40%'); a colour, scheme or opacity rule on one part with the part first ('cartoon colour #f0962c',
 * 'atoms colour element', 'surface opacity 40%').
 */
export function describeSetting(setting: RuleSetting): string {
  if (setting.kind === "show") return setting.value ? "show" : "hide";
  if (setting.kind === "cartoon") return setting.value ? "cartoon on" : "cartoon off";
  if (setting.kind === "representation") return REPRESENTATION_NAMES[setting.value].toLowerCase();
  const said = setting.kind === "opacity" ? `opacity ${Math.round(setting.value * 100)}%`
    : setting.kind === "scheme" ? schemeText(setting.value) : `colour ${hexColor(setting.value)}`;
  return setting.part === undefined ? said : `${setting.part} ${said}`;
}

/** A style rule's row, as the list shows it. */
export interface RuleRow {
  /** Its number, from 1 (the N of `rule N …` and `remove N`). */
  readonly n: number;
  /**
   * Its label: 'hide · protein', 'ball & stick · resn UNL', 'colour #f0962c · resn UNL and elem C', 'colour chain · resn
   * BEN', 'cartoon off · resi 40-60'; 'hide · not (byres within 5 of index 0) · at frame 3' for a rule fixed in time; 'hide · (protein) and
   * object one' once an object was added, 'hide · index 5 (its words name other atoms now)' where no words name its atoms.
   */
  readonly label: string;
  /** Whether the rule is on (its box ticked). */
  readonly on: boolean;
  /** A colour rule's colour, '#rrggbb' (its swatch); null for any other rule. */
  readonly color: string | null;
  /** A colour or opacity rule's part, which its swatch's or range's line keeps; null without one, or for any other rule. */
  readonly part: ColorPart | null;
  /** A representation rule's representation (its menu's value); null for any other rule. */
  readonly representation: Representation | null;
  /** An opacity rule's opacity, a whole percent (its range's value); null for any other rule. */
  readonly opacity: number | null;
  /**
   * Why its swatch, menu or range is disabled, their title then, or null while they are not: 'rule N is fixed at frame
   * F: rewrite it in the console', 'rule N selects no atoms now' (`rule N = …` would choose other atoms, or be refused).
   */
  readonly why: string | null;
  /**
   * The selection text its swatch's, menu's and range's lines write: the words that name exactly the rule's atoms on
   * the scene installed, else, or where a line on them would be refused, their index ranges (editText).
   */
  readonly text: string;
  /** The line its label puts in the console's input: `rule N = LINE`, LINE the rule's session line on those words, or on
   * its own text where there are none. */
  readonly rewrite: string;
}

/** The names of the sets there are, in lower case. */
type SetNames = { has(name: string): boolean };
const NO_SETS: SetNames = new Set<string>();

/**
 * The selection text that edits a rule in place keeping its atoms: what keptText (session/kept_text.ts) gives for it on
 * the scene (none: its own text, not checked), since an object added or closed since the rule was made can make its
 * text select other atoms, or none; their index ranges where a line on those words would be refused, a value in them
 * the name of a set defined since (`sets`, by names in lower case: core/select.ts's swallowedSet).
 */
export function editText(rule: SessionRule, scene: Scene | null, sets: SetNames = NO_SETS): string {
  if (!scene) return rule.text;
  const text = keptText(scene, rule.text, rule.mask);
  return swallowedSet(text, scene, sets) ? indexText(rule.mask) : text;
}

/**
 * The selection text row N's swatch or menu writes as its line is sent: editText of the rule numbered N in `rules`, the
 * rules then (not the rule the row was made with: closing an object renumbers a rule's atoms, and makes it a new rule,
 * while its row stays the same), on `scene` and beside `sets` then; null without such a rule.
 */
export function sendText(rules: readonly SessionRule[], n: number, scene: Scene | null, sets?: SetNames): string | null {
  const rule = rules[n - 1];
  return rule ? editText(rule, scene, sets) : null;
}

/** The words that name the rule's atoms on the scene installed, or null where none do, for its row: its text read once at
 * most for each rule and scene (wordsOnce). One fixed at a frame, or without a scene, is not read: its text. */
export function rowWords(rule: SessionRule, scene: Scene | null): string | null {
  return scene && rule.frame === undefined ? wordsOnce(scene, rule.text, rule.mask) : rule.text;
}

/** The rule as its label says it: with those words, or with its text and that it names other atoms now. */
const saidOf = (rule: SessionRule, words: string | null) => ({ ...rule, text: words ?? otherwise(rule.text) });

/**
 * The row of rule `rule`, numbered `n` from 1; `describe` names its setting (describeSetting); `words` name its atoms
 * (rowWords; the rule's own text when not given): its label says them, or that its text names others now, and its
 * swatch's, menu's and range's lines write them, or the atoms' index ranges (`refused`: a line on those words would be).
 */
export function ruleRow(rule: SessionRule, n: number, describe: (setting: RuleSetting) => string,
  words: string | null = rule.text, refused = false): RuleRow {
  const why = rule.frame !== undefined ? `rule ${n} is fixed at frame ${rule.frame}: rewrite it in the console`
    : rule.mask.some((v) => v !== 0) ? null : `rule ${n} selects no atoms now`;
  return {
    n, label: ruleText(describe(rule), saidOf(rule, words)), on: !rule.off,
    color: rule.kind === "color" ? hexColor(rule.value) : null,
    part: rule.kind === "color" || rule.kind === "opacity" ? rule.part ?? null : null,
    representation: rule.kind === "representation" ? rule.value : null,
    opacity: rule.kind === "opacity" ? Math.round(rule.value * 100) : null,
    why, text: words === null || refused ? indexText(rule.mask) : words, rewrite: rewriteLine(n, { ...rule, text: words ?? rule.text }),
  };
}

/** The line a change of rule N's box sends, the box now ticked or not: `rule N on`, `rule N off`. */
export function onBoxLine(n: number, checked: boolean): string {
  return `rule ${n} ${checked ? "on" : "off"}`;
}

/** The title of rule N's box: 'Turn rule N off · rule N off' while on, 'Turn rule N on · rule N on' while off. */
export function onBoxTitle(n: number, on: boolean): string {
  const line = onBoxLine(n, !on);
  return `Turn rule ${n} ${on ? "off" : "on"} · ${line}`;
}

/**
 * The line rule N's swatch sends with a colour picked: `rule N = color #rrggbb, TEXT`, with `, PART` when the rule
 * colours one part (`rule N = color #rrggbb, TEXT, cartoon`).
 */
export function colorLine(n: number, color: string, text: string, part: ColorPart | null = null): string {
  return `rule ${n} = color ${color.toLowerCase()}, ${text}${part === null ? "" : `, ${part}`}`;
}

/**
 * The swatch's title: 'Change rule N's colour · rule N = color #rrggbb, TEXT[, PART]' (its colour now), else why
 * disabled.
 */
export function colorTitle(row: RuleRow): string {
  return row.why ?? `Change rule ${row.n}'s colour · ${colorLine(row.n, row.color ?? "", row.text, row.part)}`;
}

/** The line rule N's menu sends with a representation chosen: `rule N = draw KEY, TEXT`. */
export function representationLine(n: number, key: string, text: string): string {
  return `rule ${n} = draw ${key}, ${text}`;
}

/** The menu's title: 'Change rule N's representation · rule N = draw KEY, TEXT' (its own now), else why disabled. */
export function representationTitle(row: RuleRow): string {
  return row.why
    ?? `Change rule ${row.n}'s representation · ${representationLine(row.n, row.representation ?? "", row.text)}`;
}

/**
 * The line rule N's range sends with a percent set: `rule N = opacity V, TEXT`, with `, PART` when the rule is on one
 * part (`rule N = opacity 25, ligand, atoms`).
 */
export function opacityLine(n: number, percent: number, text: string, part: ColorPart | null = null): string {
  return `rule ${n} = opacity ${percent}, ${text}${part === null ? "" : `, ${part}`}`;
}

/** The range's title: 'Change rule N's opacity · rule N = opacity V, TEXT[, PART]' (its own now), else why disabled. */
export function opacityTitle(row: RuleRow): string {
  return row.why ?? `Change rule ${row.n}'s opacity · ${opacityLine(row.n, row.opacity ?? 100, row.text, row.part)}`;
}

/**
 * An opacity rule's label at `percent`, as its range shows it while dragged, before its line is sent at release:
 * 'atoms opacity 30% · ligand' (the label ruleRow gives once the rule is at that percent, of the same `words`); null for
 * any other rule.
 */
export function draggedLabel(rule: SessionRule, percent: number, words: string | null = rule.text): string | null {
  if (rule.kind !== "opacity") return null;
  return ruleText(describeSetting({ ...rule, value: percent / 100 }), saidOf(rule, words));
}

/**
 * The label's title: 'Rewrite rule N in the console'; an opacity rule's with its full text after it ('… · atoms
 * opacity 40% · ligand').
 */
export function labelTitle(row: RuleRow): string {
  const title = `Rewrite rule ${row.n} in the console`;
  return row.opacity === null ? title : `${title} · ${row.label}`;
}

/** The line rule N's label puts in the console's input: `rule N = LINE`, LINE the rule's session line ('hide protein',
 * 'color #ff0000, ligand'). */
export function rewriteLine(n: number, rule: SessionRule): string {
  return `rule ${n} = ${ruleSessionLine(rule)}`;
}

/** The line row N dropped on row M sends: `rule N to M`; null on itself. */
export function dropLine(n: number, m: number): string | null {
  return n === m ? null : `rule ${n} to ${m}`;
}

/**
 * The line a key on rule N's focused box sends, of `count` rules: Alt+↑ `rule N up` (not on the first), Alt+↓
 * `rule N down` (not on the last); null for any other key.
 */
export function keyLine(n: number, count: number, key: string, alt: boolean): string | null {
  if (!alt) return null;
  if (key === "ArrowUp" && n > 1) return `rule ${n} up`;
  if (key === "ArrowDown" && n < count) return `rule ${n} down`;
  return null;
}

/** A row's model as one string: rows whose strings are the same come out the same. */
const rowKey = (row: RuleRow) => JSON.stringify(row);

/**
 * Wire the base row, the rule list, the plane row and Reset styles, found by their DOM ids, and subscribe them to the
 * Session and to the lines dispatched; returns the function that shows the plane row as the camera has it (a
 * framing that removes the plane dispatches no line).
 */
export function mountRulesList({ session, dispatch, inTurn, front, onDispatch }: RulesListOptions): () => void {
  const rulesList = $("style-rules");
  /** The rows listed, in order: rows that would come out the same (a pose's rules read again) are kept, with focus. */
  let listedRows: readonly string[] = [];
  /** The number of the row being dragged (null: none), kept here so that a synthetic drag works as a person's does. */
  let dragged: number | null = null;
  /** The control focused once the rows are made again, by row index and class: the box of a row moved by a key. */
  let focusAfter: { index: number; name: string } | null = null;
  /** Put a line in the console's input and focus it, the console opened first as a click on the strip opens it. */
  const rewrite = (line: string) => {
    if (document.body.dataset.dock !== "console") $("console-toggle").click();
    const consoleInput = $<HTMLInputElement>("console-input");
    consoleInput.value = line;
    consoleInput.focus();
  };
  /** The names of the sets on the scene installed. */
  const setNames = (): SetNames => (session.installed ? setsOn(session, session.installed) : NO_SETS);
  /** The row drop targets show where a dragged row lands: none once the drag ends. */
  const clearDrop = () => {
    for (const item of rulesList.querySelectorAll(".rule-drop")) item.classList.remove("rule-drop");
  };
  const makeRow = (row: RuleRow): HTMLLIElement => {
    const { n } = row;
    const item = document.createElement("li");
    item.draggable = true;
    if (!row.on) item.classList.add("rule-off");
    // The controls in one line (div.rule-row): the item stays a list item, its number its list marker.
    const controls = document.createElement("div");
    controls.className = "rule-row";
    item.append(controls);

    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "rule-on";
    box.checked = row.on;
    box.setAttribute("aria-label", `Rule ${n} on`);
    box.title = onBoxTitle(n, row.on);
    box.onchange = () => dispatch(onBoxLine(n, box.checked));
    box.onkeydown = (e) => {
      // Space toggles the box (natively) and goes no further: on a trajectory it would play or pause.
      if (e.key === " ") {
        e.stopPropagation();
        return;
      }
      // Alt+↑ and Alt+↓ are the box's, even at an end of the list: they would show another pose.
      if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
      e.preventDefault();
      e.stopPropagation();
      const line = keyLine(n, session.rules.length, e.key, e.altKey);
      if (line === null) return;
      focusAfter = { index: e.key === "ArrowUp" ? n - 2 : n, name: "rule-on" };
      try {
        dispatch(line);
      } finally {
        focusAfter = null;
      }
    };
    controls.append(box);

    /**
     * A control's change, all of it in one turn: `line` of the edit text checked again as it is sent, on the rule
     * numbered n then (closing an object renumbers its atoms while its row stays the same) and on the positions then (a
     * trajectory moves them in place). `back` shows the row's own again when nothing is sent.
     */
    const change = (line: (text: string) => string, back: () => void) => {
      const send = () => {
        const text = sendText(session.rules, n, session.installed, setNames());
        if (text !== null) dispatch(line(text));
        else back();
      };
      const waits = inTurn(send);
      if (waits) waits.catch(back);
      else send();
    };

    const { color, representation } = row;
    if (color !== null) {
      const swatch = document.createElement("input");
      swatch.type = "color";
      swatch.className = "rule-color";
      swatch.value = color;
      swatch.disabled = row.why !== null;
      swatch.setAttribute("aria-label", `Colour of rule ${n}`);
      swatch.title = colorTitle(row);
      swatch.onchange = () => {
        const picked = swatch.value;
        change((text) => colorLine(n, picked, text, row.part), () => { swatch.value = color; });
      };
      controls.append(swatch);
    }
    if (representation !== null) {
      const menu = document.createElement("select");
      menu.className = "rule-representation";
      menu.append(...REPRESENTATIONS.map((r) => new Option(REPRESENTATION_NAMES[r], r)));
      menu.value = representation;
      menu.disabled = row.why !== null;
      menu.setAttribute("aria-label", `Representation of rule ${n}`);
      menu.title = representationTitle(row);
      menu.onchange = () => {
        const picked = menu.value;
        change((text) => representationLine(n, picked, text), () => { menu.value = representation; });
      };
      controls.append(menu);
    }
    const label = document.createElement("span");
    label.className = "rule-label";
    label.textContent = row.label;
    label.title = labelTitle(row);
    label.onclick = () => rewrite(row.rewrite);

    if (row.opacity !== null) {
      const range = document.createElement("input");
      range.type = "range";
      range.className = "rule-opacity";
      range.min = "5";
      range.max = "100";
      range.step = "5";
      range.value = String(row.opacity);
      range.disabled = row.why !== null;
      range.setAttribute("aria-label", `Opacity of rule ${n}`);
      range.title = opacityTitle(row);
      // While dragged (the input event) the label follows it, no line sent; one line at release (the change event), as
      // the panel's ranges send theirs, the rows then made anew with the rule's new percent.
      range.oninput = () => {
        const rule = session.rules[n - 1];
        const live = rule
          ? draggedLabel(rule, Math.round(Number(range.value)), rowWords(rule, session.installed)) : null;
        if (live !== null) label.textContent = live;
      };
      range.onchange = () => {
        const percent = Math.round(Number(range.value));
        change((text) => opacityLine(n, percent, text, row.part), () => {
          range.value = String(row.opacity);
          label.textContent = row.label;
        });
      };
      controls.append(range);
    }

    const remove = document.createElement("button");
    remove.className = "remove-rule";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove rule ${n}`);
    remove.onclick = () => dispatch(`remove ${n}`);
    controls.append(label, remove);

    // The row is dragged by all but its controls (the on box, the swatch, the menu, the range, the ×): while a pointer
    // is down on one, the row is not draggable (its range then drags alone), and it is again once the pointer is up
    // or cancelled anywhere; a dragstart that begins on a control is cancelled.
    const rowControls = (Array.from(controls.children) as EventTarget[]).filter((c) => c !== label);
    const onControl = (target: EventTarget | null): boolean => {
      for (let node = target as Node | null; node && node !== item; node = node.parentNode) {
        if (rowControls.includes(node)) return true;
      }
      return false;
    };
    const released = () => {
      item.draggable = true;
      window.removeEventListener("pointerup", released);
      window.removeEventListener("pointercancel", released);
    };
    for (const control of rowControls) {
      control.addEventListener("pointerdown", () => {
        item.draggable = false;
        window.addEventListener("pointerup", released);
        window.addEventListener("pointercancel", released);
      });
    }

    // Dragged onto another row, it moves there: `rule N to M`, M the target's number.
    item.addEventListener("dragstart", (e) => {
      if (onControl(e.target)) {
        e.preventDefault();
        return;
      }
      dragged = n;
      if (e.dataTransfer) {
        e.dataTransfer.setData("text/plain", String(n));
        e.dataTransfer.effectAllowed = "move";
      }
    });
    item.addEventListener("dragover", (e) => {
      if (dragged === null) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      if (dragged !== n) item.classList.add("rule-drop");
    });
    item.addEventListener("dragleave", (e) => {
      if (!(e.relatedTarget instanceof Node && item.contains(e.relatedTarget))) item.classList.remove("rule-drop");
    });
    item.addEventListener("drop", (e) => {
      if (dragged === null) return;
      e.preventDefault();
      const from = dragged;
      dragged = null;
      clearDrop();
      const line = dropLine(from, n);
      if (line !== null) dispatch(line);
    });
    item.addEventListener("dragend", () => {
      dragged = null;
      clearDrop();
    });
    return item;
  };
  const showRules = () => {
    const scene = session.installed, sets = setNames();
    const rows = session.rules.map((rule, k) => {
      const words = rowWords(rule, scene);
      return ruleRow(rule, k + 1, describeSetting, words, !!scene && words !== null && !!swallowedSet(words, scene, sets));
    });
    const keys = rows.map(rowKey);
    if (keys.length === listedRows.length && keys.every((key, k) => key === listedRows[k])) {
      // The rows the same (two alike swapped by a key): the box moved to still takes the focus.
      if (focusAfter !== null) {
        rulesList.children[focusAfter.index]?.querySelector<HTMLElement>(`.${focusAfter.name}`)?.focus();
      }
      return;
    }
    listedRows = keys;
    // The control focused in the list is focused again in the rows made anew: the same in the same row, or the box of
    // a row moved by a key in its new place.
    let refocus = focusAfter;
    const active = document.activeElement;
    if (refocus === null && active instanceof HTMLElement && rulesList.contains(active)) {
      const item = active.closest("li");
      const name = active.classList[0];
      if (item && name) refocus = { index: Array.from(rulesList.children).indexOf(item), name };
    }
    rulesList.replaceChildren(...rows.map(makeRow));
    if (refocus !== null) {
      rulesList.children[refocus.index]?.querySelector<HTMLElement>(`.${refocus.name}`)?.focus();
    }
  };
  session.on("rules", showRules);
  session.on("objects", showRules); // an object renamed, or put elsewhere: the words that name a rule's atoms may be others
  session.on("sets", showRules); // one named as a value in a rule's words: its lines write its atoms
  $("style-reset").onclick = () => dispatch("reset");

  // The base row: the base representation and colour scheme, changed by Draw as and Colour with nothing selected (no ×).
  const baseRow = $("style-base");
  const baseLabel = baseRow.querySelector("span") ?? baseRow;
  const showBase = () => {
    const text = baseText(session.style);
    if (baseLabel.textContent !== text) baseLabel.textContent = text;
  };
  session.on("style", showBase);
  showBase();

  // The plane row: shown only while a front clipping plane is set; its × dispatches `clip off`.
  const clipRow = $("style-clip");
  const clipLabel = clipRow.querySelector("span") ?? clipRow;
  $("remove-clip").onclick = () => dispatch("clip off");
  const showClip = () => {
    const text = clipText(front());
    if (clipRow.hidden !== (text === null)) clipRow.hidden = text === null;
    if (text !== null && clipLabel.textContent !== text) clipLabel.textContent = text;
  };
  session.on("style", showClip);
  session.on("rules", showClip);
  onDispatch(showClip);
  showClip();
  return showClip;
}
