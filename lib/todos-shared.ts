import { isRecord } from "./is-record";

// The todo list (`pi-web-todos.json` beside pi's own files, `/api/todos`),
// following Indicatorlight's focudo model: groups hold tasks, and a group may
// be associated with a project through the same stable workspace key the
// sidebar's grouping uses (`workspaceKeyOf`). The mapping the user asked for
// lives there:
//   - the global view shows every group (bound ones labelled with their
//     project, unbound ones are global catch-alls);
//   - a project's view shows only the groups bound to it, and a group created
//     there is bound at once.
//
// This module is the pure half of the feature (types, normalization, request
// parsing, legacy migration) so the client and the route agree by
// construction; `lib/todos.ts` holds the file store.

export const TODOS_VERSION = 2;
/** At most 200 groups: a grouping, not a database. */
export const MAX_GROUPS = 200;
/** At most 2000 tasks in all. */
export const MAX_TASKS = 2000;
/** At most 500 tasks in one group. */
export const MAX_TASKS_PER_GROUP = 500;
/** Cap for a group's name, in code points. */
export const MAX_GROUP_NAME_LENGTH = 80;
/** Cap for a task's title, in code points. */
export const MAX_TITLE_LENGTH = 200;
/** Cap for a task's detail text, in code points. The detail is the editor's
 *  HTML (or legacy plain text), and pasted images ride inline as base64, so
 *  this is two orders above the old plain-text cap. */
export const MAX_DETAIL_LENGTH = 200000;
/** Cap for a project root path stored on a group, in UTF-8 bytes. */
export const MAX_PROJECT_ROOT_BYTES = 1024;
/** The whole file may not exceed this, as UTF-8 JSON: inline images ride in
 *  the detail HTML, so the old 2 MiB cap would reject a few screenshots. */
export const TODOS_MAX_BYTES = 8 * 1024 * 1024;
/** At most this many attachments on one task. */
export const MAX_ATTACHMENTS_PER_TASK = 20;
/** One attachment file may not exceed this. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** Cap for an attachment's stored display name, in code points. */
export const MAX_ATTACHMENT_NAME_LENGTH = 200;

export type TodoStatus = "todo" | "in_progress" | "done";
export const TODO_STATUSES: readonly TodoStatus[] = ["todo", "in_progress", "done"];

/** 0 normal / 1 urgent / 2 very urgent, as Indicatorlight's focudo list. */
export type TodoUrgency = 0 | 1 | 2;
export const TODO_URGENCIES: readonly TodoUrgency[] = [0, 1, 2];

export interface TodoAttachment {
  /** A UUID; the file lives on disk under this id, never under the name. */
  id: string;
  /** The display name at upload time, path separators stripped. */
  name: string;
  size: number;
  /** MIME type at upload time; empty string when unknown. */
  type: string;
}

export interface TodoTask {
  /** A UUID the server mints. */
  id: string;
  /** The group holding the task; always a group of the same file. */
  groupId: string;
  title: string;
  /** The editor's HTML, or legacy plain text (anything not starting with "<").
   *  Pasted/dropped images ride inline as base64, as Indicatorlight does. */
  detail: string;
  status: TodoStatus;
  urgency: TodoUrgency;
  /** A plain local date, "YYYY-MM-DD"; null = none. A date, not a timestamp:
   *  due days are compared in the viewer's calendar. */
  dueDate: string | null;
  /** Order inside the group, ascending; ties by createdAt. */
  sortOrder: number;
  /** Non-image files attached to the task; files on disk, metadata here. */
  attachments: TodoAttachment[];
  createdAt: number;
  updatedAt: number;
  /** Set when status last became "done"; cleared otherwise. */
  doneAt: number | null;
}

export interface TodoGroup {
  /** A UUID the server mints. */
  id: string;
  name: string;
  /** The project's stable workspace key, or null for an unbound (global) group. */
  projectKey: string | null;
  /** The project root path at binding time: kept so the label survives a
   *  project whose folder is gone or whose key moved. */
  projectRoot: string | null;
  /** Order among the groups, ascending; ties by createdAt. */
  sortOrder: number;
  createdAt: number;
  tasks: TodoTask[];
}

export interface TodoFile {
  version: typeof TODOS_VERSION;
  groups: TodoGroup[];
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** A workspace key is a path-shaped string; anything longer cannot be one. */
const MAX_PROJECT_KEY_LENGTH = 1024;

export function isTodoStatus(value: unknown): value is TodoStatus {
  return value === "todo" || value === "in_progress" || value === "done";
}

export function isTodoUrgency(value: unknown): value is TodoUrgency {
  return value === 0 || value === 1 || value === 2;
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function codePoints(text: string): number {
  return Array.from(text).length;
}

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || codePoints(trimmed) > maxLength) return null;
  return trimmed;
}

function cleanProjectRef(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  // A C0/C1 control or a line separator cannot appear in a real path.
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(trimmed)) return null;
  return trimmed;
}

function cleanDueDate(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return undefined;
  const time = Date.parse(`${value}T00:00:00`);
  return Number.isNaN(time) ? undefined : value;
}

function cleanTimestamp(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return value;
}

function normalizeTask(value: unknown, groupId: string): TodoTask | null {
  if (!isRecord(value)) return null;
  if (!isUuid(value.id)) return null;
  const title = cleanText(value.title, MAX_TITLE_LENGTH);
  if (!title) return null;
  const status = isTodoStatus(value.status) ? value.status : "todo";
  const detail = typeof value.detail === "string"
    ? Array.from(value.detail).slice(0, MAX_DETAIL_LENGTH).join("")
    : "";
  const urgency = isTodoUrgency(value.urgency) ? value.urgency : 0;
  const dueDate = cleanDueDate(value.dueDate);
  if (dueDate === undefined) return null;
  const createdAt = cleanTimestamp(value.createdAt);
  if (createdAt === undefined || createdAt === null) return null;
  const updatedAt = cleanTimestamp(value.updatedAt) ?? createdAt;
  const doneAt = cleanTimestamp(value.doneAt) ?? (status === "done" ? updatedAt : null);
  const sortOrder = cleanTimestamp(value.sortOrder) ?? 0;
  const attachments: TodoAttachment[] = [];
  if (Array.isArray(value.attachments)) {
    for (const entry of value.attachments.slice(0, MAX_ATTACHMENTS_PER_TASK)) {
      const attachment = normalizeAttachment(entry);
      if (attachment) attachments.push(attachment);
    }
  }
  return {
    id: value.id,
    groupId,
    title,
    detail,
    status,
    urgency,
    dueDate,
    sortOrder,
    attachments,
    createdAt,
    updatedAt,
    doneAt,
  };
}

function normalizeAttachment(value: unknown): TodoAttachment | null {
  if (!isRecord(value)) return null;
  if (!isUuid(value.id)) return null;
  // The display name never carries a path or a control character: the file on
  // disk lives under the id alone, and the name is a label only.
  const name = cleanAttachmentName(value.name);
  if (!name) return null;
  const size = cleanTimestamp(value.size);
  if (size === undefined || size === null) return null;
  const type = typeof value.type === "string" && /^[\w.+-]+\/[\w.+*-]+(\s*;\s*[\w=-]+)*$/.test(value.type)
    ? value.type.slice(0, 100)
    : "";
  return { id: value.id, name, size, type };
}

function cleanAttachmentName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const safe = trimmed.replace(/[\\/\u0000-\u001f\u007f]/g, "").trim();
  if (!safe || codePoints(safe) > MAX_ATTACHMENT_NAME_LENGTH) return null;
  return safe;
}

function normalizeGroup(value: unknown): TodoGroup | null {
  if (!isRecord(value)) return null;
  if (!isUuid(value.id)) return null;
  const name = cleanText(value.name, MAX_GROUP_NAME_LENGTH);
  if (!name) return null;
  const projectKey = value.projectKey === null || value.projectKey === undefined
    ? null
    : cleanProjectRef(value.projectKey, MAX_PROJECT_KEY_LENGTH);
  const projectRoot = value.projectRoot === null || value.projectRoot === undefined
    ? null
    : cleanProjectRef(value.projectRoot, MAX_PROJECT_ROOT_BYTES);
  const createdAt = cleanTimestamp(value.createdAt) ?? 0;
  const sortOrder = cleanTimestamp(value.sortOrder) ?? 0;
  const tasks: TodoTask[] = [];
  if (Array.isArray(value.tasks)) {
    for (const entry of value.tasks.slice(0, MAX_TASKS_PER_GROUP)) {
      const task = normalizeTask(entry, value.id);
      if (task) tasks.push(task);
    }
  }
  return { id: value.id, name, projectKey, projectRoot, sortOrder, createdAt, tasks };
}

/** The folder's own name, from a path; the fallback for a migrated group's name. */
function pathLabel(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length ? (parts[parts.length - 1] || path) : path;
}

/**
 * Legacy version 1 files (flat tasks carrying `projectKey`, written by the
 * first cut of this feature) migrate to groups: one group per project key,
 * named after the folder, plus one for the global tasks. Tasks keep their
 * fields; they lose nothing but the flat view.
 */
function migrateLegacyTasks(tasks: unknown[]): TodoGroup[] {
  const byKey = new Map<string, TodoGroup>();
  const groups: TodoGroup[] = [];
  const now = Date.now();
  let order = 0;
  const groupFor = (projectKey: string | null, projectRoot: string | null): TodoGroup => {
    const key = projectKey ?? "";
    let group = byKey.get(key);
    if (!group) {
      group = {
        id: crypto.randomUUID(),
        name: (projectRoot && pathLabel(projectRoot)) || (projectKey && pathLabel(projectKey)) || "Global",
        projectKey,
        projectRoot,
        sortOrder: order++,
        createdAt: now,
        tasks: [],
      };
      byKey.set(key, group);
      groups.push(group);
    }
    return group;
  };
  for (const entry of tasks) {
    if (!isRecord(entry)) continue;
    const projectKey = typeof entry.projectKey === "string" && entry.projectKey.trim()
      ? entry.projectKey.trim()
      : null;
    const projectRoot = typeof entry.projectRoot === "string" && entry.projectRoot.trim()
      ? entry.projectRoot.trim()
      : null;
    const legacy: Record<string, unknown> = { ...entry };
    const task = normalizeTask(legacy, "") as Omit<TodoTask, "groupId"> | null;
    if (!task) continue;
    const group = groupFor(projectKey, projectRoot);
    group.tasks.push({ ...task, groupId: group.id });
  }
  return groups;
}

/** A parsed file: a valid group list, else an empty one. Reads legacy flat files too. */
export function normalizeTodoFile(value: unknown): TodoFile {
  if (!isRecord(value)) return { version: TODOS_VERSION, groups: [] };
  if (value.version === 1 && Array.isArray(value.tasks) && !Array.isArray(value.groups)) {
    return { version: TODOS_VERSION, groups: migrateLegacyTasks(value.tasks) };
  }
  if (value.version !== TODOS_VERSION || !Array.isArray(value.groups)) {
    return { version: TODOS_VERSION, groups: [] };
  }
  const groups: TodoGroup[] = [];
  const seen = new Set<string>();
  const taskIds = new Set<string>();
  let taskCount = 0;
  for (const entry of value.groups) {
    const group = normalizeGroup(entry);
    if (!group || seen.has(group.id)) continue;
    seen.add(group.id);
    // First occurrence wins; later same-id entries (or a duplicate task id in
    // another group) are dropped, not copied.
    group.tasks = group.tasks.filter((task) => {
      if (taskIds.has(task.id)) return false;
      taskIds.add(task.id);
      return true;
    });
    taskCount += group.tasks.length;
    groups.push(group);
    if (taskCount >= MAX_TASKS) {
      group.tasks = group.tasks.slice(0, Math.max(0, group.tasks.length - (taskCount - MAX_TASKS)));
      break;
    }
  }
  return { version: TODOS_VERSION, groups };
}

/** The file bytes may not exceed this; larger reads are refused, never truncated into loss. */
export function isTodoFileTooLarge(text: string): boolean {
  return new TextEncoder().encode(text).length > TODOS_MAX_BYTES;
}

export interface TodoCreateGroupRequest {
  action: "create-group";
  name: string;
  projectKey?: string | null;
  projectRoot?: string | null;
}

export interface TodoRenameGroupRequest {
  action: "rename-group";
  id: string;
  name: string;
}

/** Bind a group to a project (both fields), or unbind it (both null). */
export interface TodoBindGroupRequest {
  action: "bind-group";
  id: string;
  projectKey: string | null;
  projectRoot: string | null;
}

export interface TodoDeleteGroupRequest {
  action: "delete-group";
  id: string;
  mode: "delete" | "move";
  /** Where the tasks go in "move" mode; absent = the first other group. */
  targetGroupId?: string;
}

export interface TodoCreateTaskRequest {
  action: "create-task";
  groupId: string;
  title: string;
  urgency?: TodoUrgency;
  dueDate?: string | null;
}

export interface TodoUpdateTaskRequest {
  action: "update-task";
  id: string;
  patch: {
    title?: string;
    detail?: string;
    status?: TodoStatus;
    urgency?: TodoUrgency;
    dueDate?: string | null;
  };
}

export interface TodoDeleteTaskRequest {
  action: "delete-task";
  id: string;
}

/** Move a task into a group, appended; with `beforeTaskId`, before that task (same group). */
export interface TodoMoveTaskRequest {
  action: "move-task";
  id: string;
  groupId: string;
  beforeTaskId?: string;
}

export interface TodoClearDoneRequest {
  action: "clear-done";
  /** That group's done tasks; absent = everywhere. */
  groupId?: string;
}

/** Metadata for one file already written to the attachments dir by the upload route. */
export interface TodoAddAttachmentRequest {
  action: "add-attachment";
  taskId: string;
  attachment: TodoAttachment;
}

export interface TodoDeleteAttachmentRequest {
  action: "delete-attachment";
  taskId: string;
  attachmentId: string;
}

export type TodoRequest =
  | TodoCreateGroupRequest
  | TodoRenameGroupRequest
  | TodoBindGroupRequest
  | TodoDeleteGroupRequest
  | TodoCreateTaskRequest
  | TodoUpdateTaskRequest
  | TodoDeleteTaskRequest
  | TodoMoveTaskRequest
  | TodoClearDoneRequest
  | TodoAddAttachmentRequest
  | TodoDeleteAttachmentRequest;

export type TodoRequestParse =
  | { ok: true; request: TodoRequest }
  | { ok: false; error: string };

function parseProjectKey(value: unknown): { projectKey: string | null; error?: string } {
  if (value === null || value === undefined || value === "") return { projectKey: null };
  const cleaned = cleanProjectRef(value, MAX_PROJECT_KEY_LENGTH);
  return cleaned ? { projectKey: cleaned } : { projectKey: null, error: "Invalid projectKey" };
}

function parseProjectRoot(value: unknown): { projectRoot: string | null; error?: string } {
  if (value === null || value === undefined || value === "") return { projectRoot: null };
  const cleaned = cleanProjectRef(value, MAX_PROJECT_ROOT_BYTES);
  return cleaned ? { projectRoot: cleaned } : { projectRoot: null, error: "Invalid projectRoot" };
}

export function parseTodoRequest(body: unknown): TodoRequestParse {
  if (!isRecord(body) || typeof body.action !== "string") {
    return { ok: false, error: "Expected an object with an action" };
  }
  switch (body.action) {
    case "create-group": {
      const name = cleanText(body.name, MAX_GROUP_NAME_LENGTH);
      if (!name) return { ok: false, error: `A name of 1-${MAX_GROUP_NAME_LENGTH} code points is required` };
      const key = parseProjectKey(body.projectKey);
      if (key.error) return { ok: false, error: key.error };
      const root = parseProjectRoot(body.projectRoot);
      if (root.error) return { ok: false, error: root.error };
      return {
        ok: true,
        request: { action: "create-group", name, projectKey: key.projectKey, projectRoot: root.projectRoot },
      };
    }
    case "rename-group": {
      if (!isUuid(body.id)) return { ok: false, error: "A group id is required" };
      const name = cleanText(body.name, MAX_GROUP_NAME_LENGTH);
      if (!name) return { ok: false, error: `A name of 1-${MAX_GROUP_NAME_LENGTH} code points is required` };
      return { ok: true, request: { action: "rename-group", id: body.id, name } };
    }
    case "bind-group": {
      if (!isUuid(body.id)) return { ok: false, error: "A group id is required" };
      // Bind and unbind go together: a binding names the project and keeps its
      // root, an unbinding clears both. One field alone is refused.
      const hasKey = body.projectKey !== null && body.projectKey !== undefined && body.projectKey !== "";
      const hasRoot = body.projectRoot !== null && body.projectRoot !== undefined && body.projectRoot !== "";
      if (hasKey !== hasRoot) {
        return { ok: false, error: "projectKey and projectRoot bind or unbind together" };
      }
      const key = parseProjectKey(body.projectKey);
      if (key.error) return { ok: false, error: key.error };
      const root = parseProjectRoot(body.projectRoot);
      if (root.error) return { ok: false, error: root.error };
      return {
        ok: true,
        request: { action: "bind-group", id: body.id, projectKey: key.projectKey, projectRoot: root.projectRoot },
      };
    }
    case "delete-group": {
      if (!isUuid(body.id)) return { ok: false, error: "A group id is required" };
      if (body.mode !== "delete" && body.mode !== "move") {
        return { ok: false, error: "mode must be delete or move" };
      }
      if (body.targetGroupId !== undefined && !isUuid(body.targetGroupId)) {
        return { ok: false, error: "targetGroupId must be a group id" };
      }
      return {
        ok: true,
        request: {
          action: "delete-group",
          id: body.id,
          mode: body.mode,
          ...(body.targetGroupId !== undefined ? { targetGroupId: body.targetGroupId } : {}),
        },
      };
    }
    case "create-task": {
      if (!isUuid(body.groupId)) return { ok: false, error: "A groupId is required" };
      const title = cleanText(body.title, MAX_TITLE_LENGTH);
      if (!title) return { ok: false, error: `A title of 1-${MAX_TITLE_LENGTH} code points is required` };
      const urgency = body.urgency === undefined ? 0 : body.urgency;
      if (!isTodoUrgency(urgency)) return { ok: false, error: "urgency must be 0, 1 or 2" };
      const dueDate = cleanDueDate(body.dueDate ?? null);
      if (dueDate === undefined) return { ok: false, error: "dueDate must be YYYY-MM-DD or null" };
      return {
        ok: true,
        request: { action: "create-task", groupId: body.groupId, title, urgency, dueDate },
      };
    }
    case "update-task": {
      if (!isUuid(body.id)) return { ok: false, error: "A task id is required" };
      if (!isRecord(body.patch)) return { ok: false, error: "Expected a patch object" };
      const patch: TodoUpdateTaskRequest["patch"] = {};
      const raw = body.patch;
      if (raw.title !== undefined) {
        const title = cleanText(raw.title, MAX_TITLE_LENGTH);
        if (!title) return { ok: false, error: `A title of 1-${MAX_TITLE_LENGTH} code points is required` };
        patch.title = title;
      }
      if (raw.detail !== undefined) {
        if (typeof raw.detail !== "string" || codePoints(raw.detail) > MAX_DETAIL_LENGTH) {
          return { ok: false, error: `detail must be a string of at most ${MAX_DETAIL_LENGTH} code points` };
        }
        patch.detail = raw.detail;
      }
      if (raw.status !== undefined) {
        if (!isTodoStatus(raw.status)) return { ok: false, error: "status must be todo, in_progress or done" };
        patch.status = raw.status;
      }
      if (raw.urgency !== undefined) {
        if (!isTodoUrgency(raw.urgency)) return { ok: false, error: "urgency must be 0, 1 or 2" };
        patch.urgency = raw.urgency;
      }
      if (raw.dueDate !== undefined) {
        const dueDate = cleanDueDate(raw.dueDate);
        if (dueDate === undefined) return { ok: false, error: "dueDate must be YYYY-MM-DD or null" };
        patch.dueDate = dueDate;
      }
      if (Object.keys(patch).length === 0) return { ok: false, error: "The patch changes nothing" };
      return { ok: true, request: { action: "update-task", id: body.id, patch } };
    }
    case "delete-task": {
      if (!isUuid(body.id)) return { ok: false, error: "A task id is required" };
      return { ok: true, request: { action: "delete-task", id: body.id } };
    }
    case "move-task": {
      if (!isUuid(body.id)) return { ok: false, error: "A task id is required" };
      if (!isUuid(body.groupId)) return { ok: false, error: "A groupId is required" };
      if (body.beforeTaskId !== undefined && !isUuid(body.beforeTaskId)) {
        return { ok: false, error: "beforeTaskId must be a task id" };
      }
      return {
        ok: true,
        request: {
          action: "move-task",
          id: body.id,
          groupId: body.groupId,
          ...(body.beforeTaskId !== undefined ? { beforeTaskId: body.beforeTaskId } : {}),
        },
      };
    }
    case "clear-done": {
      if (body.groupId === undefined) return { ok: true, request: { action: "clear-done" } };
      if (!isUuid(body.groupId)) return { ok: false, error: "groupId must be a group id" };
      return { ok: true, request: { action: "clear-done", groupId: body.groupId } };
    }
    case "add-attachment": {
      if (!isUuid(body.taskId)) return { ok: false, error: "A taskId is required" };
      const attachment = normalizeAttachment(body.attachment);
      if (!attachment) return { ok: false, error: "A valid attachment (id, name, size) is required" };
      return { ok: true, request: { action: "add-attachment", taskId: body.taskId, attachment } };
    }
    case "delete-attachment": {
      if (!isUuid(body.taskId)) return { ok: false, error: "A taskId is required" };
      if (!isUuid(body.attachmentId)) return { ok: false, error: "An attachmentId is required" };
      return { ok: true, request: { action: "delete-attachment", taskId: body.taskId, attachmentId: body.attachmentId } };
    }
    default:
      return { ok: false, error: "Unknown action" };
  }
}

export interface TodoErrorResponse {
  error: string;
}

export interface TodoStateResponse {
  groups: TodoGroup[];
}

/**
 * The attachment ids a task's detail HTML references as images
 * (`<img src="/api/todos/attachments/<uuid>">`). Saving a detail that no
 * longer references a pasted image lets the store unlink that file.
 */
export function referencedAttachmentIds(detail: string): Set<string> {
  const ids = new Set<string>();
  if (!detail) return ids;
  const pattern = /\/api\/todos\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
  for (const match of detail.matchAll(pattern)) ids.add(match[1].toLowerCase());
  return ids;
}
