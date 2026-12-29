// Skins: how the page looks, apart from what it does. A skin is two stylesheets, its tokens (custom properties on
// :root, `--skin-name` first) and its rules (written over those tokens), linked by the page as #skin-tokens and #skin.
import { $ } from "./dom.ts";

/** The skins known, in order: one today, taller. A new skin is a folder `web/static/skins/NAME/` with tokens.css and
 * skin.css, plus a line here. */
export const SKINS: readonly { name: string; title: string }[] = [
  { name: "taller", title: "Taller" },
];

/** The skin a page starts with when none is asked for. */
const DEFAULT_SKIN = "taller";

/** Where the skin's name is remembered between visits. */
const STORAGE_KEY = "vitrall.skin";

/** The two stylesheets of the skin `name`. */
export function skinHrefs(name: string): { tokens: string; skin: string } {
  return { tokens: `/skins/${name}/tokens.css`, skin: `/skins/${name}/skin.css` };
}

/** Whether `name` is a skin known. */
function known(name: string | null): name is string {
  return name !== null && SKINS.some((s) => s.name === name);
}

/**
 * The skin to start with: the URL's `?skin=NAME` (search is location.search), else the name stored, else "taller";
 * an unknown name (one no longer a skin among them) is skipped.
 */
export function initialSkin(search: string, stored: string | null): string {
  const asked = new URLSearchParams(search).get("skin");
  if (known(asked)) return asked;
  if (known(stored)) return stored;
  return DEFAULT_SKIN;
}

/** The skin name stored, or null when none is (or the storage cannot be read). */
export function storedSkin(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Link the skin `name`: the tokens' and rules' links get its stylesheets (each only if it has others), the root
 * element names it in data-skin, and the name is stored for the next visit (a storage that refuses it is ignored).
 */
export function applySkin(name: string): void {
  const hrefs = skinHrefs(name);
  const tokens = $<HTMLLinkElement>("skin-tokens");
  const skin = $<HTMLLinkElement>("skin");
  if (tokens.getAttribute("href") !== hrefs.tokens) tokens.setAttribute("href", hrefs.tokens);
  if (skin.getAttribute("href") !== hrefs.skin) skin.setAttribute("href", hrefs.skin);
  document.documentElement.dataset.skin = name;
  try {
    localStorage.setItem(STORAGE_KEY, name);
  } catch {
    // The page looks the same; only the next visit starts from its default.
  }
}

/** The skin whose tokens the page has loaded: the root's computed --skin-name without its quotes, or null when empty. */
export function loadedSkin(): string | null {
  const value = getComputedStyle(document.documentElement).getPropertyValue("--skin-name").trim();
  const name = value.replace(/^(["'])(.*)\1$/, "$2").trim();
  return name || null;
}
