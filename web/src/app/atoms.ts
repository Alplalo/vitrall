// The atoms as drawn: the radii build() gives for the installed scene (cached), their uploads, and the redraws in a new
// style or with the rules: the actions the commands' hosts run on the view. With them, the cartoon: the residues build()
// marks as cartoon, drawn with core/cartoon.ts's mesh, rebuilt on each trajectory frame. Framing what is drawn is
// app/framing.ts's, picking it app/picking.ts's.
import type { Camera } from "../core/camera.ts";
import { cartoonMesh, type CartoonMesh, ribbonOpacities } from "../core/cartoon.ts";
import { glassOf, sticksOf } from "../core/coordination.ts";
import type { Loaded } from "./content.ts";
import { createFraming, type Framing, type FramingHost, ribbonAnchors } from "./framing.ts";
import { build, type Built, drawAsLicorice } from "../core/palette.ts";
import type { Renderer } from "../gpu/renderer.ts";
import type { Scene } from "../core/scene.ts";
import { secondaryStructure } from "../core/secondary.ts";
import type { Rule, RuleSetting, Style } from "../core/style.ts";
import { type PoseBrowser, reachBounds } from "../session/pose_browser.ts";
import type { Session } from "../session/session.ts";

// For the tests, that import it from here.
export { ribbonAnchors };

/** What the atoms as drawn need of the view: what framing them does (app/framing.ts), and the rest. */
export interface AtomsHost extends Pick<FramingHost, "camera" | "aspect" | "loaded"> {
  readonly renderer: Renderer;
  /** The installed scene, the style, the rules and the pick. */
  readonly session: Session;
  /** The pose browser open, or null: a restyle frames its scene as drawn now. */
  poseBrowser(): PoseBrowser | null;
  /** On a frame, or a place, a residue gained or lost its ribbon: what is drawn changed, with no event of the Session. */
  ribbonsChanged?(): void;
}

export interface Atoms extends Framing {
  /**
   * The renderer as the hosts installing scenes (openings, objects added or closed) use it: its setAtoms uploads the
   * installed scene as the scene's installation built it (the cartoon's undrawn residues as licorice) when it is
   * given that scene's atoms in the session's style with its rules; anything else goes to the renderer as given.
   */
  readonly renderer: Renderer;
  /** The radii (with the positions' layout of build()'s atoms) of the scene as drawn now, cached until any changes. */
  drawnAtoms(scene: Scene): Float32Array;
  /** The residues of the scene drawn as ribbons now (one byte per residue), null when none are: cached as those radii. */
  drawnRibbons(scene: Scene): Uint8Array | null;
  /** The scene's residues drawn as ribbons now, and their colours, or null when none are. */
  ribbonColours(scene: Scene): { readonly drawn: Uint8Array; readonly colors: Uint32Array } | null;
  /** The opacities of the scene's atoms as uploaded last, one each: null when all are opaque, or none were. */
  drawnOpacities(scene: Scene): Float32Array | null;
  /**
   * What an opening frames: the bounds build() gave for the scene in the style with the rules, taking in the licorice
   * of the cartoon's undrawn residues. The bounds given, as they are, when no atom is set to cartoon; else those of
   * the atoms uploaded on installing the scene, when they were built in that style with those rules, or of a build
   * with its licorice.
   */
  framedBounds(scene: Scene, style: Style, rules: readonly Rule[], bounds: Built["bounds"]): Built["bounds"];
  /**
   * What a pose browser's Frame (without a receptor) frames for its loaded scene: the loaded scene with its
   * bounds as framedBounds gives them in the session's style (with its rules when the scene is the installed one), so
   * the licorice of the cartoon's undrawn residues is taken in after any objects were added or closed. The loaded
   * scene, as it is, when no atom is set to cartoon.
   */
  framedLoaded(loaded: Loaded): Loaded;
  /**
   * The camera as the objects view uses it: the camera itself, except that growing its clipping range (setting
   * camera.extent, as pose_browser's reachBounds does for an object added, and only then) grows it further to the
   * bounds of the atoms the installed scene's installation built and uploaded last, the licorice of the cartoon's
   * undrawn residues included, which the added object's own plain build leaves out. Nothing more when no atom is set
   * to cartoon, or when anything else was drawn since; the camera's target and distance stay.
   */
  readonly objectsCamera: Camera;
  /** Keep what build() gave for a scene in a style with the rules (a pose drawn): its radii are the cache. */
  keepDrawn(scene: Scene, style: Style, rules: readonly Rule[], atoms: Float32Array): void;
  /** Forget the radii cached for the scene installed before. */
  resetDrawn(): void;
  /**
   * The bounds restyle() gives a pose browser, with nothing drawn again: those build() gives now for the scene, the
   * installed one, in the session's style with its rules, taking in the licorice of the cartoon's undrawn residues. What
   * is hidden is not in them.
   */
  builtBounds(scene: Scene): Built["bounds"];
  /** Draw the installed scene again in the style (the session's by default) with the rules, and with its bonds as they are
   * now, others than those uploaded or not; the camera stays. */
  restyle(style?: Style): void;
  /** How many times restyle() has redrawn the atoms. */
  readonly redraws: number;
  /** Add a rule on the atoms of the mask (on the installed scene), with the text that selected them, and redraw. */
  addRuleOn(setting: RuleSetting, text: string, mask: Uint8Array): void;
  /** Remove the k-th rule as listed (from 0), and redraw. */
  removeRule(k: number): void;
  /** What Reset styles does: no rules, and the atoms redrawn. */
  resetRules(): void;
  /**
   * Draw these atoms of a scene as the interactions' partners (build()'s partner mask, not a rule: the rules, `remove`,
   * `reset` and undo leave it), or none with null, replacing those given before. Every build of that scene, while it is
   * the installed one, applies it. The installed scene is redrawn when the partners drawn on it change, unless `redraw`
   * is false (another scene about to be installed).
   */
  setPartners(partners: { scene: Scene; mask: Uint8Array } | null, redraw?: boolean): void;
  /** Draw the atoms in the new style, then give it to the session. */
  changeStyle(next: Style): void;
  /**
   * Upload the installed scene (a pose just installed) as build() gives it in the style with the rules, replacing the
   * atoms uploaded before, with its cartoon; returns what was built (the cartoon's undrawn residues as licorice). The
   * scene's installation built it already when it set the cartoon: that build is uploaded, not built again.
   */
  drawAtoms(scene: Scene, style: Style, rules: readonly Rule[]): Built;
  /**
   * A trajectory frame, or a place, moved the installed scene's positions (renderer.setPositions was given them): the
   * cartoon, if any, is rebuilt from them with the same structure and colours. Nothing is built when nothing is cartoon.
   * A residue that gains or loses its geometry has its atoms drawn again (hidden, or as licorice); the picked atom, now
   * hidden, is picked no more. The bounds cached for framing are dropped, with a cartoon drawn or none: the poses' Frame, in
   * the cartoon style, then frames the positions there are.
   */
  followFrame(): void;
}

/** Whether a style with rules puts any atom on the ribbon layer: else build() marks no residue as cartoon. */
export const usesCartoon = (style: Style, rules: readonly Rule[]): boolean =>
  style.representation === "cartoon" || rules.some((r) =>
    (r.kind === "representation" && r.value === "cartoon") || (r.kind === "cartoon" && r.value));

/** The residues marked as cartoon that got no geometry (one byte per residue, 1 such), or null when there are none. */
function undrawn(cartoon: Uint8Array, drawn: Uint8Array): Uint8Array | null {
  let out: Uint8Array | null = null;
  for (let r = 0; r < cartoon.length; r++) {
    if (cartoon[r] && !drawn[r]) (out ??= new Uint8Array(cartoon.length))[r] = 1;
  }
  return out;
}

/** Whether two byte arrays hold the same bytes. */
function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** What a build was made with. */
interface BuiltWith {
  style: Style;
  rules: readonly Rule[];
  /** The partner mask, or null for none. */
  partners: Uint8Array | null;
}

/** The cartoon drawn: what a trajectory frame rebuilds it from. */
interface CartoonDrawn extends BuiltWith {
  scene: Scene;
  /** The scene's secondary structure, its residues drawn as cartoon and their colours: kept across frames. */
  ss: Uint8Array;
  include: Uint8Array;
  colors: Uint32Array;
  /** Per residue, its opacity (Built.cartoonOpacities), or null while the ribbon is opaque. */
  opacities: Float32Array | null;
  /** The residues the mesh gave geometry. */
  drawn: Uint8Array;
}

/** What was built for a scene in a style with the rules. */
interface BuiltFor extends BuiltWith {
  scene: Scene;
  built: Built;
}

/** What was uploaded last for a scene, by any upload or update: what is drawn now. */
interface Uploaded {
  scene: Scene;
  /** The radii (x, y, z, radius each), that `occluders` reads without building anything. */
  atoms: Float32Array;
  /** Their opacities (null when all are opaque), that picking reads. */
  opacities: Float32Array | null;
  /** The whole sticks uploaded last (sticksOf), null when they are not known to be the scene's: a calculation's scene is
   * given other bonds as its pairs of metals are drawn or left out, and as a bond is put, dashed or taken by hand. */
  bonds: Uint32Array | null;
  /** What they were built with; null for atoms uploaded as a host gave them. */
  made: BuiltWith | null;
  /**
   * The bounds of what the installation's upload (or a pose's) uploaded, with its cartoon set: an opening frames them.
   * Null after any other upload or update, and once a scene is installed or a frame moves the atoms.
   */
  bounds: Built["bounds"] | null;
}

/** Create the atoms as drawn, with nothing cached yet; the selection on the installed scene is marked as it changes. */
export function createAtoms(host: AtomsHost): Atoms {
  const { renderer, camera, session } = host;
  /**
   * What build() gives for a scene in a style with the rules: its radii, and the residues drawn as ribbons (those the
   * cartoon gave geometry, null when none; undefined until asked for, when only the radii were kept). Kept until any
   * is replaced.
   */
  let drawn: BuiltWith & { scene: Scene; atoms: Float32Array; ribbons?: Uint8Array | null } | null = null;
  /** The interactions' partners given last (setPartners), or null. */
  let partners: { scene: Scene; mask: Uint8Array } | null = null;
  /** The partner mask a build of the scene applies: the one given for it while it is the installed scene, else null. */
  const partnersOn = (scene: Scene | null): Uint8Array | null =>
    partners && scene && partners.scene === scene && scene === session.installed &&
      partners.mask.length === scene.header.atoms ? partners.mask : null;
  /** The cartoon drawn now, or null when none is. */
  let cartoon: CartoonDrawn | null = null;
  /**
   * What the scene's installation built, in the style and with the rules it was installed with, when any atom is set
   * to cartoon (its undrawn residues as licorice): the upload that follows the installation uploads it, once.
   */
  let installedBuilt: BuiltFor | null = null;
  /** What was uploaded last, or null when it was not the installed scene's. */
  let uploaded: Uploaded | null = null;
  /**
   * Keep what was just uploaded (null: atoms that are not the installed scene's): every upload and every update of the
   * atoms says it here, and nowhere else. An update uploads no sticks (`bonds` null): those uploaded for the scene
   * before stay. What was built is the cache of drawnAtoms() too, with the ribbons of the cartoon set now.
   */
  const setUploaded = (now: Uploaded | null): void => {
    uploaded = now && { ...now, bonds: now.bonds ?? bondsUploaded(now.scene) };
    if (!now?.made) return;
    const { style, rules, partners: mask } = now.made;
    drawn = { scene: now.scene, style, rules, partners: mask, atoms: now.atoms, ribbons: ribbonsNow(now.scene) };
  };
  /** The whole sticks uploaded last for the scene, or null when none are known. */
  const bondsUploaded = (scene: Scene): Uint32Array | null => (uploaded?.scene === scene ? uploaded.bonds : null);
  /** Forget the bounds uploaded: another scene is installed, or the positions moved. What is drawn stays known. */
  const forgetBounds = () => {
    if (uploaded) uploaded.bounds = null;
  };

  /**
   * The scene's secondary structure, cached per scene: while a trajectory is open, the installation computes it from
   * the positions the scene was installed with (before a frame moves them, and before a selection or the cartoon reads
   * it), so every reader shares those codes.
   */
  const structureOf = (scene: Scene): Uint8Array => secondaryStructure(scene);
  /** build() with the partner mask given (null for none), the scene's secondary structure first taken (cached) when
   * any atom is set to cartoon. */
  const built = (scene: Scene, style: Style, rules: readonly Rule[], mask: Uint8Array | null): Built => {
    if (usesCartoon(style, rules)) structureOf(scene);
    return build(scene, style, rules, mask);
  };
  /**
   * The cartoon of what was built (with the partner mask given), from the scene's positions now, or null when no
   * residue is drawn as cartoon; the residues it gave no geometry are drawn in their atoms' representations instead,
   * licorice for those set to cartoon (in place in `b`).
   */
  const meshOf = (scene: Scene, style: Style, rules: readonly Rule[], b: Built,
                  mask: Uint8Array | null): CartoonMesh | null => {
    if (!b.cartoon.includes(1)) return null;
    const mesh = ribbonOpacities(cartoonMesh(scene, scene.positions, structureOf(scene), b.cartoon, b.cartoonColors),
      b.cartoonOpacities);
    const alone = undrawn(b.cartoon, mesh.drawn);
    if (alone) drawAsLicorice(scene, style, rules, b, alone, mask);
    return mesh;
  };
  /** Remove the cartoon drawn, its buffers destroyed. */
  const dropCartoon = () => {
    if (cartoon) renderer.setCartoon(null);
    cartoon = null;
  };
  /** Draw this cartoon (or none) for what was built (with the partner mask given). */
  const setCartoon = (scene: Scene, style: Style, rules: readonly Rule[], mask: Uint8Array | null, b: Built,
                      mesh: CartoonMesh | null) => {
    if (!mesh) return dropCartoon();
    cartoon = { scene, style, rules, partners: mask, ss: structureOf(scene), include: b.cartoon,
      colors: b.cartoonColors, opacities: b.cartoonOpacities, drawn: mesh.drawn };
    renderer.setCartoon(mesh);
  };
  /** Build the scene in the style with the rules (and its partners, if any), and draw its cartoon (or none); returns
   * what was built. */
  const buildDrawn = (scene: Scene, style: Style, rules: readonly Rule[]): Built => {
    const mask = partnersOn(scene);
    const b = built(scene, style, rules, mask);
    setCartoon(scene, style, rules, mask, b, meshOf(scene, style, rules, b, mask));
    return b;
  };
  /** The cartoon drawn now, when it is this scene's, else null. */
  const cartoonOn = (scene: Scene): CartoonDrawn | null => (cartoon && cartoon.scene === scene ? cartoon : null);
  /** The residues of the installed scene drawn as ribbons now, as the cartoon set last gave them (null none). */
  const ribbonsNow = (scene: Scene): Uint8Array | null => cartoonOn(scene)?.drawn ?? null;
  /**
   * Whether atom i is the anchor (ribbonAnchors) of a residue drawn as ribbon (by these ribbons, one byte per residue):
   * a click picks it.
   */
  const ribbonAnchor = (scene: Scene, ribbons: Uint8Array | null | undefined, i: number): boolean => {
    if (!ribbons) return false;
    const r = scene.residueIndex[i];
    return r < ribbons.length && ribbons[r] !== 0 && ribbonAnchors(scene)[r] === i;
  };
  /**
   * Whether the picked atom stays picked through a redraw: it is drawn (radius over 0), or it stood for a ribbon before
   * and still does. An atom drawn before and hidden now is picked no more.
   */
  const stillPicked = (scene: Scene, atoms: Float32Array, before: Uint8Array | null | undefined,
                       after: Uint8Array | null | undefined, i: number): boolean =>
    atoms[i * 4 + 3] > 0 || (ribbonAnchor(scene, before, i) && ribbonAnchor(scene, after, i));

  const drawnAtoms = (scene: Scene): Float32Array => {
    const { style, drawRules: rules } = session; // the rules, and the hiding of the objects not visible
    const mask = partnersOn(scene);
    if (!drawn || drawn.scene !== scene || drawn.style !== style || drawn.rules !== rules || drawn.partners !== mask) {
      const used = scene === session.installed ? rules : [];
      const b = built(scene, style, used, mask);
      // The residues the cartoon leaves out are licorice: picked and framed as such.
      const mesh = meshOf(scene, style, used, b, mask);
      drawn = { scene, style, rules, partners: mask, atoms: b.atoms, ribbons: mesh ? mesh.drawn : null };
    }
    return drawn.atoms;
  };
  /** The residues of the scene drawn as ribbons now (one byte per residue), or null when none are. */
  const drawnRibbons = (scene: Scene): Uint8Array | null => {
    drawnAtoms(scene);
    const d = drawn!;
    if (d.ribbons === undefined) {
      const used = scene === session.installed ? d.rules : [];
      if (!usesCartoon(d.style, used)) {
        d.ribbons = null;
      } else {
        const b = built(scene, d.style, used, d.partners);
        d.ribbons = b.cartoon.includes(1)
          ? cartoonMesh(scene, scene.positions, structureOf(scene), b.cartoon, b.cartoonColors).drawn
          : null;
      }
    }
    return d.ribbons;
  };
  const framedBounds = (scene: Scene, style: Style, rules: readonly Rule[],
                        bounds: Built["bounds"]): Built["bounds"] => {
    if (!usesCartoon(style, rules)) return bounds;
    const u = uploaded, made = u?.made, mask = partnersOn(scene);
    if (u?.bounds && made && u.scene === scene && made.style === style && made.rules === rules &&
        made.partners === mask) return u.bounds;
    return boundsBuilt(scene, style, rules);
  };
  /** The bounds of a build of the scene now, with its partners, if any. */
  const boundsBuilt = (scene: Scene, style: Style, rules: readonly Rule[]): Built["bounds"] => {
    const mask = partnersOn(scene), b = built(scene, style, rules, mask);
    meshOf(scene, style, rules, b, mask); // the licorice of the residues it gives no geometry
    return b.bounds;
  };
  const framedLoaded = (loaded: Loaded): Loaded => {
    const { style } = session, rules = loaded.scene === session.installed ? session.drawRules : [];
    const bounds = framedBounds(loaded.scene, style, rules, loaded.bounds);
    return bounds === loaded.bounds ? loaded : { ...loaded, bounds };
  };
  const reachUploaded = () => {
    const u = uploaded, scene = session.installed;
    if (u?.bounds && u.scene === scene) reachBounds(camera, u.bounds);
  };
  /** The camera, its extent set growing it to the bounds uploaded too; its methods are the camera's own, unwatched. */
  const objectsCamera = new Proxy(camera, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
    set(target, key, value) {
      const set = Reflect.set(target, key, value, target);
      if (key === "extent") reachUploaded(); // grows the camera itself, not through this proxy
      return set;
    },
  });
  /** What was uploaded last, when it was this scene's, else null. */
  const uploadedOn = (scene: Scene): Uploaded | null =>
    (uploaded?.scene === scene && uploaded.atoms.length === scene.header.atoms * 4 ? uploaded : null);
  const framing = createFraming({ camera, aspect: () => host.aspect(), loaded: () => host.loaded(), drawnAtoms,
    drawnRibbons, cartoon: cartoonOn, uploaded: uploadedOn });

  // The selection light: the atoms of the selection on the installed scene carry its bit in their colours' alpha
  // (uploaded alone, the scene's arrays untouched); a selection on another scene, or none, marks none. A new scene
  // emits 'selection' too, once its selection is carried or cleared: that one event marks it.
  const markSelection = () => {
    const selection = session.selection;
    renderer.setSelected(selection && selection.scene === session.installed ? selection.mask : null);
  };
  session.on("selection", markSelection);

  // A scene installed: the cartoon drawn was the scene's installed before, and goes with its buffers. The new scene's
  // is drawn in the style and with the rules it is installed with (none when no atom is set to cartoon), and what was
  // built is kept for the upload of its atoms that follows. While a trajectory is open, its frames move the
  // positions: the secondary structure is computed (and cached) now, from those it is installed with, before a frame
  // can move them; a selection (`select helix`) and the cartoon then read the same codes on every frame.
  session.on("scene", () => {
    const installed = session.installed;
    if (installed && session.objects.some((o) => o.kind === "trajectory")) secondaryStructure(installed);
    installedBuilt = null;
    forgetBounds();
    if (cartoon && cartoon.scene !== installed) dropCartoon();
    const { style, drawRules: rules } = session;
    if (!installed || !usesCartoon(style, rules)) return dropCartoon();
    installedBuilt = { scene: installed, style, rules, partners: partnersOn(installed),
      built: buildDrawn(installed, style, rules) };
  });

  /**
   * Upload atoms as the renderer's setAtoms does; the installed scene's in the session's style with its rules, as its
   * installation built them (with the licorice of the cartoon's undrawn residues).
   */
  const uploadAtoms = (atoms: Float32Array, colors: Uint32Array, bonds: Uint32Array, sticks: Float32Array,
                       opacities: Float32Array | null = null, partial: Uint32Array | null = null,
                       asked: Uint32Array | null = null, glass: Uint8Array | null = null): void => {
    const ib = installedBuilt, scene = session.installed;
    installedBuilt = null;
    const own = scene !== null && bonds === sticksOf(scene);
    if (ib && own && ib.scene === scene && ib.style === session.style &&
        ib.rules === session.drawRules && ib.partners === partnersOn(scene) && ib.built.atoms.length === atoms.length) {
      const { built: b, style, rules, partners: mask } = ib;
      renderer.setAtoms(b.atoms, b.colors, bonds, b.sticks, b.atomOpacities, partial, asked, glass);
      setUploaded({ scene, atoms: b.atoms, opacities: b.atomOpacities, bonds, made: { style, rules, partners: mask },
        bounds: b.bounds });
      return;
    }
    renderer.setAtoms(atoms, colors, bonds, sticks, opacities, partial, asked, glass);
    setUploaded(own ? { scene, atoms, opacities, bonds, made: null, bounds: null } : null);
  };
  /** The renderer, its setAtoms going through uploadAtoms; anything else is the renderer's own. */
  const installing = new Proxy(renderer, {
    get(target, key) {
      if (key === "setAtoms") return uploadAtoms;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });

  let redraws = 0;
  const restyle = (style: Style = session.style) => {
    // A new style is drawn before the session takes it (and the buttons follow), as the atoms were redrawn first.
    const { installed, drawRules: rules, picked } = session; // the rules, and the hiding of the objects not visible
    if (!installed) return;
    redraws++;
    installedBuilt = null;
    const ribbonsBefore = ribbonsNow(installed);
    const { atoms, colors, sticks, bounds, atomOpacities } = buildDrawn(installed, style, rules);
    const { partial, asked } = installed, bonds = sticksOf(installed), before = bondsUploaded(installed);
    const others = before !== null && before !== bonds; // other bonds: all of it is uploaded again
    if (others) renderer.setAtoms(atoms, colors, bonds, sticks, atomOpacities, partial, asked, glassOf(installed));
    else renderer.updateAtoms(atoms, colors, sticks, atomOpacities);
    setUploaded({ scene: installed, atoms, opacities: atomOpacities, bonds: others ? bonds : null,
      made: { style, rules, partners: partnersOn(installed) }, bounds: null });
    // The picked atom is hidden now (a ribbon's anchor picked stays while its residue is still a ribbon).
    if (picked !== null && !stillPicked(installed, atoms, ribbonsBefore, ribbonsNow(installed), picked)) {
      session.setPick(null);
    }
    // A pose browser frames its scene as drawn now (Frame, without a receptor).
    const b = host.poseBrowser();
    if (b && b.loaded.scene === installed) {
      b.loaded.atomBounds = bounds;
      b.loaded.bounds = bounds;
    }
    camera.version++;
  };

  const followFrame = () => {
    // The bounds cached for framing were those of the positions before: framedBounds builds them again from these, even
    // when the same residues stay ribbons (a helix moved whole), or when none is one (a ligand alone, its style cartoon).
    forgetBounds();
    const c = cartoon;
    if (!c || c.scene !== session.installed) return; // nothing is cartoon: nothing to rebuild
    const mesh = ribbonOpacities(cartoonMesh(c.scene, c.scene.positions, c.ss, c.include, c.colors), c.opacities);
    if (!same(mesh.drawn, c.drawn)) {
      // A residue gained or lost its geometry on this frame: its atoms are drawn again, hidden or in their
      // representations (licorice for those set to cartoon).
      const b = build(c.scene, c.style, c.rules, c.partners);
      const alone = undrawn(b.cartoon, mesh.drawn);
      if (alone) drawAsLicorice(c.scene, c.style, c.rules, b, alone, c.partners);
      installedBuilt = null;
      const picked = session.picked, ribbonsBefore = c.drawn;
      renderer.updateAtoms(b.atoms, b.colors, b.sticks, b.atomOpacities);
      c.drawn = mesh.drawn;
      setUploaded({ scene: c.scene, atoms: b.atoms, opacities: b.atomOpacities, bonds: null,
        made: { style: c.style, rules: c.rules, partners: c.partners }, bounds: null });
      // The picked atom is hidden now (a ribbon's anchor picked stays while its residue is still a ribbon).
      if (picked !== null && !stillPicked(c.scene, b.atoms, ribbonsBefore, mesh.drawn, picked)) session.setPick(null);
      host.ribbonsChanged?.();
    }
    renderer.setCartoon(mesh);
  };

  return {
    ...framing,
    renderer: installing,
    drawnAtoms,
    drawnRibbons,
    ribbonColours: cartoonOn,
    drawnOpacities: (scene) => uploadedOn(scene)?.opacities ?? null,
    framedBounds,
    framedLoaded,
    objectsCamera,
    keepDrawn: (scene, style, rules, atoms) => {
      // drawAtoms cached the residues drawn as ribbons with the radii it uploaded: they are kept with them.
      const same = drawn && drawn.scene === scene && drawn.atoms === atoms ? drawn : null;
      drawn = { scene, style, rules, partners: same ? same.partners : partnersOn(scene), atoms,
        ribbons: same ? same.ribbons : undefined };
    },
    resetDrawn: () => {
      drawn = null;
    },
    builtBounds: (scene) => boundsBuilt(scene, session.style, session.drawRules),
    restyle,
    get redraws() { return redraws; },
    addRuleOn: (setting, text, mask) => {
      session.addRule(setting, text, mask);
      restyle();
    },
    removeRule: (k) => {
      if (k < 0 || k >= session.rules.length) return;
      session.removeRule(k);
      restyle();
    },
    resetRules: () => {
      session.resetRules();
      restyle();
    },
    changeStyle: (next) => {
      restyle(next);
      session.setStyle(next);
    },
    setPartners: (next, redraw = true) => {
      const installed = session.installed, before = partnersOn(installed);
      partners = next;
      if (redraw && installed && partnersOn(installed) !== before) restyle();
    },
    drawAtoms: (scene, style, rules) => {
      // The scene's installation built it in this style with these rules, and set its cartoon: that is uploaded.
      const ib = installedBuilt, mask = partnersOn(scene);
      installedBuilt = null;
      const b = ib && ib.scene === scene && ib.style === style && ib.rules === rules && ib.partners === mask
        ? ib.built
        : buildDrawn(scene, style, rules);
      const bonds = sticksOf(scene);
      renderer.setAtoms(b.atoms, b.colors, bonds, b.sticks, b.atomOpacities, scene.partial, scene.asked, glassOf(scene));
      setUploaded({ scene, atoms: b.atoms, opacities: b.atomOpacities, bonds, made: { style, rules, partners: mask },
        bounds: b.bounds });
      return b;
    },
    followFrame,
  };
}
