// The sequence, under the view (#sequence, in the dock): a row for each chain, its residues' letters, under a ruler of their
// numbers for each band (core/sequence.ts), with its helices and strands over them and under each letter the colour the image
// gives it; its ligands after them. The strip's button, #sequence-toggle, and `ui sequence on|off` open and close it: closed
// at first, or as the browser remembers (localStorage SEQUENCE_KEY).
//
// It selects, each time by a line (session/sequence_lines.ts), and the atoms selected, there or anywhere, are lit in it:
// - a press on a residue selects it; dragged, those between, in every row from the first to the last;
// - with Shift, those from the residue pressed before it, or selected alone elsewhere, to this one, in one band;
// - with Ctrl (Cmd on a Mac) it is added, or taken away when it was lit; with Shift too, those between are added;
// - a chain's name selects the chain, and brings its first residue in sight.
// What a press does by the selection there is, it does in its turn, as the lines run: after those before it.
// What is selected elsewhere is brought in sight when none of it is. Only the cells in sight are in the page: the table is as
// wide as its columns, in a box that scrolls. Closed, it holds nothing.
import { between, cellAt, EMPTY, MISSING, placeOf, ruled, type Sequence, sequenceOf, type SequenceRow } from "../core/sequence.ts";
import { residueNumber, type Scene } from "../core/scene.ts";
import { secondaryStructure, SS_COIL, SS_HELIX, SS_SHEET } from "../core/secondary.ts";
import { pressedLine, residuesText } from "../session/sequence_lines.ts";
import type { Session } from "../session/session.ts";
import { $ } from "./dom.ts";
import { make } from "./popup.ts";

/** Where the browser keeps whether it is open: "open" or "closed". */
export const SEQUENCE_KEY = "vitrall.sequence";
/** The sizes the skin draws it with, in px: a column, the ruler, a row, and in it the line of the structure and, under it, the
 * letters with their colour. */
export const COLUMN = 11, RULER = 17, ROW = 40, STRUCTURE = 13, LETTERS = 22;
/** The columns drawn past each side of those in sight, and those left before what is brought in sight. */
const AROUND = 12, MARGIN = 5;
/** The length of a helix's wave, in px. */
const WAVE = 16;

/** The colours drawn: of the atoms, and of the residues that `ribbon` says are drawn as one. */
export interface ColoursDrawn {
  readonly atoms: Uint32Array | null;
  readonly ribbon: { readonly drawn: Uint8Array; readonly colors: Uint32Array } | null;
}

export interface SequenceOptions {
  readonly session: Session;
  /** Run a line as the panel's. */
  readonly dispatch: (line: string) => unknown;
  /** Run what reads the selection before it sends its line in its turn, as the lines are (Commands.inTurn): null, not run,
   * when there is nothing to wait for. */
  readonly inTurn: (run: () => void) => Promise<void> | null;
  /** The colours drawn now of this scene, the installed one. */
  readonly colours: (scene: Scene) => ColoursDrawn;
}

export interface SequenceStrip {
  /** Open it, close it or only say it (null): 'sequence on' or 'sequence off'. */
  readonly show: (on: boolean | null) => string;
  readonly open: () => boolean;
  /** Called on every frame: the colours are drawn again when they are others. */
  readonly follow: () => void;
}

/** A packed colour (RGBA) as CSS writes it. */
const css = (packed: number) => `rgb(${packed & 255} ${(packed >> 8) & 255} ${(packed >> 16) & 255})`;

/** The lines of a row's structure from one column to before another: `line`, waves for helices and a thread for the rest,
 * and `arrows`, the strands. A piece begun or ended out of there is drawn whole, so that it stands still as the row scrolls. */
export function structurePaths(row: SequenceRow, codes: ArrayLike<number>, from: number, to: number):
  { line: string; arrows: string } {
  const { cells } = row, middle = STRUCTURE / 2, code = (c: number) => (cells[c] >= 0 ? codes[cells[c]] : -1);
  let line = "", arrows = "", c = Math.max(0, from);
  while (c > 0 && code(c) === code(c - 1)) c--;
  while (c < Math.min(to, cells.length)) {
    let end = c + 1;
    while (end < cells.length && code(end) === code(c)) end++;
    const x = c * COLUMN, X = end * COLUMN;
    if (code(c) === SS_HELIX) {
      const waves = Math.max(1, Math.round((X - x) / WAVE)), long = (X - x) / waves;
      line += `M${x} ${middle}${`q${long / 4} ${-STRUCTURE * 0.85} ${long / 2} 0t${long / 2} 0`.repeat(waves)}`;
    } else if (code(c) === SS_SHEET) {
      const head = X - 7;
      arrows += `M${x} ${middle - 2.5}H${head}V${middle - 5}L${X} ${middle}L${head} ${middle + 5}V${middle + 2.5}H${x}Z`;
    } else if (code(c) === SS_COIL) line += `M${x} ${middle}H${X}`;
    c = end;
  }
  return { line, arrows };
}

/** Whether it starts open: as `read` gives it, closed with any other value or none, or when it cannot be read. */
export function openFrom(read: () => string | null): boolean {
  try {
    return read() === "open";
  } catch {
    return false;
  }
}

/** A row's name, its chain after its object with several shown (else ""), and what a press on it does. The two are apart: the
 * object's is cut at its end where there is no room, the chain's, that tells the rows of one object, is not. */
export function rowName({ name, kind }: Pick<SequenceRow, "name" | "kind">, object: string | null):
  { object: string; name: string; title: string } {
  const whose = [object, name].filter(Boolean).join(" ");
  const title = kind ? `Select chain ${whose}` : whose ? `Select the ligands of ${whose}` : "Select the ligands";
  return { object: object ?? "", name: kind || name ? name : "ligands", title };
}

type Place = { row: number; column: number };

/** A press on the letters: the table it was on, where it began and is now, and the residues from one to the other. */
interface Press {
  readonly id: number;
  readonly scene: Scene;
  readonly table: Sequence;
  readonly from: Place;
  to: Place;
  residues: readonly number[];
  /** Whether it selects those, as it ends: not when Shift or Ctrl had something to do, nor until that is known. */
  plain: boolean;
}

export function mountSequence({ session, dispatch, inTurn, colours }: SequenceOptions): SequenceStrip {
  const box = $("sequence"), scroller = $("sequence-scroll"), table = $("sequence-table"), none = $("sequence-none");
  const toggle = $<HTMLButtonElement>("sequence-toggle"), arrow = $("sequence-arrow");
  let scene: Scene | null = null, sequence: Sequence | null = null, codes: Uint8Array | null = null;
  let objects = session.objects, name = 0;
  /** Each band's ruler, and each row by what holds its cells, made with the table, a scroll drawing anew what they hold; and
   * where each row is. */
  let rulers: HTMLElement[] = [], lines: HTMLElement[] = [], tops: number[] = [];
  /** Per residue, whether some atom of it is selected, and whether it is in the part dragged over. */
  let lit = new Uint8Array(0), dragged: ReadonlySet<number> = new Set();
  /** The residue pressed last, while the selection is the one its line made. */
  let anchor: { readonly residue: number; readonly selection: unknown } | null = null;
  let drag: Press | null = null;
  let drawnColours: ColoursDrawn = { atoms: null, ribbon: null }, asked = false, sending = false;
  const isOpen = () => !box.hidden;

  /** The rows in sight and the columns, drawn anew. */
  const draw = () => {
    asked = false;
    if (!isOpen() || !scene || !sequence) return;
    const { rows, bands, letters, guide, width } = sequence, { atoms, ribbon } = drawnColours;
    const from = Math.max(0, Math.floor(scroller.scrollLeft / COLUMN) - AROUND);
    const to = Math.min(width, Math.ceil((scroller.scrollLeft + scroller.clientWidth) / COLUMN) + AROUND);
    const at = (element: HTMLElement, column: number) => {
      element.style.left = `${name + column * COLUMN}px`;
      return element;
    };
    const colour = (r: number) => (ribbon?.drawn[r] ? css(ribbon.colors[r]) : atoms ? css(atoms[guide[r]]) : "");
    const cell = (r: number, column: number, words: string, className: string) => {
      const made = at(make("span", `${className}${lit[r] ? " lit" : ""}${dragged.has(r) ? " dragged" : ""}`, {}, words), column);
      made.style.setProperty("--colour", colour(r));
      made.title = said(r);
      return made;
    };
    // The numbers go under the corner, over the names, as the letters go under the names.
    rulers.forEach((ruler, b) => ruler.replaceChildren(ruler.children[0], ...ruled(bands[b]).filter((c) => c >= from && c < to)
      .map((c) => at(make("span", "seq-number", {}, String(bands[b][c])), c))));
    lines.forEach((held, k) => {
      const made: (Element | string)[] = [], row = rows[k], { cells, ligands } = row;
      if (tops[k] + ROW < scroller.scrollTop || tops[k] > scroller.scrollTop + scroller.clientHeight) {
        held.replaceChildren();
        return;
      }
      if (codes && row.kind === "protein") {
        const paths = structurePaths(row, codes, from, to), svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("width", String(cells.length * COLUMN));
        svg.setAttribute("height", String(STRUCTURE));
        for (const [kind, d] of Object.entries(paths)) {
          const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
          path.setAttribute("class", `seq-${kind}`);
          path.setAttribute("d", d);
          svg.append(path);
        }
        svg.style.left = `${name}px`;
        made.push(svg);
      }
      for (let c = from; c < Math.min(to, cells.length); c++) {
        if (cells[c] >= 0) made.push(cell(cells[c], c, letters[cells[c]], "seq-cell"));
        else if (cells[c] === MISSING) made.push(at(make("span", "seq-missing", { title: "not in the structure" }, "·"), c));
      }
      for (const l of ligands) {
        if (l.column >= to || l.column + l.width <= from) continue;
        const ligand = cell(l.residue, l.column, l.words, "seq-cell seq-ligand");
        ligand.style.width = `${l.width * COLUMN}px`;
        made.push(ligand);
      }
      held.replaceChildren(...made);
    });
  };
  const ask = () => {
    if (asked) return;
    asked = true;
    requestAnimationFrame(draw);
  };

  /** A residue as its title says it: `MET A 343`. */
  function said(r: number): string {
    const { names } = scene!.header;
    return [names.residues[scene!.residueNames[r]], names.chains[scene!.residueChains[r]].trim(), residueNumber(scene!, r)]
      .filter(Boolean).join(" ");
  }

  /** Per residue of a scene, whether some atom of it is selected now. */
  const litIn = (on: Scene): Uint8Array<ArrayBuffer> => {
    const out = new Uint8Array(on.header.residues), { selection } = session;
    if (selection?.scene !== on) return out;
    for (let i = 0; i < selection.mask.length; i++) if (selection.mask[i]) out[on.residueIndex[i]] = 1;
    return out;
  };
  const light = () => { lit = scene ? litIn(scene) : new Uint8Array(0); };
  /** Scroll until the place is in sight, some columns before it: only when it is not. */
  const reveal = ({ row, column }: Place) => {
    const x = column * COLUMN, y = tops[row] - RULER, wide = scroller.clientWidth - name, high = scroller.clientHeight - RULER;
    if (x < scroller.scrollLeft || x + COLUMN > scroller.scrollLeft + wide) scroller.scrollLeft = Math.max(0, x - MARGIN * COLUMN);
    if (y < scroller.scrollTop || y + ROW > scroller.scrollTop + high) scroller.scrollTop = y;
  };
  /** Bring the first residue lit in sight, when none is: a letter whole, or a whole column of a ligand's words, between the
   * ruler, the names and the ends of the box, whatever of the rest of its row is out. */
  const revealLit = () => {
    if (!sequence) return;
    const from = Math.ceil(scroller.scrollLeft / COLUMN), to = Math.floor((scroller.scrollLeft + scroller.clientWidth - name) / COLUMN);
    let first: Place | null = null;
    for (const [row, { band, cells, ligands }] of sequence.rows.entries()) {
      const lits = ligands.filter((l) => lit[l.residue]).map((l) => ({ column: l.column, end: l.column + l.width }));
      cells.forEach((r, c) => { if (r >= 0 && lit[r]) lits.push({ column: c, end: c + 1 }); });
      if (lits.length === 0) continue;
      const top = tops[row] + STRUCTURE, over = rulers[band].hidden ? 0 : RULER;
      const high = top >= scroller.scrollTop + over && top + LETTERS <= scroller.scrollTop + scroller.clientHeight;
      if (high && lits.some(({ column, end }) => Math.max(column, from) < Math.min(end, to))) return;
      first ??= { row, column: lits.reduce((least, { column }) => Math.min(least, column), Infinity) };
    }
    if (first) reveal(first);
  };

  /** The table of what is installed, made anew: closed, nothing is made, and the one there was is let go. */
  const read = () => {
    if (!isOpen()) {
      if (scene) table.replaceChildren();
      [scene, sequence, codes, drag, drawnColours] = [null, null, null, null, { atoms: null, ribbon: null }];
      [rulers, lines, tops] = [[], [], []];
      return;
    }
    scene = session.installed;
    objects = session.objects;
    drag = null;
    dragged = new Set();
    sequence = scene ? sequenceOf(scene, (k) => objects[k]?.visible ?? true) : null;
    codes = scene ? secondaryStructure(scene) : null;
    const rows = sequence?.rows ?? [], several = new Set(rows.map((row) => row.object)).size > 1;
    const names = rows.map((row) => rowName(row, several ? scene?.header.objects?.[row.object] ?? null : null));
    none.hidden = rows.length > 0;
    none.textContent = scene ? "No protein, nucleic acid or ligand here" : "Nothing open";
    scroller.hidden = rows.length === 0;
    name = Math.min(120, Math.max(30, ...names.map((row) => 16 + [row.object, row.name].filter(Boolean).join(" ").length * 8)));
    table.style.width = `${name + (sequence?.width ?? 0) * COLUMN}px`;
    // A band is a box: its ruler stays at the top of what is in sight while the band is.
    const boxes = (sequence?.bands ?? []).map(() => make("div", "seq-band"));
    rulers = boxes.map((band, b) => {
      const ruler = make("div", "seq-ruler"), corner = make("div", "seq-corner");
      corner.style.width = `${name}px`;
      ruler.append(corner);
      ruler.hidden = sequence!.bands[b].length === 0;
      band.append(ruler);
      return ruler;
    });
    let y = 0;
    tops = rows.map((row, k) => {
      if (row.band !== rows[k - 1]?.band && !rulers[row.band].hidden) y += RULER;
      return (y += ROW) - ROW;
    });
    lines = rows.map((row, k) => {
      const line = make("div", "seq-row"), held = make("div", "seq-held");
      const label = make("button", "seq-name", { type: "button" }), { object, name: chain, title } = names[k];
      if (object) label.append(make("span", "seq-object", {}, object));
      label.append(make("span", "seq-chain", {}, object ? ` ${chain}` : chain));
      label.title = title;
      label.style.width = `${name}px`;
      label.addEventListener("click", () => pressName(k));
      line.append(held, label);
      boxes[row.band].append(line);
      return held;
    });
    table.replaceChildren(...boxes);
    drawnColours = scene ? colours(scene) : { atoms: null, ribbon: null };
    light();
    revealLit();
    draw();
  };

  /** Do what a press on this scene does, a line of its own at most, in its turn (a run's frame may be without its water): it
   * finds the selection that what waited before it left, and its line runs there and then. Nothing, when another scene was
   * installed meanwhile: its residues are others. Whether it waits. */
  const turn = (on: Scene, act: () => void): boolean => {
    const go = () => { if (session.installed === on) act(); };
    if (inTurn(go)) return true;
    go();
    return false;
  };
  /** Run a line, in the press's turn, after which the residue is what a press with Shift goes from. */
  const send = (line: string, residue: number | null) => {
    sending = true;
    try {
      dispatch(line);
    } finally {
      sending = false;
    }
    anchor = residue === null ? null : { residue, selection: session.selection };
  };
  /** What a press with Shift goes from: the residue pressed last, or the one residue selected elsewhere. */
  const from = (sequence: Sequence, lit: Uint8Array): Place | null => {
    if (anchor && anchor.selection === session.selection) return placeOf(sequence, anchor.residue);
    return session.selection?.residues === 1 ? placeOf(sequence, lit.indexOf(1)) : null;
  };
  /** The place under the pointer, whether something is there or not. */
  const under = (e: PointerEvent): Place => {
    const { left, top } = table.getBoundingClientRect(), y = e.clientY - top;
    return { row: tops.filter((start) => start <= y).length - 1, column: Math.floor((e.clientX - left - name) / COLUMN) };
  };
  const residueAt = ({ rows }: Sequence, { row, column }: Place): number => (rows[row] ? cellAt(rows[row], column) : EMPTY);
  const sameBand = ({ rows }: Sequence, a: Place, b: Place): boolean => rows[a.row]?.band === rows[b.row]?.band;
  /** Do what Shift and Ctrl (`more`) say of a press, by the selection there is in its turn: whether they had something to do. */
  const modified = ({ scene: on, table: shown, from: place }: Press, shift: boolean, more: boolean): boolean => {
    const lit = litIn(on), start = shift ? from(shown, lit) : null, residue = residueAt(shown, place);
    if (start && sameBand(shown, start, place)) {
      const text = residuesText(on, between(shown, start, place));
      send(pressedLine(text, more && session.selection ? "add" : "select"), residueAt(shown, start));
      return true;
    }
    if (!more || !session.selection) return false;
    send(pressedLine(residuesText(on, [residue]), lit[residue] ? "take" : "add"), residue);
    return true;
  };
  const pressName = (k: number) => {
    const row = sequence?.rows[k], on = scene;
    if (!on || !row) return;
    const residues = [...row.cells.filter((r) => r >= 0), ...row.ligands.map((l) => l.residue)];
    turn(on, () => send(pressedLine(residuesText(on, residues), "select"), null));
    reveal({ row: k, column: Math.max(0, row.cells.findIndex((r) => r >= 0)) });
    draw();
  };

  table.addEventListener("pointerdown", (e) => {
    // A name has its own press, and a ruler none: it may lie over a row, or under the last of the band before.
    if (e.button !== 0 || (e.target as HTMLElement).closest(".seq-name, .seq-ruler")) return;
    if (!scene || !sequence) return;
    const place = under(e), residue = residueAt(sequence, place), shift = e.shiftKey, more = e.ctrlKey || e.metaKey;
    if (residue < 0) return;
    e.preventDefault();
    const press: Press = { id: e.pointerId, scene, table: sequence, from: place, to: place, residues: [residue], plain: !shift && !more };
    if (!press.plain) {
      const waits = turn(scene, () => {
        press.plain = !modified(press, shift, more);
        if (press.plain || drag !== press) return;
        drag = null;
        dragged = new Set();
        draw();
      });
      if (!waits && !press.plain) return;
    }
    // While it waits it is dragged as a plain one: whether it is one is known in its turn, before that of its end.
    drag = press;
    dragged = new Set(press.residues);
    try {
      table.setPointerCapture(e.pointerId);
    } catch {
      // a synthetic event has no active pointer to capture
    }
    draw();
  });
  table.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const place = under(e), to = { row: Math.max(0, place.row), column: Math.max(0, place.column) };
    if (!sameBand(drag.table, drag.from, to)) return;
    if (to.row === drag.to.row && to.column === drag.to.column) return;
    drag.to = to;
    drag.residues = between(drag.table, drag.from, to);
    dragged = new Set(drag.residues);
    draw();
  });
  const release = (e: PointerEvent, selects: boolean) => {
    if (!drag || e.pointerId !== drag.id) return;
    const press = drag, { scene: on, table: shown, residues } = press;
    drag = null;
    dragged = new Set();
    if (selects && residues.length > 0) {
      turn(on, () => {
        if (press.plain) send(pressedLine(residuesText(on, residues), "select"), residueAt(shown, press.from));
      });
    }
    draw();
  };
  table.addEventListener("pointerup", (e) => release(e, true));
  table.addEventListener("pointercancel", (e) => release(e, false));
  // On a Mac a press with Ctrl asks for the browser's menu too, over what it adds.
  table.addEventListener("contextmenu", (e) => { if (e.ctrlKey) e.preventDefault(); });
  // A mouse's wheel goes along the rows while they are all in sight; with Ctrl it is the browser's, that zooms the page.
  scroller.addEventListener("wheel", (e) => {
    if (e.ctrlKey || e.deltaX !== 0 || e.shiftKey || scroller.scrollHeight > scroller.clientHeight + 1) return;
    e.preventDefault();
    scroller.scrollLeft += e.deltaY;
  }, { passive: false });
  scroller.addEventListener("scroll", ask, { passive: true });
  new ResizeObserver(ask).observe(scroller);

  session.on("objects", read);
  // A scene installed tells its objects first: the table is made then, once.
  session.on("scene", () => { if (scene !== session.installed || objects !== session.objects) read(); });
  session.on("selection", () => {
    if (!isOpen()) return;
    light();
    if (!sending) revealLit();
    draw();
  });

  const setOpen = (open: boolean) => {
    box.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.title = open ? "Close the sequence" : "Open the sequence, to select along the chains";
    arrow.textContent = open ? "▾" : "▴";
    read();
  };
  const show = (on: boolean | null): string => {
    if (on !== null && on !== isOpen()) {
      setOpen(on);
      try {
        localStorage.setItem(SEQUENCE_KEY, on ? "open" : "closed");
      } catch {
        // It opens and closes the same; only the next visit does not know.
      }
    }
    return `sequence ${isOpen() ? "on" : "off"}`;
  };
  toggle.addEventListener("click", () => dispatch(`ui sequence ${isOpen() ? "off" : "on"}`));
  setOpen(openFrom(() => localStorage.getItem(SEQUENCE_KEY)));
  return {
    show, open: isOpen,
    follow: () => {
      if (!isOpen() || !scene || scene !== session.installed) return;
      const now = colours(scene);
      if (now.atoms === drawnColours.atoms && now.ribbon?.colors === drawnColours.ribbon?.colors
        && now.ribbon?.drawn === drawnColours.ribbon?.drawn) return;
      drawnColours = now;
      ask();
    },
  };
}
