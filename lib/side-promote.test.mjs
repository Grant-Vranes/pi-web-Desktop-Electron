import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { createSideSession, promoteSideSession, SessionForkError } = await jiti.import("./session-fork.ts");
const { readSideRelation } = await jiti.import("./side-session.ts");
const { TOOL_SELECTION_TYPE } = await jiti.import("./session-tool-selection.ts");
const { SessionManager } = await jiti.import("@earendil-works/pi-coding-agent");

/** A scratch agent dir and session dir: nothing here may reach the real ~/.pi. */
async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), "pi-web-side-promote-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  process.env.HOME = join(root, "home");
  process.env.USERPROFILE = join(root, "home");
  t.after(async () => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = join(root, "home");
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    await rm(root, { recursive: true, force: true });
  });
  return { cwd: join(root, "project"), sessionDir: join(root, "sessions") };
}

const user = (text) => ({ role: "user", content: text, timestamp: Date.now() });
const assistant = (text) => ({ role: "assistant", content: [{ type: "text", text }], timestamp: Date.now() });

function lines(path) {
  return readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));
}

function messageTexts(path) {
  return lines(path).filter((entry) => entry.type === "message").map((entry) => (
    typeof entry.message.content === "string" ? entry.message.content : entry.message.content[0].text
  ));
}

/** A parent with one turn, a side chat on it, and one turn the side chat added. */
function sideWithOwnTurn({ cwd, sessionDir }) {
  const parent = SessionManager.create(cwd, sessionDir);
  parent.appendMessage(user("parent question"));
  parent.appendMessage(assistant("parent answer"));
  const side = createSideSession(parent.getSessionFile());
  const manager = SessionManager.open(side.path);
  manager.appendMessage(user("side question"));
  manager.appendMessage(assistant("side answer"));
  return { parent, side, manager };
}

test("promote removes the side metadata and boundary, keeps everything else", async (t) => {
  const { cwd, sessionDir } = await scratch(t);
  const { side } = sideWithOwnTurn({ cwd, sessionDir });

  const before = lines(side.path);
  const beforeMessages = messageTexts(side.path);
  assert.ok(before.some((entry) => entry.type === "custom" && entry.customType === "pi-web:side"));
  assert.ok(before.some((entry) => entry.type === "custom_message" && entry.customType === "pi-web:side-boundary"));

  promoteSideSession(side.path);

  const after = lines(side.path);
  assert.equal(after.length, before.length - 2);
  assert.equal(readSideRelation(after.slice(1)), null);
  assert.ok(!after.some((entry) => entry.type === "custom_message" && entry.customType === "pi-web:side-boundary"));
  // Everything else survived, in order: the same transcript, minus the boundary note
  // the model read before.
  assert.deepEqual(messageTexts(side.path), beforeMessages);
  // The header is untouched: the same session, still the parent's branch on paper.
  assert.deepEqual(after[0], before[0]);
  assert.equal(typeof after[0].parentSession, "string");
});

test("promote re-chains the entries the removed ones held, so the branch resolves", async (t) => {
  const { cwd, sessionDir } = await scratch(t);
  const { side, manager } = sideWithOwnTurn({ cwd, sessionDir });
  const leafBefore = manager.getLeafId();

  promoteSideSession(side.path);

  const after = lines(side.path);
  const byId = new Map(after.slice(1).map((entry) => [entry.id, entry]));
  // The first copied entry chains to the root (where the metadata sat), and every
  // surviving entry's parent is in the file.
  const first = after[1];
  assert.equal(first.parentId, null);
  for (const entry of after.slice(1)) {
    if (entry.parentId === null) continue;
    assert.ok(byId.has(entry.parentId), `dangling parent ${entry.parentId}`);
  }
  // pi reads the promoted file as one branch: the leaf id is kept, and the path from
  // root to leaf holds every message, inherited and the side chat's own.
  const reopened = SessionManager.open(side.path);
  assert.equal(reopened.getLeafId(), leafBefore);
  const branch = reopened.getBranch(leafBefore);
  assert.deepEqual(
    branch.filter((entry) => entry.type === "message").map((entry) => (
      typeof entry.message.content === "string" ? entry.message.content : entry.message.content[0].text
    )),
    ["parent question", "parent answer", "side question", "side answer"],
  );
  // The list reads it as a plain fork: no side relation left.
  assert.equal(readSideRelation(after.slice(1)), null);
});

test("promote keeps the tool pins, dropped only by a later Tools panel change", async (t) => {
  const { cwd, sessionDir } = await scratch(t);
  const parent = SessionManager.create(cwd, sessionDir);
  parent.appendMessage(user("question"));
  parent.appendCustomEntry(TOOL_SELECTION_TYPE, { version: 1, tools: ["read"] });
  parent.appendMessage(assistant("answer"));
  const side = createSideSession(parent.getSessionFile());
  promoteSideSession(side.path);
  const pins = lines(side.path).filter((entry) => entry.type === "custom" && entry.customType === TOOL_SELECTION_TYPE);
  assert.ok(pins.length >= 1);
  assert.deepEqual(SessionManager.open(side.path).getEntries().filter((entry) => entry.type === "custom" && entry.customType === TOOL_SELECTION_TYPE).length, pins.length);
});

test("promote refuses a session that is not a side chat, leaving it untouched", async (t) => {
  const { cwd, sessionDir } = await scratch(t);
  const parent = SessionManager.create(cwd, sessionDir);
  parent.appendMessage(user("question"));
  parent.appendMessage(assistant("answer"));
  const path = parent.getSessionFile();
  const before = readFileSync(path, "utf8");
  assert.throws(() => promoteSideSession(path), (error) => error instanceof SessionForkError && error.code === "not-side");
  assert.equal(readFileSync(path, "utf8"), before);
});
