import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

// The store tests run against a throwaway agent dir: PI_CODING_AGENT_DIR must
// be set before lib/todos.ts is imported, since its helpers read it per call.
const agentDir = mkdtempSync(join(tmpdir(), "pi-web-todos-test-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const jiti = createJiti(import.meta.url, {
  interopDefault: true,
  moduleCache: false,
});
const { updateTodos, getTodosPath, getTodosAttachmentsDir } = await jiti.import("./todos.ts");

const GROUP_ID = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
const TASK_ID = "b2075e0e-2e1e-4c62-a1e5-1f4e5b8f3a02";
const PNG_BYTES = Buffer.from("89504e470d0a1a0a0000", "hex");

function seedFile(detail) {
  writeFileSync(getTodosPath(), JSON.stringify({
    version: 2,
    groups: [{
      id: GROUP_ID,
      name: "Group",
      projectKey: null,
      projectRoot: null,
      sortOrder: 1,
      createdAt: 1000,
      tasks: [{
        id: TASK_ID,
        groupId: GROUP_ID,
        title: "Task",
        detail,
        status: "todo",
        urgency: 0,
        dueDate: null,
        sortOrder: 1,
        attachments: [],
        createdAt: 1000,
        updatedAt: 1000,
        doneAt: null,
      }],
    }],
  }, null, 2));
}

test("a mutation migrates inline base64 images to the attachment store", async () => {
  seedFile('<p>shot</p><img src="data:image/png;base64,' + PNG_BYTES.toString("base64") + '">');
  const groups = await updateTodos({ action: "update-task", id: TASK_ID, patch: { title: "Renamed" } });
  const text = readFileSync(getTodosPath(), "utf8");
  assert.ok(!text.includes("data:"), "the rewritten file carries no data URL");
  const task = groups[0].tasks[0];
  const match = /src="\/api\/todos\/attachments\/([0-9a-f-]{36})"/.exec(task.detail);
  assert.ok(match, "the detail now references the attachment URL");
  const [attachment] = task.attachments;
  assert.equal(attachment.id, match[1]);
  assert.equal(attachment.type, "image/png");
  assert.equal(attachment.size, PNG_BYTES.length);
  const stored = readFileSync(join(getTodosAttachmentsDir(), attachment.id));
  assert.deepEqual([...stored], [...PNG_BYTES]);
});

test("deleting the task unlinks its attachment files", async () => {
  const groups = await updateTodos({ action: "update-task", id: TASK_ID, patch: {} });
  const id = groups[0].tasks[0].attachments[0].id;
  const file = join(getTodosAttachmentsDir(), id);
  assert.ok(existsSync(file));
  await updateTodos({ action: "delete-task", id: TASK_ID });
  assert.equal(existsSync(file), false);
});

test("a detail edit that drops an image unlinks that image's file", async () => {
  seedFile('<p>shot</p><img src="data:image/png;base64,' + PNG_BYTES.toString("base64") + '">');
  // The migration on this first mutation gives the image a real attachment
  // entry; the very detail change that asked for it also removes it again.
  const groups = await updateTodos({ action: "update-task", id: TASK_ID, patch: { detail: "<p>text only</p>" } });
  assert.equal(groups[0].tasks[0].attachments.length, 0);
  assert.ok(!readFileSync(getTodosPath(), "utf8").includes("data:"));
  const files = existsSync(getTodosAttachmentsDir()) ? readdirSync(getTodosAttachmentsDir()) : [];
  assert.equal(files.length, 0, "no attachment file is left behind");
});

test("clear-done unlinks removed done tasks' attachment files", async () => {
  mkdirSync(getTodosAttachmentsDir(), { recursive: true });
  // A done task with an attachment file already on disk.
  const id = "0b0e5c1e-9c3d-4a2b-8f0a-1b2c3d4e5f60";
  const file = join(getTodosAttachmentsDir(), id);
  writeFileSync(file, "payload");
  writeFileSync(getTodosPath(), JSON.stringify({
    version: 2,
    groups: [{
      id: GROUP_ID,
      name: "Group",
      projectKey: null,
      projectRoot: null,
      sortOrder: 1,
      createdAt: 1000,
      tasks: [{
        id: TASK_ID,
        groupId: GROUP_ID,
        title: "Done task",
        detail: "",
        status: "done",
        urgency: 0,
        dueDate: null,
        sortOrder: 1,
        attachments: [{ id, name: "x.bin", size: 7, type: "" }],
        createdAt: 1000,
        updatedAt: 1000,
        doneAt: 1000,
      }],
    }],
  }, null, 2));
  const groups = await updateTodos({ action: "clear-done" });
  assert.equal(groups[0].tasks.length, 0);
  assert.equal(existsSync(file), false);
});

test("plain tasks never trigger a rewrite of their own", async () => {
  seedFile("<p>text</p>");
  const before = readFileSync(getTodosPath(), "utf8");
  const groups = await updateTodos({ action: "update-task", id: TASK_ID, patch: {} });
  assert.equal(groups[0].tasks[0].title, "Task");
  assert.equal(readFileSync(getTodosPath(), "utf8"), before);
});

test.skip("cleanup", () => {
  rmSync(agentDir, { recursive: true, force: true });
});
