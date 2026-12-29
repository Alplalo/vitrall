// What the interactive view does as the server's events come (net/remote.ts): an entry added at runtime (`vitrall open` on
// the cluster node) is listed, then opened as if chosen (or added as an object, with --add), but for one dropped on a
// window or asked for in one by its PDB code (`show` false), which that window alone shows (drops, downloads); a command
// line (`vitrall cmd`, `vitrall FILE -c`) runs as if typed, once the files the view starts with stand together, and is
// answered once it is done (remote_commands.ts).
import { api } from "../net/api.ts";
import { subscribeEvents } from "../net/remote.ts";
import type { SessionDispatch } from "../session/session_commands.ts";
import { answerRemote } from "./remote_commands.ts";

export interface ServerEventsHost {
  /** List an entry, unless it is listed already. */
  list(entry: { name: string; kind: string }): void;
  /** Run the line that shows an entry announced, a refusal said on the status line. */
  show(line: string): void;
  /** Run a line of `vitrall cmd`: its result, and the load it started. */
  run(line: string): SessionDispatch;
  /** Resolves, never rejecting, once the files the view starts with stand together, whatever became of them. */
  readonly together: Promise<unknown>;
}

/** Follow the server's events from now on; a command line that comes waits for `together`, those after it behind it. */
export function followServer({ list, show, run, together }: ServerEventsHost): void {
  /** List what the server lists and the view does not yet. */
  const listMissed = async (): Promise<void> => {
    const response = await api("/api/scenes");
    if (!response.ok) throw new Error(`GET /api/scenes: ${response.status}`);
    for (const s of (await response.json()) as { name: string; kind: string }[]) if (s.kind !== "plan") list(s);
  };
  /** Run a 'command' event's line and answer it. */
  const answer = async (data: unknown): Promise<void> => {
    await together;
    await answerRemote(data, run, async (path, body) => {
      const response = await api(path, { method: "POST", body: JSON.stringify(body) });
      if (!response.ok) throw new Error(`POST ${path}: ${response.status}`);
    });
  };
  subscribeEvents(({ kind, data }) => {
    if (kind === "command") {
      void answer(data);
      return;
    }
    if (kind !== "library" || typeof data !== "object" || data === null) return;
    const { name, kind: entryKind, add, show: shows } = data as { name?: unknown; kind?: unknown; add?: unknown;
      show?: unknown };
    if (typeof name !== "string" || typeof entryKind !== "string" || entryKind === "plan") return;
    list({ name, kind: entryKind });
    if (shows === false) return;
    // `vitrall open --add`: added beside what the view shows, as an object, instead of opened in its place.
    show(`${add === true ? "add" : "open"} ${name}`);
  }, { fetch: async (path, init) => {
    const response = await api(path, init);
    // The stream tells what comes from now on: what was added before it (as the first scene loaded, or while the
    // stream was cut) is read from the server's list, and only listed.
    if (response.ok) listMissed().catch((e) => console.error(e));
    return response;
  } });
}
