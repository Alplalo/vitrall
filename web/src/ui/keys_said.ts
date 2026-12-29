// How the page writes a key, as the computer it is on does: ⌘K on a Mac, Ctrl+K elsewhere. The actions (session/actions.ts)
// and index.html have the key's name, Ctrl+K; what a person reads of it goes through keySaid.

/** Whether the page is on a Mac. */
export function onMac(): boolean {
  return (globalThis.navigator?.platform ?? "").startsWith("Mac");
}

/** A key's name, or a text with some in it, as the computer writes it: on a Mac 'Ctrl+K' and 'Ctrl K' are '⌘K', and
 * 'Ctrl+Shift+Z' is '⇧⌘Z'; elsewhere it is as given. */
export function keySaid(key: string, mac = onMac()): string {
  if (!mac) return key;
  return key.replace(/\bCtrl[+ ](Shift\+)?(?=\S)/g, (_, shift?: string) => (shift ? "⇧⌘" : "⌘"));
}

/** Write as the computer does the keys that index.html names, in its tooltips and on the title bar's button. */
export function sayKeys(): void {
  if (!onMac()) return;
  document.querySelectorAll<HTMLElement>("[title]").forEach((titled) => { titled.title = keySaid(titled.title); });
  document.querySelectorAll("kbd").forEach((key) => { key.textContent = keySaid(key.textContent ?? ""); });
}
