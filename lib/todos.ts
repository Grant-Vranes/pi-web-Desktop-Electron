import { mkdirSync, renameSync, rmSync, writeFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import { writePrivateFileAtomicSync } from "./atomic-file";
import { serializeByKey } from "./key-serializer";
import { readRegularFileText } from "./regular-file";
import { errorCode } from "./errors";
import { errorMessage } from "./errors";
import {
  isTodoFileTooLarge,
  MAX_ATTACHMENTS_PER_TASK,
  MAX_GROUPS,
  MAX_TASKS,
  MAX_TASKS_PER_GROUP,
  normalizeTodoFile,
  referencedAttachmentIds,
  TODOS_MAX_BYTES,
  type TodoFile,
  type TodoGroup,
  type TodoRequest,
  type TodoTask,
} from "./todos-shared";

// The todo store (`pi-web-todos.json` beside pi's own files; the model and the
// rules are in `lib/todos-shared.ts`). Groups hold tasks, and a group may be
// bound to a project through the sidebar's workspace key. The file holds what
// the user chose, so like the session UI state it is never rebuilt: writes are
// serialized in-process, locked against other processes, replaced atomically,
// and a file that cannot be parsed is set aside, never overwritten.

export class TodosLockedError extends Error {
  constructor(message = "Another process holds the todos lock") {
    super(message);
    this.name = "TodosLockedError";
  }
}

export class TodosFullError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TodosFullError";
  }
}

export class TodoMissingError extends Error {
  constructor(message = "That group or task no longer exists") {
    super(message);
    this.name = "TodoMissingError";
  }
}

// 8MB, the store's own limit: old files grew past 2MB with inline base64
// images, and migration must be able to read them whole.
const MAX_BYTES = TODOS_MAX_BYTES;

const LOCK_OPTIONS = {
  realpath: false,
  retries: { retries: 10, factor: 2, minTimeout: 20, maxTimeout: 500 },
};

// Route handlers are bundled separately and hot reload re-evaluates modules; globalThis keeps one queue per process.
const QUEUE_KEY: symbol = Symbol.for("pi-web:todos-write-queue");

interface CachedRead {
  mtimeMs: number;
  size: number;
  ino: number;
  file: TodoFile;
}

declare global {
  var __piWebTodosCache: { reads: Map<string, CachedRead>; migrate: Set<string> } | undefined;
}

function cache(): { reads: Map<string, CachedRead>; migrate: Set<string> } {
  return (globalThis.__piWebTodosCache ??= { reads: new Map(), migrate: new Set() });
}

export function getTodosPath(agentDir = getAgentDir()): string {
  return join(agentDir, "pi-web-todos.json");
}

/** Attachment files live under this dir, named by their id alone. */
export function getTodosAttachmentsDir(agentDir = getAgentDir()): string {
  return join(agentDir, "pi-web-todos-attachments");
}

function deleteAttachmentFile(attachmentId: string, agentDir = getAgentDir()): void {
  try {
    rmSync(join(getTodosAttachmentsDir(agentDir), attachmentId), { force: true });
  } catch (error) {
    console.warn(`[pi-web] could not delete the attachment file ${attachmentId}: ${errorMessage(error)}`);
  }
}

function emptyFile(): TodoFile {
  return { version: 2, groups: [] };
}

interface InlineImage {
  taskId: string;
  data: string;
}

/** Every `data:` image src in any task's detail, with its owning task id. */
function collectInlineImages(file: TodoFile): InlineImage[] {
  const found: InlineImage[] = [];
  for (const group of file.groups) {
    for (const task of group.tasks) {
      if (!task.detail.includes("data:")) continue;
      for (const match of task.detail.matchAll(/<img[^>]*src="data:([^"]+)"/g)) {
        found.push({ taskId: task.id, data: match[1] });
      }
    }
  }
  return found;
}

function extensionForMime(mime: string): string {
  const table: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/svg+xml": "svg",
  };
  return table[mime.toLowerCase()] ?? "png";
}

/**
 * Detail still referencing an inline base64 image (pre-attachment-storage
 * data) has each image stored as an attachment file and its src rewritten to
 * the attachment URL. Best effort per image: one undecodable or unwritable
 * image keeps its data URL rather than losing the picture.
 */
function migrateInlineImages(file: TodoFile, agentDir: string): boolean {
  let moved = false;
  for (const { taskId, data } of collectInlineImages(file)) {
    const comma = data.indexOf(",");
    const meta = comma >= 0 ? data.slice(0, comma) : "";
    const payload = comma >= 0 ? data.slice(comma + 1) : "";
    if (!/;base64/i.test(meta) || !payload) continue;
    let bytes: Buffer;
    try {
      bytes = Buffer.from(payload, "base64");
    } catch {
      continue;
    }
    if (bytes.length === 0) continue;
    const id = crypto.randomUUID();
    const dir = getTodosAttachmentsDir(agentDir);
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, id), bytes, { mode: 0o600 });
    } catch (error) {
      console.warn(`[pi-web] could not store an inline todo image as an attachment: ${errorMessage(error)}`);
      continue;
    }
    const mime = /^data:([^;]+)/.exec(meta)?.[1] ?? "image/png";
    for (const group of file.groups) {
      const task = group.tasks.find((entry) => entry.id === taskId);
      if (!task) continue;
      task.detail = task.detail.replace(`src="data:${data}"`, `src="/api/todos/attachments/${id}"`);
      if (!task.attachments.some((entry) => entry.id === id)) {
        task.attachments.push({ id, name: `image.${extensionForMime(mime)}`, size: bytes.length, type: mime });
      }
      break;
    }
    moved = true;
  }
  return moved;
}

/** Files for attachment ids that no metadata entry references anymore. */
function pruneAttachmentFiles(ids: Iterable<string>, agentDir: string): void {
  for (const id of ids) deleteAttachmentFile(id, agentDir);
}

/**
 * The file's groups through the stat-keyed cache. Missing reads as empty; a
 * file that is not a regular one or is too large also reads as empty (warned),
 * since the todos are a convenience, not a boundary the way session files are.
 */
function loadFile(path: string): TodoFile {
  let stats;
  try {
    stats = statSync(path);
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      cache().reads.delete(path);
      return emptyFile();
    }
    throw error;
  }
  const cached = cache().reads.get(path);
  // An atomic replace gives the file a new inode, so a write within the mtime's granularity is still seen.
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size && cached.ino === stats.ino) {
    return cached.file;
  }
  const text = readRegularFileText(path, MAX_BYTES);
  if (text === undefined) {
    cache().reads.delete(path);
    return emptyFile();
  }
  let file: TodoFile;
  if (isTodoFileTooLarge(text)) {
    console.warn(`[pi-web] ${path} is over the todo store size limit; reading it as empty until the next change sets it aside`);
    file = emptyFile();
  } else {
    file = normalizeTodoFile(JSON.parse(text));
    // Old files carry pasted images inline as base64; the rewrite to the
    // attachment store happens on the next mutation (see updateTodos).
    if (collectInlineImages(file).length > 0) cache().migrate.add(path);
  }
  cache().reads.set(path, { mtimeMs: stats.mtimeMs, size: stats.size, ino: stats.ino, file });
  return file;
}

/** Never throws; missing/corrupt → empty (does not rewrite on read). */
export function readTodos(path?: string): TodoGroup[] {
  try {
    return structuredClone(loadFile(path ?? getTodosPath()).groups);
  } catch (error) {
    console.warn(`[pi-web] could not read the todos: ${errorMessage(error)}`);
    return [];
  }
}

/** Sets an unparsable file aside beside itself; best effort. */
function backUpCorruptFile(path: string): void {
  const backup = `${path}.corrupt-${Date.now()}`;
  try {
    renameSync(path, backup);
    console.warn(`[pi-web] ${path} could not be parsed; moved it to ${backup} and started from an empty todo list`);
  } catch (error) {
    console.warn(`[pi-web] ${path} could not be parsed and could not be moved aside (${errorMessage(error)}); starting from an empty todo list`);
  }
}

function findGroup(file: TodoFile, id: string): TodoGroup {
  const group = file.groups.find((entry) => entry.id === id);
  if (!group) throw new TodoMissingError("That group no longer exists");
  return group;
}

function findTask(file: TodoFile, id: string): { group: TodoGroup; task: TodoTask } {
  for (const group of file.groups) {
    const task = group.tasks.find((entry) => entry.id === id);
    if (task) return { group, task };
  }
  throw new TodoMissingError("That task no longer exists");
}

function nextGroupOrder(file: TodoFile): number {
  return file.groups.reduce((max, group) => Math.max(max, group.sortOrder), 0) + 1;
}

function nextTaskOrder(group: TodoGroup): number {
  return group.tasks.reduce((max, task) => Math.max(max, task.sortOrder), 0) + 1;
}

/** Whole-group renumber 1..n in the list's order: keeps moves and appends stable. */
function renumberGroup(group: TodoGroup): void {
  group.tasks.forEach((task, index) => {
    task.sortOrder = index + 1;
  });
}

function totalTasks(file: TodoFile): number {
  return file.groups.reduce((sum, group) => sum + group.tasks.length, 0);
}

/**
 * Reads the file under the lock, applies `request`, and replaces the file when
 * it changed something. Answers with the groups after it.
 */
export function updateTodos(request: TodoRequest, path?: string): Promise<TodoGroup[]> {
  const target = path ?? getTodosPath();
  return serializeByKey(QUEUE_KEY, target, async () => {
    mkdirSync(dirname(target), { recursive: true });
    let release: () => Promise<void>;
    try {
      release = await lockfile.lock(target, LOCK_OPTIONS);
    } catch (error) {
      if (errorCode(error) === "ELOCKED") throw new TodosLockedError();
      throw error;
    }
    try {
      const text = readRegularFileText(target, MAX_BYTES);
      let file: TodoFile;
      let reset = false;
      if (text === undefined) {
        file = emptyFile();
      } else if (isTodoFileTooLarge(text)) {
        backUpCorruptFile(target);
        file = emptyFile();
        reset = true;
      } else {
        try {
          file = normalizeTodoFile(JSON.parse(text));
        } catch {
          backUpCorruptFile(target);
          file = emptyFile();
          reset = true;
        }
      }
      // Old files carry pasted images inline as base64; before this mutation
      // touches anything, each is moved to the attachment store and its src
      // rewritten, so the rewrite never persists a multi-megabyte data URL.
      const migrated = collectInlineImages(file).length > 0 && migrateInlineImages(file, getAgentDir());
      const now = Date.now();
      let changed = false;

      switch (request.action) {
        case "create-group": {
          if (file.groups.length >= MAX_GROUPS) {
            throw new TodosFullError(`The todo list is full (at most ${MAX_GROUPS} groups)`);
          }
          file.groups.push({
            id: crypto.randomUUID(),
            name: request.name,
            projectKey: request.projectKey ?? null,
            projectRoot: request.projectRoot ?? null,
            sortOrder: nextGroupOrder(file),
            createdAt: now,
            tasks: [],
          });
          changed = true;
          break;
        }
        case "rename-group": {
          const group = findGroup(file, request.id);
          if (group.name !== request.name) {
            group.name = request.name;
            changed = true;
          }
          break;
        }
        case "bind-group": {
          const group = findGroup(file, request.id);
          if (group.projectKey !== (request.projectKey ?? null) || group.projectRoot !== (request.projectRoot ?? null)) {
            group.projectKey = request.projectKey ?? null;
            group.projectRoot = request.projectRoot ?? null;
            changed = true;
          }
          break;
        }
        case "delete-group": {
          const group = findGroup(file, request.id);
          if (request.mode === "move") {
            const targetGroup = (request.targetGroupId && request.targetGroupId !== group.id
              ? file.groups.find((entry) => entry.id === request.targetGroupId)
              : undefined)
              ?? file.groups.find((entry) => entry.id !== group.id);
            if (!targetGroup) throw new TodoMissingError("No other group can take the tasks");
            const moving = group.tasks;
            group.tasks = [];
            if (totalTasks(file) + moving.length > MAX_TASKS) {
              throw new TodosFullError(`The todo list is full (at most ${MAX_TASKS} tasks)`);
            }
            for (const task of moving) {
              task.groupId = targetGroup.id;
              task.sortOrder = nextTaskOrder(targetGroup);
              task.updatedAt = now;
              targetGroup.tasks.push(task);
            }
            renumberGroup(targetGroup);
          }
          file.groups = file.groups.filter((entry) => entry.id !== group.id);
          // In move mode the tasks survive in the target group; in delete
          // mode they (and their attachment files) go with the group.
          if (request.mode !== "move") {
            pruneAttachmentFiles(group.tasks.flatMap((task) => task.attachments.map((entry) => entry.id)), getAgentDir());
          }
          changed = true;
          break;
        }
        case "create-task": {
          const group = findGroup(file, request.groupId);
          if (group.tasks.length >= MAX_TASKS_PER_GROUP) {
            throw new TodosFullError(`That group is full (at most ${MAX_TASKS_PER_GROUP} tasks)`);
          }
          if (totalTasks(file) >= MAX_TASKS) {
            throw new TodosFullError(`The todo list is full (at most ${MAX_TASKS} tasks)`);
          }
          const task: TodoTask = {
            id: crypto.randomUUID(),
            groupId: group.id,
            title: request.title,
            detail: "",
            status: "todo",
            urgency: request.urgency ?? 0,
            dueDate: request.dueDate ?? null,
            sortOrder: nextTaskOrder(group),
            attachments: [],
            createdAt: now,
            updatedAt: now,
            doneAt: null,
          };
          group.tasks.push(task);
          changed = true;
          break;
        }
        case "update-task": {
          const { task } = findTask(file, request.id);
          const patch = request.patch;
          let touched = false;
          if (patch.title !== undefined && patch.title !== task.title) {
            task.title = patch.title;
            touched = true;
          }
          if (patch.detail !== undefined && patch.detail !== task.detail) {
            // An image deleted in the editor leaves its file unreferenced;
            // unlink the file and drop the metadata, so the strip does not
            // keep an entry whose file is gone.
            const before = referencedAttachmentIds(task.detail);
            const after = referencedAttachmentIds(patch.detail);
            const dropped = task.attachments.filter((entry) => before.has(entry.id) && !after.has(entry.id));
            task.detail = patch.detail;
            touched = true;
            if (dropped.length > 0) {
              const droppedIds = new Set(dropped.map((entry) => entry.id));
              task.attachments = task.attachments.filter((entry) => !droppedIds.has(entry.id));
              pruneAttachmentFiles(droppedIds, getAgentDir());
            }
          }
          if (patch.status !== undefined && patch.status !== task.status) {
            task.status = patch.status;
            touched = true;
          }
          if (patch.urgency !== undefined && patch.urgency !== task.urgency) {
            task.urgency = patch.urgency;
            touched = true;
          }
          if (patch.dueDate !== undefined && patch.dueDate !== task.dueDate) {
            task.dueDate = patch.dueDate;
            touched = true;
          }
          if (touched) {
            task.updatedAt = now;
            task.doneAt = task.status === "done" ? (task.doneAt ?? now) : null;
            changed = true;
          }
          break;
        }
        case "delete-task": {
          const { group, task } = findTask(file, request.id);
          group.tasks = group.tasks.filter((entry) => entry.id !== task.id);
          pruneAttachmentFiles(task.attachments.map((entry) => entry.id), getAgentDir());
          changed = true;
          break;
        }
        case "move-task": {
          const { group: source, task } = findTask(file, request.id);
          const targetGroup = findGroup(file, request.groupId);
          if (targetGroup.tasks.length >= MAX_TASKS_PER_GROUP && source.id !== targetGroup.id) {
            throw new TodosFullError(`That group is full (at most ${MAX_TASKS_PER_GROUP} tasks)`);
          }
          source.tasks = source.tasks.filter((entry) => entry.id !== task.id);
          let insertAt = targetGroup.tasks.length;
          if (request.beforeTaskId && request.beforeTaskId !== task.id) {
            const index = targetGroup.tasks.findIndex((entry) => entry.id === request.beforeTaskId);
            if (index >= 0) insertAt = index;
          }
          task.groupId = targetGroup.id;
          targetGroup.tasks.splice(insertAt, 0, task);
          renumberGroup(targetGroup);
          if (source.id !== targetGroup.id) renumberGroup(source);
          task.updatedAt = now;
          changed = true;
          break;
        }
        case "clear-done": {
          const before = totalTasks(file);
          const removedIds: string[] = [];
          const dropDone = (task: TodoTask) => {
            if (task.status === "done") removedIds.push(...task.attachments.map((entry) => entry.id));
            return task.status !== "done";
          };
          if (request.groupId !== undefined) {
            const group = findGroup(file, request.groupId);
            group.tasks = group.tasks.filter(dropDone);
          } else {
            for (const group of file.groups) {
              group.tasks = group.tasks.filter(dropDone);
            }
          }
          if (removedIds.length > 0) pruneAttachmentFiles(removedIds, getAgentDir());
          changed = totalTasks(file) !== before;
          break;
        }
        case "add-attachment": {
          const { task } = findTask(file, request.taskId);
          if (task.attachments.length >= MAX_ATTACHMENTS_PER_TASK) {
            throw new TodosFullError(`That task is full (at most ${MAX_ATTACHMENTS_PER_TASK} attachments)`);
          }
          if (task.attachments.some((entry) => entry.id === request.attachment.id)) {
            throw new TodoMissingError("That attachment already exists");
          }
          task.attachments.push(request.attachment);
          task.updatedAt = now;
          changed = true;
          break;
        }
        case "delete-attachment": {
          const { task } = findTask(file, request.taskId);
          const attachment = task.attachments.find((entry) => entry.id === request.attachmentId);
          if (!attachment) throw new TodoMissingError("That attachment no longer exists");
          task.attachments = task.attachments.filter((entry) => entry.id !== request.attachmentId);
          task.updatedAt = now;
          changed = true;
          // The file goes with the metadata; a missed unlink leaves an orphan
          // file under a uuid nobody references, which is harmless.
          deleteAttachmentFile(request.attachmentId);
          break;
        }
      }

      if (!changed && !reset && !migrated) return structuredClone(file.groups);
      // A pure migration (the user changed nothing) still rewrites the file:
      // that is the one chance to get the inline images out of it.
      writePrivateFileAtomicSync(target, JSON.stringify({ version: 2, groups: file.groups }, null, 2) + "\n");
      cache().reads.delete(target);
      cache().migrate.delete(target);
      return structuredClone(file.groups);
    } finally {
      await release();
    }
  });
}
