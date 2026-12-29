// Every request of the view to the server's /api: api() adds the server's token, when the page was opened with one
// in its fragment (`#token=VALUE`), as the X-Vitrall-Token header. Without a token, requests go out as given.

/** The header that carries the server's token. */
export const TOKEN_HEADER = "X-Vitrall-Token";

/** The token in a URL fragment of the form `#token=VALUE`; '' when there is none. */
export function tokenFrom(hash: string): string {
  return new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash).get("token") ?? "";
}

/**
 * A copy of init whose headers also carry the token, when the token is not empty (the headers given, as an object,
 * pairs or a Headers, are kept); init itself, unchanged, when the token is empty. init is never mutated.
 */
export function withToken(init: RequestInit | undefined, token: string): RequestInit | undefined {
  if (!token) return init;
  const headers = new Headers(init?.headers);
  headers.set(TOKEN_HEADER, token);
  return { ...init, headers };
}

/** The page's token, read from its fragment on first use and kept. */
let pageToken: string | undefined;

/** fetch, with the page's token added to the request's headers when the page has one. */
export function api(path: string, init?: RequestInit): Promise<Response> {
  pageToken ??= tokenFrom(location.hash);
  return fetch(path, withToken(init, pageToken));
}

/**
 * The system POST /api/interactions takes (src/vitrall/interactions.py): per atom its atomic number, name and residue
 * (an index into residues), its position (Å); per residue its name and, for a ligand its file has a record of, how many
 * hydrogens each heavy atom has, by its name (0 to 4); the bonds (atom index pairs); the residues of group A (the server
 * takes out of it what the engine calls water). Atoms are grouped by residue, in order.
 */
export interface InteractionsPayload {
  atoms: { z: number; name: string; residue: number }[];
  positions: [number, number, number][];
  residues: { name: string; hydrogens?: Record<string, number> }[];
  bonds: [number, number][];
  a: number[];
}

/**
 * One interaction the engine found (its `cumple` always 1): its type and sense, what it measured, the atoms (at_a of
 * group A, at_b of B, the bridging waters' O), the engine's atom names on each side, the residues, for rings and
 * charged groups the atoms whose centre each side is, `salt` for a hydrogen bond or a water bridge that is part of
 * a salt bridge, and `possible` for one that depends on a hydrogen that turns and the file does not have, each absent in
 * any other. Indices are the system's.
 */
export interface EngineEvent {
  type: string;
  sense: string;
  cumple: number;
  d: number | null;
  d2: number | null;
  ang: number | null;
  ang2: number | null;
  at_a: number | null;
  at_b: number | null;
  agua: number | null;
  agua2: number | null;
  atoms_a: string[];
  atoms_b: string[];
  ra: number;
  rb: number;
  centre_a?: number[];
  centre_b?: number[];
  salt?: true;
  possible?: true;
}

/** The answer of POST /api/interactions: what the engine found and, only when it placed hydrogens on an N, O or S that the
 * file has without them, the names of the residues whose were told by their geometry alone (`placed`, maybe none). */
export interface InteractionsAnswer {
  events: EngineEvent[];
  placed?: string[];
}

/**
 * Ask the server's interactions engine about a system: its answer; rejects with the server's message when it refuses
 * (a payload refused: 400; the engine failed: 500), or with the status when it gives none.
 */
export async function postInteractions(payload: InteractionsPayload): Promise<InteractionsAnswer> {
  const path = "/api/interactions";
  const response = await api(path, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload) });
  return (await answerOf(response, path)) as InteractionsAnswer;
}

/** Why the server refused what was asked: its answer's `error`, or `what: STATUS` when the answer has none. */
export async function refusalOf(response: Response, what: string): Promise<Error> {
  const answer = (await response.json().catch(() => null)) as { error?: unknown } | null;
  const error = answer?.error;
  return new Error(typeof error === "string" ? error : `${what}: ${response.status}`);
}

/** The JSON answer of a POST to `path` (null when it is not JSON); rejects with the server's error when it refuses,
 * or with the status when it gives none. */
async function answerOf(response: Response, path: string): Promise<unknown> {
  if (!response.ok) throw await refusalOf(response, `POST ${path}`);
  return response.json().catch(() => null);
}

/**
 * Ask the server to download the PDB entry `code` and add it to its library (POST /api/library {"code"}): the entry's
 * name and kind, by which this view shows it (app/downloads.ts); the server's 'library' event has the others list it.
 * Rejects with the server's error (not a code, no such entry, the PDB not reached), or with the status when it gives
 * none. `request` makes the request (api by default).
 */
export async function postCode(code: string, request: typeof api = api): Promise<{ name: string; kind: string }> {
  const path = "/api/library";
  let response: Response;
  try {
    response = await request(path, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }) });
  } catch {
    throw new Error("Vitrall did not answer: is it still running?");
  }
  return (await answerOf(response, path)) as { name: string; kind: string };
}

/** Post an image (a PNG) to `path` (/api/image/NAME), where the server saves it: its answer, `{"saved": PATH}`; rejects
 * with the server's error when it refuses (a name that `vitrall shot` keeps for its own picture), or with the status when
 * it gives none. `request` makes the request (api by default). */
export async function postImage(path: string, body: Blob, request: typeof api = api): Promise<unknown> {
  return answerOf(await request(path, { method: "POST", body }), path);
}

/** The names of the sessions saved (GET /api/sessions); rejects with the status when the server refuses. `request` makes
 * the request (api by default). */
export async function listSessions(request: typeof api = api): Promise<string[]> {
  const response = await request("/api/sessions");
  if (!response.ok) throw new Error(`GET /api/sessions: ${response.status}`);
  return (await response.json()) as string[];
}

/** The most files and bytes POST /api/drop takes at once (src/vitrall/drops.py, src/vitrall/server.py). */
const DROP_FILES = 16;
const MB = 1024 * 1024;
const DROP_MB = 512;

/** Why files cannot be sent in one drop, or null when they can. */
export function dropRefusal(files: readonly { readonly name: string; readonly size: number }[]): string | null {
  if (files.length > DROP_FILES) return `a drop takes up to ${DROP_FILES} files`;
  const empty = files.find((file) => file.size === 0);
  if (empty) return `${empty.name}: empty`;
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  if (bytes <= DROP_MB * MB) return null;
  return `these files are ${Math.ceil(bytes / MB)} MB together: a drop takes up to ${DROP_MB} MB; `
    + "open them with vitrall open FILE where Vitrall runs";
}

/**
 * Send files to the server (POST /api/drop): the entries they make, all of them or none. What it would refuse by their
 * number and sizes is refused before anything is sent. The body is one Blob of the files, which the browser reads as it
 * sends it: none is read into the page's memory. Rejects with the server's error, or with the status when it gives
 * none. `request` makes the request (api by default).
 */
export async function postDrop(files: readonly File[], request: typeof api = api):
  Promise<{ name: string; kind: string }[]> {
  const refusal = dropRefusal(files);
  if (refusal !== null) throw new Error(refusal);
  const path = "/api/drop";
  const query = new URLSearchParams(files.flatMap((file) => [["name", file.name], ["size", String(file.size)]]));
  let response: Response;
  try {
    response = await request(`${path}?${query}`, { method: "POST", body: new Blob([...files]) });
  } catch {
    throw new Error("Vitrall did not answer: is it still running?");
  }
  const answer = (await answerOf(response, path)) as { entries?: { name: string; kind: string }[] } | null;
  if (!Array.isArray(answer?.entries)) throw new Error(`POST ${path}: ${response.status}`);
  return answer.entries;
}
