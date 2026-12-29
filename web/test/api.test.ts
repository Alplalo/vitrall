import assert from "node:assert/strict";
import { test } from "node:test";
import { dropRefusal, listSessions, postCode, postDrop, postImage, refusalOf, tokenFrom, withToken } from "../src/net/api.ts";

test("refusalOf gives the answer's error, or what was asked and the status when it has none", async () => {
  const said = async (body: string, status = 422) => {
    const error = await refusalOf(new Response(body, { status }), "scene path");
    assert.ok(error instanceof Error);
    return error.message;
  };
  assert.equal(await said('{"error": "path: geometry 1 is not whole"}'), "path: geometry 1 is not whole");
  for (const body of ["{}", '{"error": 5}', '{"error": null}', "null", "[]", '"error"', "5"]) {
    assert.equal(await said(body), "scene path: 422", body);
  }
  for (const body of ["", "<html>", "{"]) assert.equal(await said(body, 500), "scene path: 500", body);
});

test("listSessions gives the names saved, or fails with the status", async () => {
  const asked: string[] = [];
  const answer = (body: string, status = 200) => async (path: string) => {
    asked.push(path);
    return new Response(body, { status });
  };
  assert.deepEqual(await listSessions(answer('["fig1","fig2"]')), ["fig1", "fig2"]);
  await assert.rejects(listSessions(answer("", 503)), { message: "GET /api/sessions: 503" });
  assert.deepEqual(asked, ["/api/sessions", "/api/sessions"]);
});

test("tokenFrom is empty without a fragment, or with an empty one", () => {
  assert.equal(tokenFrom(""), "");
  assert.equal(tokenFrom("#"), "");
  assert.equal(tokenFrom("#token="), "");
  assert.equal(tokenFrom("#other=1"), "");
});

test("tokenFrom reads the token of the fragment", () => {
  assert.equal(tokenFrom("#token=abc123"), "abc123");
});

test("tokenFrom finds the token among other fragment parameters", () => {
  assert.equal(tokenFrom("#scene=1crn&token=abc&look=gloss"), "abc");
  assert.equal(tokenFrom("#token=abc&scene=1crn"), "abc");
});

test("tokenFrom decodes percent-encoded values", () => {
  assert.equal(tokenFrom("#token=a%2Fb%3Dc%26d"), "a/b=c&d");
  assert.equal(tokenFrom("#x=1&token=%41%42"), "AB");
});

test("withToken leaves init unchanged, and the same object, when the token is empty", () => {
  const init: RequestInit = { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } };
  const before = structuredClone(init);
  assert.equal(withToken(init, ""), init);
  assert.deepEqual(init, before);
  assert.equal(withToken(undefined, ""), undefined);
});

test("withToken adds the header to a request without init or headers", () => {
  const a = withToken(undefined, "abc");
  assert.equal(new Headers(a?.headers).get("X-Vitrall-Token"), "abc");
  const init: RequestInit = { method: "POST", body: "x" };
  const b = withToken(init, "abc");
  assert.equal(b?.method, "POST");
  assert.equal(b?.body, "x");
  assert.equal(new Headers(b?.headers).get("X-Vitrall-Token"), "abc");
  assert.deepEqual(init, { method: "POST", body: "x" });
});

test("withToken keeps headers given as an object, and does not mutate them", () => {
  const headers = { "Content-Type": "application/json" };
  const init: RequestInit = { method: "POST", body: "{}", headers };
  const out = withToken(init, "abc");
  assert.notEqual(out, init);
  const h = new Headers(out?.headers);
  assert.equal(h.get("Content-Type"), "application/json");
  assert.equal(h.get("X-Vitrall-Token"), "abc");
  assert.equal(out?.method, "POST");
  assert.equal(out?.body, "{}");
  assert.equal(init.headers, headers);
  assert.deepEqual(headers, { "Content-Type": "application/json" });
});

test("withToken keeps headers given as pairs, and does not mutate them", () => {
  const headers: [string, string][] = [["Accept", "application/json"], ["X-Other", "1"]];
  const init: RequestInit = { headers };
  const h = new Headers(withToken(init, "abc")?.headers);
  assert.equal(h.get("Accept"), "application/json");
  assert.equal(h.get("X-Other"), "1");
  assert.equal(h.get("X-Vitrall-Token"), "abc");
  assert.equal(init.headers, headers);
  assert.deepEqual(headers, [["Accept", "application/json"], ["X-Other", "1"]]);
});

test("withToken keeps headers given as a Headers, and does not mutate it", () => {
  const headers = new Headers({ Accept: "application/json" });
  const init: RequestInit = { headers };
  const h = new Headers(withToken(init, "abc")?.headers);
  assert.equal(h.get("Accept"), "application/json");
  assert.equal(h.get("X-Vitrall-Token"), "abc");
  assert.equal(init.headers, headers);
  assert.deepEqual([...headers], [["accept", "application/json"]]);
});

const MB = 1024 * 1024;

test("dropRefusal says what a drop cannot be: too many files, an empty one, too much", () => {
  const files = (n: number, size = 1) => Array.from({ length: n }, (_, i) => ({ name: `f${i}.pdb`, size }));
  assert.equal(dropRefusal(files(16)), null);
  assert.equal(dropRefusal(files(17)), "a drop takes up to 16 files");
  assert.equal(dropRefusal([...files(1), { name: "none.pdb", size: 0 }]), "none.pdb: empty");
  assert.equal(dropRefusal(files(2, 256 * MB)), null);
  assert.equal(dropRefusal(files(2, 310 * MB)), "these files are 620 MB together: a drop takes up to 512 MB; "
    + "open them with vitrall open FILE where Vitrall runs");
  // Just over the limit never reads as the limit.
  assert.match(dropRefusal([{ name: "a.nc", size: 512 * MB + 1 }]) ?? "", /are 513 MB together/);
});

/** A request answered with this status and body, and what it was asked. */
function answering(status: number, body: string) {
  const asked: { path: string; init?: RequestInit }[] = [];
  return { asked, request: async (path: string, init?: RequestInit) => {
    asked.push({ path, init });
    return new Response(body, { status });
  } };
}

test("postDrop sends a name and a size per file, in order, and their bytes one after another in a Blob", async () => {
  const entries = [{ name: "3PTB", kind: "structure" }];
  const { asked, request } = answering(200, JSON.stringify({ entries }));
  const files = [new File(["first "], "3PTB & co.pdb"), new File(["second"], "lligand é+1.sdf")];
  assert.deepEqual(await postDrop(files, request), entries);
  assert.equal(asked.length, 1);
  const { path, init } = asked[0];
  assert.equal(path.split("?")[0], "/api/drop");
  assert.deepEqual([...new URLSearchParams(path.split("?")[1])],
    [["name", "3PTB & co.pdb"], ["size", "6"], ["name", "lligand é+1.sdf"], ["size", "6"]]);
  assert.equal(init?.method, "POST");
  assert.ok(init?.body instanceof Blob);
  assert.equal(await init.body.text(), "first second");
});

test("postDrop sends nothing that the server would refuse by its sizes", async () => {
  const { asked, request } = answering(200, "{}");
  await assert.rejects(postDrop([new File([], "empty.pdb")], request), { message: "empty.pdb: empty" });
  assert.deepEqual(asked, []);
});

test("postDrop rejects with the server's error, with the status without one, and when nothing answers", async () => {
  const files = [new File(["x"], "notes.txt")];
  await assert.rejects(postDrop(files, answering(400, '{"error": "notes.txt: unknown"}').request),
    { message: "notes.txt: unknown" });
  await assert.rejects(postDrop(files, answering(502, "<html>").request), { message: "POST /api/drop: 502" });
  await assert.rejects(postDrop(files, answering(200, "").request), { message: "POST /api/drop: 200" });
  await assert.rejects(postDrop(files, () => Promise.reject(new TypeError("Failed to fetch"))),
    { message: "Vitrall did not answer: is it still running?" });
});

test("postImage posts the image as it is, and gives the server's answer or rejects with its error, or its status", async () => {
  const { asked, request } = answering(200, '{"saved": "/r/a.png"}'), body = new Blob(["png"]);
  assert.deepEqual(await postImage("/api/image/a", body, request), { saved: "/r/a.png" });
  assert.deepEqual([asked[0].path, asked[0].init?.method, asked[0].init?.body], ["/api/image/a", "POST", body]);
  await assert.rejects(postImage("/api/image/a", body, answering(400, "{}").request), { message: "POST /api/image/a: 400" });
  await assert.rejects(postImage("/api/image/a", body, answering(409, '{"error": "taken"}').request), { message: "taken" });
});

test("postCode posts the code alone to /api/library as JSON, and gives the entry the server answers", async () => {
  const entry = { name: "4G73", kind: "structure", views: 1, add: false };
  const { asked, request } = answering(200, JSON.stringify(entry));
  assert.deepEqual(await postCode("4G73", request), entry);
  assert.equal(asked.length, 1);
  const { path, init } = asked[0];
  assert.equal(path, "/api/library");
  assert.equal(init?.method, "POST");
  assert.equal(new Headers(init?.headers).get("Content-Type"), "application/json");
  assert.deepEqual(JSON.parse(String(init?.body)), { code: "4G73" });
});

test("postCode rejects with the server's error, with the status without one, and when nothing answers", async () => {
  await assert.rejects(postCode("4G73",answering(404, '{"error": "4G73: no such entry in the PDB"}').request),
    { message: "4G73: no such entry in the PDB" });
  await assert.rejects(postCode("4G73",answering(502, '{"error": "4G73: the PDB could not be reached (x)"}')
    .request), { message: "4G73: the PDB could not be reached (x)" });
  await assert.rejects(postCode("4G73",answering(500, "<html>").request),
    { message: "POST /api/library: 500" });
  await assert.rejects(postCode("4G73",() => Promise.reject(new TypeError("Failed to fetch"))),
    { message: "Vitrall did not answer: is it still running?" });
});
