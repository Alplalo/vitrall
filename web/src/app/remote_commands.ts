// The view's answers to the command lines `vitrall cmd` sends: the server publishes each as a 'command' event
// {id, line} and waits for its answer, posted to /api/command/ID. No DOM here.
import type { CommandResult } from "../session/commands.ts";
import { completion, type SessionDispatch } from "../session/session_commands.ts";

/** The answer the server takes for a command: its text, or where and why the line failed. */
export type RemoteAnswer = { ok: true; text: string } | { ok: false; position: number; message: string };

/** The answer for a result: its text, or its position and message. */
function answerOf(result: CommandResult): RemoteAnswer {
  return result.ok ? { ok: true, text: result.text } : { ok: false, position: result.position, message: result.message };
}

/**
 * Answer a 'command' event's data {id, line} (id and line strings; any other shape is ignored): run(line), then, once the
 * line is done (session_commands.ts's completion: its later answer, and the load it started), so that the next line of a
 * script finds what it left, post to /api/command/ID (the id percent-encoded) {"ok": true, "text"}, the text of its later
 * answer if it has one (png's), or {"ok": false, "position", "message"} for a line refused or that failed;
 * {"ok": false, "position": 0, "message": "empty line"} for a blank line (null), and {"ok": false, "position": 0,
 * "message": the error's message} when run throws or the later answer rejects. A line that starts nothing is answered at
 * once. A post that fails is logged with console.error, never thrown.
 */
export async function answerRemote(event: unknown, run: (line: string) => SessionDispatch,
  post: (path: string, body: RemoteAnswer) => Promise<unknown>): Promise<void> {
  if (typeof event !== "object" || event === null) return;
  const { id, line } = event as { id?: unknown; line?: unknown };
  if (typeof id !== "string" || typeof line !== "string") return;
  let answer: RemoteAnswer;
  try {
    const dispatched = run(line), { result } = dispatched;
    if (result === null) {
      answer = { ok: false, position: 0, message: "empty line" };
    } else {
      const failed = await completion(line, dispatched);
      if (failed) answer = { ok: false, position: failed.position, message: failed.message };
      else answer = answerOf(result.ok && result.later ? await result.later : result);
    }
  } catch (e) {
    answer = { ok: false, position: 0, message: e instanceof Error ? e.message : String(e) };
  }
  try {
    await post(`/api/command/${encodeURIComponent(id)}`, answer);
  } catch (e) {
    console.error(e);
  }
}
