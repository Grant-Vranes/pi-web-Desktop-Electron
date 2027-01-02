import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(path.join(os.tmpdir(), "pi-web-preset-prompts-route-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
test.after(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(agentDir, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET, PUT } = await jiti.import("./route.ts");

const settingsPath = path.join(agentDir, "settings.json");

function get() {
  return GET(new Request("http://localhost/api/preset-prompts", { headers: { host: "localhost" } }));
}

function put(body, headers = { host: "localhost", "Content-Type": "application/json" }) {
  return PUT(new Request("http://localhost/api/preset-prompts", {
    method: "PUT",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
}

const PRESET = { id: "p1", name: "Review", prompt: "Review the diff." };

test("round-trips presets in the global settings, keeping other keys", async (t) => {
  t.after(() => rm(settingsPath, { force: true }));
  await rm(settingsPath, { force: true });
  assert.deepEqual(await (await get()).json(), { prompts: [] });

  await writeFile(settingsPath, JSON.stringify({ defaultModel: "m" }));
  const saved = await put({ prompts: [PRESET] });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { prompts: [PRESET] });
  assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), { defaultModel: "m", presetPrompts: [PRESET] });
  assert.deepEqual(await (await get()).json(), { prompts: [PRESET] });

  // An empty list clears the presets.
  assert.deepEqual(await (await put({ prompts: [] })).json(), { prompts: [] });
  assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), { defaultModel: "m", presetPrompts: [] });
});

test("answers a malformed settings file with its error, not silence", async (t) => {
  t.after(() => rm(settingsPath, { force: true }));
  await writeFile(settingsPath, "{ oops");
  const answer = await get();
  assert.equal(answer.status, 500);
  assert.ok((await answer.json()).error);
});

test("trims names, keeps ids, refuses a broken one", async () => {
  await writeFile(settingsPath, JSON.stringify({ presetPrompts: [{ id: "old", name: "x", prompt: "y" }] }));
  const saved = await put({ prompts: [{ id: "p1", name: "  Review  ", prompt: "Review the diff." }] });
  assert.deepEqual(await saved.json(), { prompts: [PRESET] });
  const stored = JSON.parse(await readFile(settingsPath, "utf8")).presetPrompts;
  assert.equal(stored[0].name, "Review");

  // Duplicate or empty ids, missing fields, or a non-array are refused, and the file is untouched.
  await writeFile(settingsPath, JSON.stringify({ defaultModel: "m", presetPrompts: [PRESET] }));
  for (const prompts of [
    [PRESET, { ...PRESET, id: "p1" }],
    [{ ...PRESET, id: "" }],
    [{ ...PRESET, name: "" }],
    [{ ...PRESET, prompt: "" }],
    [{ id: "p1", name: "n" }],
    "nope",
    null,
  ]) {
    assert.notEqual((await put({ prompts })).status, 200, JSON.stringify(prompts));
    assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), { defaultModel: "m", presetPrompts: [PRESET] });
  }
  assert.equal((await put("{}")).status, 400);
  assert.equal((await put("{")).status, 400);
  assert.equal((await put({ prompts: [PRESET] }, { host: "localhost", "Content-Type": "text/plain" })).status, 415);
  assert.equal((await put({ prompts: [PRESET] }, { host: "localhost", origin: "https://evil.example", "Content-Type": "application/json" })).status, 403);
});
