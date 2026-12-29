// The picking commands: what a click on an atom does, and the level it selects at.
//
//   level [auto|atom|residue|chain|molecule|object] · pick N [toggle] · pick none · widen
//
// `pick N` picks atom N of the installed scene (from 0), as a click on it does, and replaces the selection with the
// level's expression for it, legible ('chain A and resn HIS and resi 57') when that selects exactly the atoms of the
// index form ('byres index N'), else the index form; with `toggle` (Shift+click) it removes that from the selection
// when atom N is selected, else adds it. The text saved follows the `selected` substitution: '(SAVED TEXT) or EXPR',
// '(SAVED TEXT) and not EXPR' (EXPR in parentheses when it joins terms by 'and'). `widen` replaces the
// selection with the first of `byres selected`, `bymol selected`, `bychain selected` and `byobject selected` that
// selects more atoms, saved as 'byres (SAVED TEXT)'. No DOM here.
import { CommandError } from "./grammar.ts";
import { atomInfo, atomLabel, objectOf, residueNumber, type Scene } from "../core/scene.ts";
import { evaluateSelection, parseSelection, selectAtoms, selectionSummary } from "../core/select.ts";
import type { Commands } from "./commands.ts";
import type { Session } from "./session.ts";

/** The levels a pick selects at; auto is residue on protein and nucleic atoms, molecule on any other. */
export const LEVELS = ["auto", "atom", "residue", "chain", "molecule", "object"] as const;
export type Level = (typeof LEVELS)[number];

/** What the picking commands need of the view: the session, and the level (auto at first), which `level` sets. */
export interface PickHost {
  readonly session: Session;
  level: Level;
}

/** The prefix of each level's index form, before 'index N'. */
const PREFIX: Record<Exclude<Level, "auto">, string> = {
  atom: "", residue: "byres ", chain: "bychain ", molecule: "bymol ", object: "byobject ",
};

/** The categories auto selects a residue of. */
const POLYMERS = new Set(["protein", "nucleic"]);

/** Whether two masks select the same atoms. */
function sameAtoms(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if ((a[i] !== 0) !== (b[i] !== 0)) return false;
  return true;
}

/** The atoms the text selects on the scene, or null when it is not a selection. */
function atomsOf(scene: Scene, text: string): Uint8Array | null {
  try {
    return selectAtoms(scene, text);
  } catch {
    return null;
  }
}

/**
 * The legible expression for atom i at the level (not auto), as a chemist writes it: 'chain A and resn HIS and resi
 * 57' (residue), '… and name CA' (atom), 'chain A' (chain), the residue's text or 'bymol (RESIDUE TEXT)' (molecule),
 * 'object NAME' (object); no chain term for a blank chain ID, and 'object NAME and ' first in a scene of two or more
 * objects. Null when there is none: an object pick on a scene without objects, a chain pick on a blank chain ID.
 */
function legibleExpression(scene: Scene, i: number, at: Exclude<Level, "auto">, index: Uint8Array): string | null {
  const { atom, residue, chain } = atomInfo(scene, i), number = residueNumber(scene, scene.residueIndex[i]);
  const objects = scene.header.objects ?? [];
  const k = objectOf(scene, i);
  const object = k >= 0 ? objects[k] : null; // the object it is of (its owner)
  if (at === "object") return object === null ? null : `object ${object}`;
  const chainTerm = chain.trim() ? `chain ${chain}` : null;
  const residueText = `${chainTerm ? `${chainTerm} and ` : ""}resn ${residue} and resi ${number}`;
  let core: string;
  if (at === "residue") core = residueText;
  else if (at === "atom") core = `${residueText} and name ${atom}`;
  else if (at === "chain") {
    if (!chainTerm) return null;
    core = chainTerm;
  } else {
    // The molecule: the residue's text when it is that one residue.
    const own = atomsOf(scene, `byres index ${i}`);
    core = own && sameAtoms(own, index) ? residueText : `bymol (${residueText})`;
  }
  return objects.length > 1 && object !== null ? `object ${object} and ${core}` : core;
}

/**
 * What a pick of atom i selects at the level: its text, and its atoms. The text is the legible expression
 * (legibleExpression) when it selects exactly the atoms of the index form ('byres index 12', 'bymol index 12', …)
 * on the scene; else the index form (two residues of one name, chain and number). auto is residue on protein and
 * nucleic atoms, molecule on any other.
 */
function levelSelection(scene: Scene, i: number, level: Level): { text: string; mask: Uint8Array } {
  const at = level === "auto"
    ? (POLYMERS.has(scene.header.categories[scene.categories[i]] ?? "") ? "residue" : "molecule")
    : level;
  const text = `${PREFIX[at]}index ${i}`;
  const mask = selectAtoms(scene, text);
  const legible = legibleExpression(scene, i, at, mask);
  const atoms = legible === null ? null : atomsOf(scene, legible);
  return legible !== null && atoms && sameAtoms(atoms, mask) ? { text: legible, mask } : { text, mask };
}

/** The expression that selects atom i of the scene at the level, e.g. 'chain A and resn HIS and resi 57'. */
export function levelExpression(scene: Scene, i: number, level: Level): string {
  return levelSelection(scene, i, level).text;
}

/** The words of a line, each with where it starts. */
function words(line: string): { text: string; at: number }[] {
  return Array.from(line.matchAll(/\S+/g), (m) => ({ text: m[0], at: m.index ?? 0 }));
}

type PickArgs = { kind: "none" } | { kind: "atom"; n: number; at: number; toggle: boolean };

/** What `widen` tries, in order: the first that selects more atoms than the selection replaces it. */
export const WIDENINGS = ["byres", "bymol", "bychain", "byobject"] as const;

/** Register `level`, `pick` and `widen`, acting on the host's session. */
export function registerPickCommands(commands: Commands, host: PickHost): void {
  commands.register<Level | null>({
    name: "level",
    usage: "level [auto|atom|residue|chain|molecule|object]",
    summary: "Sets what a click on an atom selects, or says what it is.",
    parse: (line) => {
      const args = words(line).slice(1);
      if (args.length === 0) return null;
      const name = args[0].text.toLowerCase();
      const level = LEVELS.find((l) => l === name);
      if (!level || args.length > 1) {
        throw new CommandError("'level' takes auto, atom, residue, chain, molecule or object", args[level ? 1 : 0].at);
      }
      return level;
    },
    run: (level) => {
      if (level !== null) host.level = level;
      return `level ${host.level}`;
    },
  });

  commands.register<PickArgs>({
    name: "pick",
    usage: "pick N [toggle] · pick none",
    summary: "Picks the atom N and selects it at the pick level, toggled into the selection, or clears both.",
    parse: (line) => {
      const args = words(line).slice(1);
      if (args.length === 1 && args[0].text.toLowerCase() === "none") return { kind: "none" };
      const index = args.length > 0 && /^\d+$/.test(args[0].text);
      const toggle = args.length === 2 && args[1].text.toLowerCase() === "toggle";
      if (index && (args.length === 1 || toggle)) {
        return { kind: "atom", n: Number(args[0].text), at: args[0].at, toggle };
      }
      const wrong = !index ? args[0] : args.length === 2 ? args[1] : args[2];
      throw new CommandError("'pick' takes an atom index (from 0), then toggle, or none", wrong ? wrong.at : line.length);
    },
    run: (args) => {
      const { session } = host;
      if (args.kind === "none") {
        session.setPick(null);
        session.clearSelection();
        return "pick cleared";
      }
      const { n, at, toggle } = args;
      const scene = session.installed;
      if (!scene) throw new CommandError("no scene is shown", at);
      if (n >= scene.header.atoms) throw new CommandError(`there is no atom ${n}: the scene has ${scene.header.atoms} atoms`, at);
      const picked = levelSelection(scene, n, host.level), expr = picked.text;
      let mask = picked.mask, text = expr;
      const saved = session.selection;
      if (toggle && saved && saved.scene === scene) {
        const remove = saved.mask[n] !== 0;
        const own = mask;
        mask = saved.mask.map((v, i) => (remove ? v && !own[i] : v || own[i]) ? 1 : 0);
        // 'not' takes one term: a legible expression joined by 'and' goes in parentheses after it.
        const negated = parseSelection(expr).kind === "and" ? `(${expr})` : expr;
        text = remove ? `(${saved.text}) and not ${negated}` : `(${saved.text}) or ${expr}`;
      }
      const { atoms, residues } = selectionSummary(scene, mask);
      session.setPick(n);
      session.setSelection({ scene, mask, atoms, residues, text });
      return `picked ${atomLabel(scene, n)} · select · ${atoms} atoms · ${residues} residues`;
    },
  });

  commands.register<number>({
    name: "widen",
    usage: "widen",
    summary: "Widens the selection to its residues, molecules, chains or objects, the first that adds atoms.",
    parse: (line) => {
      const [name, extra] = words(line);
      if (extra) throw new CommandError("'widen' takes nothing after it", extra.at);
      return name ? name.at : 0;
    },
    run: (at) => {
      const { session } = host;
      const scene = session.installed, saved = session.selection;
      if (!scene || !saved || saved.scene !== scene) throw new CommandError("there is no selection", at);
      for (const by of WIDENINGS) {
        const mask = evaluateSelection(parseSelection(`${by} selected`), scene, { selected: saved.mask });
        const { atoms, residues } = selectionSummary(scene, mask);
        if (atoms <= saved.atoms) continue;
        session.setSelection({ scene, mask, atoms, residues, text: `${by} (${saved.text})` });
        return `select · ${atoms} atoms · ${residues} residues`;
      }
      return "widen: nothing larger";
    },
  });
}
