import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const root = await mkdtemp(join(tmpdir(), "pi-web-import-test-"));
after(() => rm(root, { recursive: true, force: true }));
process.env.PI_CODING_AGENT_DIR = join(root, "agent");

// One jiti instance per file: the route and the reader must share module
// identity, so the route's cache invalidation is visible to the assertions.
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { POST } = await jiti.import("./route.ts");
const { getAgentDir } = await jiti.import("@earendil-works/pi-coding-agent");
const { listAllSessions } = await jiti.import("@/lib/session-reader");

const project = join(root, "project");
await mkdir(project, { recursive: true });

const AT = "2026-12-01T00:00:00.000Z";

function sessionText(id) {
  return [
    { type: "session", version: 3, id, timestamp: AT, cwd: "/somewhere/else" },
    { type: "message", id: "00000001", parentId: null, timestamp: AT, message: { role: "user", content: "hello import", timestamp: 1 } },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n";
}

function importRequest(text, extra = {}) {
  const form = new FormData();
  form.append("file", new File([text], "session.jsonl"));
  for (const [key, value] of Object.entries(extra)) form.append(key, value);
  return new Request("http://localhost/api/sessions/import", { method: "POST", body: form });
}

function expectedSessionDir(cwd) {
  const safePath = `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  return join(getAgentDir(), "sessions", safePath);
}

test("an imported session lands where pi files the chosen folder's sessions", async () => {
  const id = "0191a000-0000-7000-8000-000000000001";
  const response = await POST(importRequest(sessionText(id), { cwd: project }));
  const body = await response.text();
  assert.equal(response.status, 200, body);

  const row = JSON.parse(body);
  assert.equal(row.id, id);
  assert.equal(row.cwd, project);
  assert.equal(row.firstMessage, "hello import");

  const filePath = join(expectedSessionDir(project), `2026-12-01T00-00-00-000Z_${id}.jsonl`);
  assert.equal((await stat(filePath)).isFile(), true);
  const lines = (await readFile(filePath, "utf8")).split("\n").filter(Boolean);
  assert.equal(JSON.parse(lines[0]).cwd, project, "the header runs the agent in the chosen folder");
  assert.equal(JSON.parse(lines[1]).message.content, "hello import", "entries pass through unchanged");
});

test("without a chosen folder the session keeps the cwd it came with", async () => {
  const id = "0191a000-0000-7000-8000-000000000002";
  const response = await POST(importRequest(sessionText(id)));
  assert.equal(response.status, 200, await response.clone().text());
  await response.text();

  const filePath = join(expectedSessionDir("/somewhere/else"), `2026-12-01T00-00-00-000Z_${id}.jsonl`);
  assert.equal((await stat(filePath)).isFile(), true);
  assert.equal(JSON.parse((await readFile(filePath, "utf8")).split("\n")[0]).cwd, "/somewhere/else");
});

test("the imported session appears in the catalogue", async () => {
  const sessions = await listAllSessions({ force: true });
  assert.ok(sessions.some((session) => session.id === "0191a000-0000-7000-8000-000000000001"));
});

test("importing the same session id again is refused", async () => {
  const id = "0191a000-0000-7000-8000-000000000001";
  const response = await POST(importRequest(sessionText(id), { cwd: project }));
  assert.equal(response.status, 409);
});

test("a file without a session header is refused", async () => {
  const text = [{ type: "message", id: "00000001", parentId: null, timestamp: AT, message: { role: "user", content: "no header", timestamp: 1 } }]
    .map((entry) => JSON.stringify(entry)).join("\n") + "\n";
  const response = await POST(importRequest(text));
  assert.equal(response.status, 400);
});

test("a header without a valid session id is refused", async () => {
  const header = { type: "session", version: 3, id: "bad id!", timestamp: AT, cwd: project };
  const response = await POST(importRequest(JSON.stringify(header) + "\n"));
  assert.equal(response.status, 400);
});

test("a chosen folder that does not exist is refused", async () => {
  const id = "0191a000-0000-7000-8000-000000000003";
  const response = await POST(importRequest(sessionText(id), { cwd: join(root, "gone") }));
  assert.equal(response.status, 400);
});
