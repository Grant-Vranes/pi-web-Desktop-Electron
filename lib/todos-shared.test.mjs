import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  interopDefault: true,
  moduleCache: false,
});
const {
  isTodoFileTooLarge,
  normalizeTodoFile,
  parseTodoRequest,
  referencedAttachmentIds,
  TODOS_MAX_BYTES,
} = await jiti.import("./todos-shared.ts");

const GROUP_ID = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
const TASK_ID = "b2075e0e-2e1e-4c62-a1e5-1f4e5b8f3a02";
const group = (overrides = {}) => ({
  id: GROUP_ID,
  name: "Project A",
  projectKey: "/home/a/proj-a",
  projectRoot: "/home/a/proj-a",
  sortOrder: 1,
  createdAt: 1000,
  tasks: [],
  ...overrides,
});
const task = (overrides = {}) => ({
  id: TASK_ID,
  groupId: GROUP_ID,
  title: "Ship it",
  detail: "",
  status: "todo",
  urgency: 0,
  dueDate: null,
  sortOrder: 1,
  createdAt: 1000,
  updatedAt: 1000,
  doneAt: null,
  ...overrides,
});

test("normalizeTodoFile keeps valid groups and drops broken ones", () => {
  const file = normalizeTodoFile({
    version: 2,
    groups: [
      group({ tasks: [task()] }),
      group({ id: "not-a-uuid", name: "Broken" }),
      group({ name: "  " }),
      group({ projectKey: 42 }),
      "junk",
      null,
    ],
  });
  assert.equal(file.version, 2);
  assert.deepEqual(file.groups.map((entry) => entry.id), [GROUP_ID]);
  assert.equal(file.groups[0].tasks.length, 1);
});

test("normalizeTodoFile keeps an unbound group (null projectKey) as global", () => {
  const file = normalizeTodoFile({ version: 2, groups: [group({ projectKey: null, projectRoot: null })] });
  assert.equal(file.groups[0].projectKey, null);
  assert.equal(file.groups[0].projectRoot, null);
});

test("normalizeTodoFile sanitizes tasks inside groups", () => {
  const id = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
  const file = normalizeTodoFile({
    version: 2,
    groups: [group({ tasks: [
      task({ id: id(1), status: "someday" }),      // unknown status reads as "todo"
      task({ id: id(2), urgency: 9 }),             // unknown urgency reads as normal
      task({ id: id(3), dueDate: "2026-13-01" }),  // a broken date drops the task
      task({ id: id(4), title: "  " }),            // an empty title drops the task
      task({ id: id(5), detail: "x".repeat(200001) }),
      task({ id: id(6), status: "done", doneAt: null }),
    ] })],
  });
  const tasks = file.groups[0].tasks;
  assert.equal(tasks.length, 4);
  assert.equal(tasks[0].status, "todo");
  assert.equal(tasks[1].urgency, 0);
  assert.equal(Array.from(tasks[2].detail).length, 200000);
  assert.equal(tasks[3].doneAt, 1000);
});

test("normalizeTodoFile sanitizes attachments (metadata only, names never carry paths)", () => {
  const id = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
  const file = normalizeTodoFile({
    version: 2,
    groups: [group({ tasks: [task({ id: id(1), attachments: [
      { id: id(2), name: "report.pdf", size: 123, type: "application/pdf" },
      { id: "not-a-uuid", name: "x", size: 1, type: "" },
      { id: id(3), name: "../../evil", size: 1, type: "" },   // path parts stripped
      { id: id(4), name: "", size: 1, type: "" },              // no name, dropped
      { id: id(5), name: "ok", size: -5, type: "" },           // bad size, dropped
      "junk",
    ] })] })],
  });
  const attachments = file.groups[0].tasks[0].attachments;
  assert.equal(attachments.length, 2);
  assert.equal(attachments[0].name, "report.pdf");
  assert.equal(attachments[1].name, "....evil"); // separators stripped, dots remain
  // A task without attachments normalizes to an empty list.
  const plain = normalizeTodoFile({ version: 2, groups: [group({ tasks: [task()] })] });
  assert.deepEqual(plain.groups[0].tasks[0].attachments, []);
});

test("normalizeTodoFile deduplicates groups and tasks", () => {
  const file = normalizeTodoFile({
    version: 2,
    groups: [group({ tasks: [task()] }), group({ tasks: [task()] })],
  });
  assert.equal(file.groups.length, 1);
  assert.equal(file.groups[0].tasks.length, 1);
});

test("normalizeTodoFile reads anything else as empty", () => {
  assert.deepEqual(normalizeTodoFile(null), { version: 2, groups: [] });
  assert.deepEqual(normalizeTodoFile("text"), { version: 2, groups: [] });
  assert.deepEqual(normalizeTodoFile({ version: 3, groups: [] }), { version: 2, groups: [] });
  assert.deepEqual(normalizeTodoFile({ version: 2 }), { version: 2, groups: [] });
});

test("legacy flat files (version 1) migrate into groups by project key", () => {
  const file = normalizeTodoFile({
    version: 1,
    tasks: [
      { id: TASK_ID, projectKey: "/home/a/proj-a", projectRoot: "/home/a/proj-a", title: "A1", detail: "", status: "todo", urgency: 0, dueDate: null, createdAt: 1000, updatedAt: 1000, doneAt: null },
      { id: "c1c9c7c8-2222-4c62-a1e5-1f4e5b8f3a02", projectKey: "/home/a/proj-a", projectRoot: "/home/a/proj-a", title: "A2", detail: "", status: "done", urgency: 0, dueDate: null, createdAt: 1001, updatedAt: 1001, doneAt: 1001 },
      { id: "d2d8d7d6-3333-4c62-a1e5-1f4e5b8f3a02", projectKey: null, projectRoot: null, title: "Global", detail: "", status: "todo", urgency: 0, dueDate: null, createdAt: 1002, updatedAt: 1002, doneAt: null },
      { id: "not-a-uuid", title: "Broken" },
    ],
  });
  assert.equal(file.version, 2);
  assert.equal(file.groups.length, 2);
  const bound = file.groups.find((entry) => entry.projectKey === "/home/a/proj-a");
  const global = file.groups.find((entry) => entry.projectKey === null);
  assert.ok(bound && global);
  // The group's name is the folder's own name.
  assert.equal(bound.name, "proj-a");
  assert.deepEqual(bound.tasks.map((entry) => entry.title), ["A1", "A2"]);
  assert.ok(bound.tasks.every((entry) => entry.groupId === bound.id));
  assert.deepEqual(global.tasks.map((entry) => entry.title), ["Global"]);
});

test("the store size limit is the module's own constant", () => {
  assert.equal(isTodoFileTooLarge("x".repeat(TODOS_MAX_BYTES - 1)), false);
  assert.equal(isTodoFileTooLarge("x".repeat(TODOS_MAX_BYTES + 1)), true);
});

test("parseTodoRequest validates group requests", () => {
  const created = parseTodoRequest({ action: "create-group", name: "  Sprint 1  ", projectKey: "/p", projectRoot: "/p" });
  assert.equal(created.ok, true);
  assert.deepEqual(created.request, { action: "create-group", name: "Sprint 1", projectKey: "/p", projectRoot: "/p" });
  // A global view group is unbound: absent or empty keys read as null.
  const unbound = parseTodoRequest({ action: "create-group", name: "Misc" });
  assert.deepEqual(unbound.request, { action: "create-group", name: "Misc", projectKey: null, projectRoot: null });
  assert.equal(parseTodoRequest({ action: "create-group", name: "" }).ok, false);

  const renamed = parseTodoRequest({ action: "rename-group", id: GROUP_ID, name: "New" });
  assert.deepEqual(renamed.request, { action: "rename-group", id: GROUP_ID, name: "New" });
  assert.equal(parseTodoRequest({ action: "rename-group", id: "junk", name: "New" }).ok, false);

  const bound = parseTodoRequest({ action: "bind-group", id: GROUP_ID, projectKey: "/p", projectRoot: "/p" });
  assert.equal(bound.ok, true);
  const unbind = parseTodoRequest({ action: "bind-group", id: GROUP_ID, projectKey: null, projectRoot: null });
  assert.equal(unbind.ok, true);
  // Bind and unbind go together: one field alone is refused.
  assert.equal(parseTodoRequest({ action: "bind-group", id: GROUP_ID, projectKey: "/p", projectRoot: null }).ok, false);

  const deleted = parseTodoRequest({ action: "delete-group", id: GROUP_ID, mode: "move", targetGroupId: TASK_ID });
  assert.equal(deleted.ok, true);
  assert.equal(parseTodoRequest({ action: "delete-group", id: GROUP_ID, mode: "keep" }).ok, false);
  assert.equal(parseTodoRequest({ action: "delete-group", id: GROUP_ID, mode: "move", targetGroupId: "junk" }).ok, false);
});

test("parseTodoRequest validates task requests", () => {
  const created = parseTodoRequest({ action: "create-task", groupId: GROUP_ID, title: "  Buy milk  ", urgency: 2 });
  assert.equal(created.ok, true);
  assert.deepEqual(created.request, {
    action: "create-task",
    groupId: GROUP_ID,
    title: "Buy milk",
    urgency: 2,
    dueDate: null,
  });
  assert.equal(parseTodoRequest({ action: "create-task", groupId: "junk", title: "x" }).ok, false);
  assert.equal(parseTodoRequest({ action: "create-task", groupId: GROUP_ID, title: "x", urgency: 3 }).ok, false);
  assert.equal(parseTodoRequest({ action: "create-task", groupId: GROUP_ID, title: "x", dueDate: "tomorrow" }).ok, false);

  const updated = parseTodoRequest({
    action: "update-task",
    id: TASK_ID,
    patch: { status: "done", dueDate: null, detail: "notes" },
  });
  assert.equal(updated.ok, true);
  assert.deepEqual(updated.request.patch, { status: "done", dueDate: null, detail: "notes" });
  assert.equal(parseTodoRequest({ action: "update-task", id: TASK_ID, patch: {} }).ok, false);
  assert.equal(parseTodoRequest({ action: "update-task", id: TASK_ID }).ok, false);

  const moved = parseTodoRequest({ action: "move-task", id: TASK_ID, groupId: GROUP_ID, beforeTaskId: TASK_ID });
  assert.equal(moved.ok, true);
  assert.equal(parseTodoRequest({ action: "move-task", id: TASK_ID, groupId: "junk" }).ok, false);

  assert.deepEqual(parseTodoRequest({ action: "delete-task", id: TASK_ID }), { ok: true, request: { action: "delete-task", id: TASK_ID } });
  assert.equal(parseTodoRequest({ action: "delete-task", id: "nope" }).ok, false);
});

test("parseTodoRequest validates attachment requests", () => {
  const added = parseTodoRequest({
    action: "add-attachment",
    taskId: TASK_ID,
    attachment: { id: GROUP_ID, name: "spec.md", size: 42, type: "text/markdown" },
  });
  assert.equal(added.ok, true);
  assert.deepEqual(added.request.attachment, { id: GROUP_ID, name: "spec.md", size: 42, type: "text/markdown" });
  // Path parts are stripped from the name at parse time too.
  const cleaned = parseTodoRequest({
    action: "add-attachment",
    taskId: TASK_ID,
    attachment: { id: GROUP_ID, name: "../../x", size: 1, type: "" },
  });
  assert.equal(cleaned.ok, true);
  assert.equal(cleaned.request.attachment.name, "....x");
  assert.equal(parseTodoRequest({ action: "add-attachment", taskId: "junk", attachment: {} }).ok, false);
  assert.equal(parseTodoRequest({ action: "add-attachment", taskId: TASK_ID, attachment: { id: GROUP_ID, size: 1 } }).ok, false);

  const deleted = parseTodoRequest({ action: "delete-attachment", taskId: TASK_ID, attachmentId: GROUP_ID });
  assert.equal(deleted.ok, true);
  assert.equal(parseTodoRequest({ action: "delete-attachment", taskId: TASK_ID, attachmentId: "junk" }).ok, false);
});

test("parseTodoRequest validates clear-done", () => {
  const all = parseTodoRequest({ action: "clear-done" });
  assert.deepEqual(all.request, { action: "clear-done" });
  const scoped = parseTodoRequest({ action: "clear-done", groupId: GROUP_ID });
  assert.deepEqual(scoped.request, { action: "clear-done", groupId: GROUP_ID });
  assert.equal(parseTodoRequest({ action: "clear-done", groupId: "junk" }).ok, false);
  assert.equal(parseTodoRequest(null).ok, false);
  assert.equal(parseTodoRequest({ action: "nope" }).ok, false);
});

test("referencedAttachmentIds collects the detail's image references", () => {
  const ATT = "0b0e5c1e-9c3d-4a2b-8f0a-1b2c3d4e5f60";
  const detail = `<p>before</p><img src="/api/todos/attachments/${ATT}" width="60%"><p>after</p>`;
  assert.deepEqual([...referencedAttachmentIds(detail)], [ATT]);
  // Case-insensitive hex, deduplicated.
  assert.deepEqual(
    [...referencedAttachmentIds(`<img src="/api/todos/attachments/${ATT.toUpperCase()}"><img src="/api/todos/attachments/${ATT}">`)],
    [ATT],
  );
  // Inline base64 (old data) and plain text reference nothing.
  assert.equal(referencedAttachmentIds('<img src="data:image/png;base64,AAAA">').size, 0);
  assert.equal(referencedAttachmentIds("no images here").size, 0);
  assert.equal(referencedAttachmentIds("").size, 0);
  // A near-miss URL is not a reference.
  assert.equal(referencedAttachmentIds('<img src="/api/todos/attachments/not-a-uuid">').size, 0);
});
