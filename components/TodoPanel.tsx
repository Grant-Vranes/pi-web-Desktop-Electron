"use client";

import { memo, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { ResizableImage } from "./todo/ResizableImage";
import { useI18n } from "@/hooks/useI18n";
import { useTodos } from "@/hooks/useTodos";
import {
  TODO_URGENCIES,
  type TodoAttachment,
  type TodoGroup,
  type TodoStatus,
  type TodoTask,
  type TodoUrgency,
} from "@/lib/todos-shared";

/**
 * The todo panel, shown as a right-panel tab (`todo:<projectKey>` for one
 * project, `todo:all` for every project). The model follows Indicatorlight's
 * focudo list: groups hold tasks, and a group may be bound to a project
 * through the sidebar's workspace key —
 *   - the global tab shows every group, bound ones labelled with their
 *     project, and a group can be (re)bound to the current project;
 *   - a project tab shows only the groups bound to it, and a group created
 *     there is bound at once;
 * so the two entries stay two views of one dataset. Tasks move between
 * groups by drag, within a group by drag onto another row.
 */

const SECTION_ORDER: TodoStatus[] = ["in_progress", "todo", "done"];

const URGENCY_ICON: Record<TodoUrgency, string> = { 0: "", 1: "🔥", 2: "🚨" };

type GroupDialog =
  | { kind: "rename"; group: TodoGroup }
  | { kind: "delete"; group: TodoGroup }
  | null;

/** Destructive single-item actions (task, attachment) ask first. */
type TaskDialog =
  | { kind: "delete-task"; task: TodoTask }
  | { kind: "delete-attachment"; task: TodoTask; attachment: TodoAttachment }
  | null;

/** The group's project label: the folder's own name, from the root kept on the group. */
function projectLabelOf(group: TodoGroup): string | null {
  const root = group.projectRoot ?? group.projectKey;
  if (!root) return null;
  const parts = root.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : root;
}

function isOverdue(task: TodoTask, today: string): boolean {
  return task.status !== "done" && task.dueDate !== null && task.dueDate < today;
}

function localToday(): string {
  const now = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

type Translate = ReturnType<typeof useI18n>["t"];

function fmtDue(dueDate: string, t: Translate): string {
  try {
    const due = new Date(`${dueDate}T00:00:00`);
    const today = new Date(localToday() + "T00:00:00");
    const diff = Math.round((due.getTime() - today.getTime()) / 86400000);
    if (diff < 0) return t("todos.dueOverdue");
    if (diff === 0) return t("todos.dueToday");
    if (diff === 1) return t("todos.dueTomorrow");
    return t("todos.dueInDays", { days: diff });
  } catch {
    return dueDate;
  }
}

const StatusDot = memo(function StatusDot({ status, onCycle }: {
  status: TodoStatus;
  onCycle: () => void;
}) {
  return (
    <button
      type="button"
      className={`todo-dot is-${status}`}
      onClick={onCycle}
      title={status}
      aria-label={status}
    />
  );
});

/** The detail is the editor's HTML; legacy plain text (anything not starting
 *  with "<", as Indicatorlight's convention) renders as paragraphs. */
function detailToHtml(detail: string): string {
  const text = detail.trim();
  if (!text) return "";
  if (text.startsWith("<")) return text;
  const escaped = text
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return escaped.split(/\n/).map((line) => `<p>${line || "<br>"}</p>`).join("");
}

/** A pasted/dropped image file, downscaled for the attachment store. Small
 *  images keep their own bytes (PNG transparency included); bigger ones are
 *  re-encoded as JPEG, so a few screenshots cannot pile megabytes on disk
 *  (the store itself only takes the file's reference, never its bytes). */
async function imageToUploadBlob(file: File): Promise<Blob> {
  if (file.size <= 300 * 1024) return file;
  try {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    const image = document.createElement("img");
    const loaded = new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = reject;
    });
    image.src = dataUrl;
    await loaded;
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file;
  }
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

const STATUS_ICON: Record<TodoStatus, string> = { todo: "○", in_progress: "▶", done: "✓" };

/** The rich editor's toolbar, the same actions as Indicatorlight's: text
 *  marks, headings, lists, quote, code block, image, undo/redo. */
function EditorToolbar({ editor, imageInputRef }: {
  editor: Editor | null;
  imageInputRef: RefObject<HTMLInputElement | null>;
}) {
  const { t } = useI18n();
  if (!editor) return <div className="todo-rte-toolbar" />;
  const btn = (active: boolean) => `todo-rte-btn${active ? " on" : ""}`;
  return (
    <div className="todo-rte-toolbar">
      <div className="todo-rte-actions">
        <button type="button" title={t("todos.ttBold")} aria-label={t("todos.ttBold")} className={btn(editor.isActive("bold"))} onClick={() => editor.chain().focus().toggleBold().run()}><b>B</b></button>
        <button type="button" title={t("todos.ttItalic")} aria-label={t("todos.ttItalic")} className={btn(editor.isActive("italic"))} onClick={() => editor.chain().focus().toggleItalic().run()}><i>I</i></button>
        <button type="button" title={t("todos.ttStrike")} aria-label={t("todos.ttStrike")} className={btn(editor.isActive("strike"))} onClick={() => editor.chain().focus().toggleStrike().run()}><s>S</s></button>
        <button type="button" title={t("todos.ttCode")} aria-label={t("todos.ttCode")} className={btn(editor.isActive("code"))} onClick={() => editor.chain().focus().toggleCode().run()}>{"‹›"}</button>
        <span className="todo-rte-sep" />
        <button type="button" title={t("todos.ttHeading")} aria-label={t("todos.ttHeading")} className={btn(editor.isActive("heading", { level: 2 }))} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>H2</button>
        <button type="button" title={t("todos.ttHeading")} aria-label={t("todos.ttHeading")} className={btn(editor.isActive("heading", { level: 3 }))} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}>H3</button>
        <span className="todo-rte-sep" />
        <button type="button" title={t("todos.ttBulletList")} aria-label={t("todos.ttBulletList")} className={btn(editor.isActive("bulletList"))} onClick={() => editor.chain().focus().toggleBulletList().run()}>•</button>
        <button type="button" title={t("todos.ttOrderedList")} aria-label={t("todos.ttOrderedList")} className={btn(editor.isActive("orderedList"))} onClick={() => editor.chain().focus().toggleOrderedList().run()}>1.</button>
        <button type="button" title={t("todos.ttTaskList")} aria-label={t("todos.ttTaskList")} className={btn(editor.isActive("taskList"))} onClick={() => editor.chain().focus().toggleTaskList().run()}>☑</button>
        <button type="button" title={t("todos.ttQuote")} aria-label={t("todos.ttQuote")} className={btn(editor.isActive("blockquote"))} onClick={() => editor.chain().focus().toggleBlockquote().run()}>❝</button>
        <button type="button" title={t("todos.ttCodeBlock")} aria-label={t("todos.ttCodeBlock")} className={btn(editor.isActive("codeBlock"))} onClick={() => editor.chain().focus().toggleCodeBlock().run()}>{"{ }"}</button>
        <span className="todo-rte-sep" />
        <button type="button" title={t("todos.ttImage")} aria-label={t("todos.ttImage")} onClick={() => imageInputRef.current?.click()}>🖼</button>
        <span className="todo-rte-sep" />
        <button type="button" title={t("todos.ttUndo")} aria-label={t("todos.ttUndo")} onClick={() => editor.chain().focus().undo().run()}>↩</button>
        <button type="button" title={t("todos.ttRedo")} aria-label={t("todos.ttRedo")} onClick={() => editor.chain().focus().redo().run()}>↪</button>
      </div>
    </div>
  );
}

/** The expanded task's detail card, laid out like Indicatorlight's detail
 *  panel: title, a status switch, a meta card (urgency, due date), the
 *  attachment strip, and the rich editor. Notes save debounced; images
 *  pasted or dropped into the editor upload as attachments and the detail
 *  references them by URL. */
function TodoDetail({ task, onPatch, onDelete, onRemoveAttachment, onCycleStatus, reload }: {
  task: TodoTask;
  onPatch: (patch: Partial<Pick<TodoTask, "title" | "detail" | "dueDate" | "urgency">>) => void;
  /** Asks first; the panel's confirm dialog owns the actual deletion. */
  onDelete: () => void;
  onRemoveAttachment: (attachment: TodoAttachment) => void;
  onCycleStatus: (status: TodoStatus) => void;
  /** Refetches after the attachments route wrote new metadata. */
  reload: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [titleDraft, setTitleDraft] = useState(task.title);
  const [saved, setSaved] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const detailTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attachInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  // The drafts follow a different task only when the panel re-uses this detail
  // for another row; the open one keeps its text while the user types.
  useEffect(() => {
    setTitleDraft(task.title);
  }, [task.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => {
    if (detailTimer.current) clearTimeout(detailTimer.current);
    if (savedTimer.current) clearTimeout(savedTimer.current);
  }, []);

  const flashSaved = () => {
    setSaved(true);
    if (savedTimer.current) clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSaved(false), 1500);
  };

  const commitTitle = () => {
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== task.title) onPatch({ title: trimmed });
    else setTitleDraft(task.title);
  };

  const saveDetail = (detail: string) => {
    if (detailTimer.current) clearTimeout(detailTimer.current);
    detailTimer.current = setTimeout(() => {
      if (detail !== task.detail) {
        onPatch({ detail });
        flashSaved();
      }
    }, 500);
  };

  const editor = useEditor({
    extensions: [
      StarterKit,
      ResizableImage.configure({ allowBase64: true }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({ placeholder: t("todos.detailPlaceholder") }),
    ],
    content: detailToHtml(task.detail),
    editorProps: {
      attributes: { class: "todo-rte-content" },
    },
    onUpdate: ({ editor: instance }) => saveDetail(instance.getHTML()),
  });

  // Paste or drop an image file → an attachment upload, then the editor
  // references it by URL (`/api/todos/attachments/<id>`); the JSON never
  // carries the bytes. The handlers sit on the editor's wrapper (React
  // events), so no ProseMirror view typing is needed; a truthy return lets
  // the caller preventDefault.
  const handleImageFiles = (files: FileList | null | undefined): boolean => {
    if (!files || files.length === 0 || !editor) return false;
    const images = Array.from(files).filter((file) => file.type.startsWith("image/"));
    if (images.length === 0) return false;
    void (async () => {
      for (const file of images) {
        try {
          const blob = await imageToUploadBlob(file);
          const form = new FormData();
          form.append("taskId", task.id);
          form.append("files", blob, blob === file ? file.name : "image.jpg");
          const response = await fetch("/api/todos/attachments", { method: "POST", body: form });
          if (!response.ok) continue;
          const body = (await response.json().catch(() => null)) as { ids?: string[] } | null;
          const id = body?.ids?.[0];
          if (id) editor.chain().focus().setImage({ src: `/api/todos/attachments/${id}` }).run();
          void reload();
        } catch { /* one bad image should not stop the rest */ }
      }
    })();
    return true;
  };

  // An external change of the same task (a status flip elsewhere) must not
  // clobber the editor while the user types; a different task re-seeds it.
  useEffect(() => {
    if (!editor) return;
    const incoming = detailToHtml(task.detail);
    if (editor.getHTML() !== incoming) {
      editor.commands.setContent(incoming, { emitUpdate: false });
    }
  }, [task.id, editor]); // eslint-disable-line react-hooks/exhaustive-deps

  const uploadFiles = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    setUploading(true);
    setUploadError(null);
    try {
      const form = new FormData();
      form.append("taskId", task.id);
      for (const file of Array.from(list)) form.append("files", file);
      const response = await fetch("/api/todos/attachments", { method: "POST", body: form });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        setUploadError(body?.error ?? t("todos.uploadFailed"));
        return;
      }
      await reload();
    } catch {
      setUploadError(t("todos.uploadFailed"));
    } finally {
      setUploading(false);
    }
  };

  const overdue = task.status !== "done" && task.dueDate !== null && task.dueDate < localToday();

  return (
    <div className="todo-detail">
      <input
        className="todo-detail-title"
        value={titleDraft}
        placeholder={t("todos.title")}
        maxLength={200}
        onChange={(event) => setTitleDraft(event.target.value)}
        onBlur={commitTitle}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            (event.target as HTMLInputElement).blur();
          }
        }}
      />
      <div className="todo-detail-toolbar">
        <div className="todo-status-switch" role="group" aria-label={t("todos.title")}>
          {(["todo", "in_progress", "done"] as TodoStatus[]).map((status) => (
            <button
              key={status}
              type="button"
              className={`todo-status-opt is-${status}${task.status === status ? " on" : ""}`}
              onClick={() => task.status !== status && onCycleStatus(status)}
            >
              <i>{STATUS_ICON[status]}</i>{t(status === "todo" ? "todos.statusTodo" : status === "in_progress" ? "todos.statusInProgress" : "todos.statusDone")}
            </button>
          ))}
        </div>
        <button type="button" className="todo-tool-btn is-danger" title={t("todos.delete")} onClick={onDelete}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
        </button>
      </div>
      <div className={`todo-detail-meta${task.status === "done" ? " is-done" : ""}`}>
        <span className="todo-meta-label" title={t("todos.urgency")}>🚦</span>
        <div className="todo-urgency-switch" role="group" aria-label={t("todos.urgency")}>
          {TODO_URGENCIES.map((level) => (
            <button
              key={level}
              type="button"
              className={`todo-urgency-opt is-u${level}${task.urgency === level ? " on" : ""}`}
              title={level === 0 ? t("todos.urgencyNormal") : level === 1 ? t("todos.urgencyUrgent") : t("todos.urgencyVeryUrgent")}
              onClick={() => task.urgency !== level && onPatch({ urgency: level })}
            >
              {level === 0 ? "·" : URGENCY_ICON[level]}
            </button>
          ))}
        </div>
        <span className="todo-meta-label" title={t("todos.dueDate")}>📅</span>
        <div className={`todo-meta-field${overdue ? " is-overdue" : ""}`}>
          <input
            type="date"
            value={task.dueDate ?? ""}
            onChange={(event) => onPatch({ dueDate: event.target.value || null })}
          />
          {task.dueDate && <span className="todo-due-hint">{fmtDue(task.dueDate, t)}</span>}
        </div>
      </div>
      <div className="todo-attachments">
        <div className="todo-attachments-head">
          <span className="todo-meta-label">📎 {t("todos.attachments")}{task.attachments.length > 0 ? ` · ${task.attachments.length}` : ""}</span>
          <button
            type="button"
            className="todo-tool-btn"
            disabled={uploading}
            onClick={() => attachInputRef.current?.click()}
          >
            ＋ {uploading ? t("todos.uploading") : t("todos.addAttachment")}
          </button>
        </div>
        {uploadError && <div className="todo-attach-error" role="alert">{uploadError}</div>}
        {task.attachments.length > 0 && (
          <ul className="todo-attach-list">
            {task.attachments.map((attachment) => (
              <li key={attachment.id} className="todo-attach-item">
                <a
                  className="todo-attach-name"
                  href={`/api/todos/attachments/${attachment.id}?download=1`}
                  title={`${attachment.name} · ${formatBytes(attachment.size)}`}
                >
                  {attachment.name}
                </a>
                <span className="todo-attach-size">{formatBytes(attachment.size)}</span>
                <button
                  type="button"
                  className="todo-attach-remove"
                  aria-label={t("todos.removeAttachment")}
                  title={t("todos.removeAttachment")}
                  onClick={() => onRemoveAttachment(attachment)}
                >
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><line x1="2" y1="2" x2="8" y2="8" /><line x1="8" y1="2" x2="2" y2="8" /></svg>
                </button>
              </li>
            ))}
          </ul>
        )}
        <input
          ref={attachInputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            void uploadFiles(event.target.files);
            event.target.value = "";
          }}
        />
      </div>
      <div className="todo-detail-body">
        <div className="todo-detail-body-head">
          <span>{t("todos.notes")}</span>
          <span className="todo-save-state" role="status">{saved ? t("todos.saved") : ""}</span>
        </div>
        <div className="todo-rte"
          onPaste={(event) => { if (handleImageFiles(event.clipboardData?.files)) event.preventDefault(); }}
          onDrop={(event) => { if (handleImageFiles(event.dataTransfer?.files)) event.preventDefault(); }}
        >
          <EditorToolbar editor={editor} imageInputRef={imageInputRef} />
          <EditorContent editor={editor} className="todo-rte-body" />
        </div>
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(event) => {
            if (handleImageFiles(event.target.files)) void reload();
            event.target.value = "";
          }}
        />
      </div>
    </div>
  );
}

const TaskRow = memo(function TaskRow({ task, expanded, today, keywordHit, dragging, onCycle, onToggle, onPatch, onDelete, onRemoveAttachment, onSetStatus, reload, onDragStart, onDragEnd, onDropBefore }: {
  task: TodoTask;
  expanded: boolean;
  today: string;
  /** The row matches the search, so it shows highlighted even outside the title. */
  keywordHit: boolean;
  dragging: boolean;
  onCycle: () => void;
  onToggle: () => void;
  onPatch: (patch: Partial<Pick<TodoTask, "title" | "detail" | "dueDate" | "urgency">>) => void;
  onDelete: () => void;
  onRemoveAttachment: (attachment: TodoAttachment) => void;
  /** The detail card's status switch sets an exact status. */
  onSetStatus: (status: TodoStatus) => void;
  reload: () => Promise<void>;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDropBefore: () => void;
}) {
  const { t } = useI18n();
  const [dropBefore, setDropBefore] = useState(false);
  const overdue = isOverdue(task, today);
  return (
    <div
      className={`todo-row is-${task.status}${expanded ? " is-expanded" : ""}${overdue ? " is-overdue" : ""}${keywordHit ? " is-hit" : ""}${dragging ? " is-dragging" : ""}${dropBefore ? " is-drop-before" : ""}`}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", task.id);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("text/plain")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const rect = event.currentTarget.getBoundingClientRect();
          setDropBefore(event.clientY < rect.top + rect.height / 2);
        }
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDropBefore(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setDropBefore(false);
        onDropBefore();
      }}
    >
      <div className="todo-line">
        <StatusDot status={task.status} onCycle={onCycle} />
        <button type="button" className="todo-title" onClick={onToggle} title={task.title}>
          {task.title}
        </button>
        {task.urgency > 0 && task.status !== "done" && (
          <span className={`todo-urgency-mark u${task.urgency}`} title={task.urgency === 1 ? t("todos.urgencyUrgent") : t("todos.urgencyVeryUrgent")}>
            {URGENCY_ICON[task.urgency]}
          </span>
        )}
        {task.dueDate && (
          <span className={`todo-due${overdue ? " is-overdue" : ""}`}>📌 {fmtDue(task.dueDate, t)}</span>
        )}
        <button type="button" className="todo-remove" aria-label={t("todos.delete")} title={t("todos.delete")} onClick={onDelete}>
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
        </button>
      </div>
      {expanded && (
        <TodoDetail
          task={task}
          onPatch={onPatch}
          onDelete={onDelete}
          onRemoveAttachment={onRemoveAttachment}
          onCycleStatus={onSetStatus}
          reload={reload}
        />
      )}
    </div>
  );
});

/** The left group rail: every visible group with its counts, a progress bar
 *  and (on hover) rename / bind / delete. Bind opens a project picker: a
 *  group binds to a project by the project's stable id, and the picker lists
 *  every project the app knows. A drop here moves the dragged task to the
 *  group's end, as Indicatorlight's group sidebar takes a dropped row. */
function GroupRail({ groups, activeGroupId, showBinding, projects, keyword, dragTaskId, onSelect, onCreate, onRename, onBind, onDelete, onDropTask }: {
  groups: TodoGroup[];
  activeGroupId: string | null;
  /** The global view labels bound groups with their project and offers binding. */
  showBinding: boolean;
  /** Every project the app knows, as binding choices (by stable id). */
  projects: Array<{ key: string; name: string; root: string | null }>;
  keyword: string;
  dragTaskId: string | null;
  onSelect: (id: string) => void;
  onCreate: (name: string) => void;
  onRename: (group: TodoGroup) => void;
  onBind: (group: TodoGroup, project: { key: string; root: string | null } | null) => void;
  onDelete: (group: TodoGroup) => void;
  onDropTask: (groupId: string) => void;
}) {
  const { t } = useI18n();
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState("");
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  /** The group whose project picker is open; null = closed. */
  const [bindingFor, setBindingFor] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const railRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (creating) inputRef.current?.focus();
  }, [creating]);

  // The picker closes on any click outside it (and outside its own group row,
  // whose buttons manage it themselves).
  useEffect(() => {
    if (!bindingFor) return;
    const close = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (railRef.current?.contains(target) && target instanceof Element) {
        if (target.closest(`[data-group-id="${bindingFor}"]`)) return;
      }
      setBindingFor(null);
    };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [bindingFor]);

  const submit = () => {
    const name = draft.trim();
    if (!name) return;
    onCreate(name);
    setDraft("");
    setCreating(false);
  };

  return (
    <aside className="todo-groups" ref={railRef}>
      <div className="todo-groups-label">{t("todos.groups")}</div>
      <div className="todo-groups-list">
        {groups.map((group) => {
          const todo = group.tasks.filter((task) => task.status === "todo").length;
          const prog = group.tasks.filter((task) => task.status === "in_progress").length;
          const done = group.tasks.filter((task) => task.status === "done").length;
          const total = group.tasks.length;
          const projectLabel = showBinding ? projectLabelOf(group) : null;
          return (
            <div
              key={group.id}
              data-group-id={group.id}
              className={`todo-group-item${group.id === activeGroupId ? " is-active" : ""}${dropTargetId === group.id ? " is-drop" : ""}${keyword && group.tasks.some((task) => task.title.toLowerCase().includes(keyword) || task.detail.toLowerCase().includes(keyword)) ? " is-hit" : ""}`}
              onClick={() => onSelect(group.id)}
              onDragOver={(event) => {
                if (dragTaskId == null) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setDropTargetId(group.id);
              }}
              onDragLeave={(event) => {
                if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                setDropTargetId((current) => (current === group.id ? null : current));
              }}
              onDrop={(event) => {
                event.preventDefault();
                setDropTargetId(null);
                onDropTask(group.id);
              }}
              title={total ? `${t("todos.statusTodo")} ${todo} · ${t("todos.statusInProgress")} ${prog} · ${t("todos.statusDone")} ${done}` : t("todos.groupEmpty")}
            >
              <div className="todo-group-line">
                <span className="todo-group-name" title={group.name}>{group.name}</span>
                {total > 0 && <span className="todo-group-count">{todo}/{prog}/{done}</span>}
                <span className="todo-group-tools">
                  <button
                    type="button"
                    className="todo-group-tool"
                    title={t("todos.renameGroup")}
                    aria-label={t("todos.renameGroup")}
                    onClick={(event) => {
                      event.stopPropagation();
                      onRename(group);
                    }}
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /></svg>
                  </button>
                  {showBinding && projects.length > 0 && (
                    <button
                      type="button"
                      className={`todo-group-tool${group.projectKey ? " is-bound" : ""}${bindingFor === group.id ? " is-open" : ""}`}
                      title={t("todos.chooseProject")}
                      aria-label={t("todos.chooseProject")}
                      aria-expanded={bindingFor === group.id}
                      onClick={(event) => {
                        event.stopPropagation();
                        setBindingFor((current) => (current === group.id ? null : group.id));
                      }}
                    >
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></svg>
                    </button>
                  )}
                  <button
                    type="button"
                    className="todo-group-tool is-danger"
                    title={t("todos.deleteGroup")}
                    aria-label={t("todos.deleteGroup")}
                    onClick={(event) => {
                      event.stopPropagation();
                      onDelete(group);
                    }}
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
                  </button>
                </span>
              </div>
              {total > 0 && (
                <span className="todo-group-bar" aria-hidden="true">
                  {done > 0 && <span className="todo-seg is-done" style={{ width: `${(done / total) * 100}%` }} />}
                  {prog > 0 && <span className="todo-seg is-prog" style={{ width: `${(prog / total) * 100}%` }} />}
                  {todo > 0 && <span className="todo-seg is-todo" style={{ width: `${(todo / total) * 100}%` }} />}
                </span>
              )}
              {projectLabel && (
                <button
                  type="button"
                  className={`todo-group-project${bindingFor === group.id ? " is-open" : ""}`}
                  title={group.projectRoot ?? group.projectKey ?? ""}
                  onClick={(event) => {
                    event.stopPropagation();
                    setBindingFor((current) => (current === group.id ? null : group.id));
                  }}
                >
                  {projectLabel}
                </button>
              )}
              {bindingFor === group.id && (
                <div className="todo-bind-menu" role="menu" onClick={(event) => event.stopPropagation()}>
                  {group.projectKey && (
                    <button
                      type="button"
                      className="todo-bind-item"
                      role="menuitem"
                      onClick={() => {
                        onBind(group, null);
                        setBindingFor(null);
                      }}
                    >
                      {t("todos.unbind")}
                    </button>
                  )}
                  {projects.map((project) => (
                    <button
                      key={project.key}
                      type="button"
                      className={`todo-bind-item${group.projectKey === project.key ? " is-current" : ""}`}
                      role="menuitem"
                      title={project.root ?? ""}
                      onClick={() => {
                        onBind(group, project);
                        setBindingFor(null);
                      }}
                    >
                      <span className="todo-bind-name">{project.name}</span>
                      {group.projectKey === project.key && (
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {creating ? (
        <div className="todo-new-group">
          <input
            ref={inputRef}
            value={draft}
            placeholder={t("todos.groupNamePlaceholder")}
            maxLength={80}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => {
              if (draft.trim()) submit();
              else setCreating(false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
              if (event.key === "Escape") {
                setDraft("");
                setCreating(false);
              }
            }}
          />
        </div>
      ) : (
        <button type="button" className="todo-new-group-btn" onClick={() => setCreating(true)}>
          ＋ {t("todos.newGroup")}
        </button>
      )}
    </aside>
  );
}

export function TodoPanel({ projectKey, projectName, projectRoot, allProjects, projects, onClose }: {
  /** The project's workspace key; null only beside allProjects. */
  projectKey: string | null;
  /** The project's display name, for the heading. */
  projectName: string | null;
  /** The project's root path, stored on its groups so the label survives the project leaving the list. */
  projectRoot: string | null;
  /** True for the global tab: every group, bound ones labelled with their project. */
  allProjects: boolean;
  /** Every project the app knows, as binding choices in the global view. */
  projects?: Array<{ key: string; name: string; root: string | null }>;
  onClose?: () => void;
}) {
  const { t } = useI18n();
  const { groups, error, busy, mutate, reload } = useTodos();
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [keyword, setKeyword] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [dragTaskId, setDragTaskId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<GroupDialog>(null);
  const [taskDialog, setTaskDialog] = useState<TaskDialog>(null);
  const [deleteMode, setDeleteMode] = useState<"delete" | "move">("delete");
  const [renameDraft, setRenameDraft] = useState("");
  const today = useMemo(() => localToday(), []);
  // The quick-add draft lives in state and a ref: Enter during `busy` still
  // sees the latest text without the input's keystrokes re-rendering the panel.
  const [quickDraft, setQuickDraft] = useState("");
  const draftRef = useRef("");
  const draftInputRef = useRef<HTMLInputElement>(null);

  const visibleGroups = useMemo(() => {
    if (!groups) return [];
    const list = allProjects ? groups : groups.filter((group) => group.projectKey === projectKey);
    return [...list].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
  }, [groups, allProjects, projectKey]);

  // The active group falls back to the first visible one (a deleted group, a
  // view whose group list is empty): one rule, no sync effect needed.
  const activeGroup = visibleGroups.find((group) => group.id === activeGroupId) ?? visibleGroups[0] ?? null;

  const keywordTrimmed = keyword.trim().toLowerCase();
  const keywordHitIds = useMemo(() => {
    const ids = new Set<string>();
    if (!keywordTrimmed) return ids;
    for (const group of visibleGroups) {
      for (const task of group.tasks) {
        if (task.title.toLowerCase().includes(keywordTrimmed) || task.detail.toLowerCase().includes(keywordTrimmed)) {
          ids.add(task.id);
        }
      }
    }
    return ids;
  }, [visibleGroups, keywordTrimmed]);

  const activeTasks = useMemo(() => {
    if (!activeGroup) return [];
    const list = keywordTrimmed
      ? activeGroup.tasks.filter((task) => keywordHitIds.has(task.id))
      : activeGroup.tasks;
    return [...list].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
  }, [activeGroup, keywordTrimmed, keywordHitIds]);

  const doneCount = activeGroup?.tasks.filter((task) => task.status === "done").length ?? 0;
  const otherVisibleGroups = activeGroup ? visibleGroups.filter((group) => group.id !== activeGroup.id) : [];

  const createGroup = (name: string) => {
    void mutate(allProjects
      ? { action: "create-group", name }
      : { action: "create-group", name, projectKey: projectKey ?? null, projectRoot: projectRoot ?? null });
  };

  const createTask = () => {
    const title = draftRef.current.trim();
    if (!title || !activeGroup || busy) return;
    void mutate({ action: "create-task", groupId: activeGroup.id, title }).then((ok) => {
      if (ok) {
        setQuickDraft("");
        draftRef.current = "";
      }
    });
  };

  const cycleStatus = (task: TodoTask) => {
    const next: TodoStatus = task.status === "todo" ? "in_progress" : task.status === "in_progress" ? "done" : "todo";
    void mutate({ action: "update-task", id: task.id, patch: { status: next } });
  };

  const moveTask = (taskId: string, groupId: string, beforeTaskId?: string) => {
    void mutate(beforeTaskId
      ? { action: "move-task", id: taskId, groupId, beforeTaskId }
      : { action: "move-task", id: taskId, groupId });
  };

  const bindGroup = (group: TodoGroup, project: { key: string; root: string | null } | null) => {
    void mutate(project
      ? { action: "bind-group", id: group.id, projectKey: project.key, projectRoot: project.root }
      : { action: "bind-group", id: group.id, projectKey: null, projectRoot: null });
  };

  const submitRename = () => {
    if (!dialog || dialog.kind !== "rename") return;
    const name = renameDraft.trim();
    if (name && name !== dialog.group.name) void mutate({ action: "rename-group", id: dialog.group.id, name });
    setDialog(null);
  };

  const submitDelete = () => {
    if (!dialog || dialog.kind !== "delete") return;
    void mutate({
      action: "delete-group",
      id: dialog.group.id,
      mode: deleteMode,
      ...(deleteMode === "move" && otherVisibleGroups[0] ? { targetGroupId: otherVisibleGroups[0].id } : {}),
    });
    setDialog(null);
  };

  // The one confirm for the destructive single-item actions.
  const submitTaskDialog = () => {
    if (!taskDialog) return;
    if (taskDialog.kind === "delete-task") {
      void mutate({ action: "delete-task", id: taskDialog.task.id });
    } else {
      void mutate({ action: "delete-attachment", taskId: taskDialog.task.id, attachmentId: taskDialog.attachment.id });
    }
    setTaskDialog(null);
  };

  return (
    <div className="todo-panel">
      <GroupRail
        groups={visibleGroups}
        activeGroupId={activeGroup?.id ?? null}
        showBinding={allProjects}
        projects={projects ?? []}
        keyword={keywordTrimmed}
        dragTaskId={dragTaskId}
        onSelect={(id) => {
          setActiveGroupId(id);
          setExpandedId(null);
        }}
        onCreate={createGroup}
        onRename={(group) => {
          setRenameDraft(group.name);
          setDeleteMode("delete");
          setDialog({ kind: "rename", group });
        }}
        onBind={bindGroup}
        onDelete={(group) => {
          setDeleteMode("delete");
          setDialog({ kind: "delete", group });
        }}
        onDropTask={(groupId) => {
          if (dragTaskId) moveTask(dragTaskId, groupId);
          setDragTaskId(null);
        }}
      />

      <div className="todo-main">
        <div className="todo-head">
          <div className="todo-head-titles">
            <h2 className="todo-title-main" title={activeGroup?.name}>
              {activeGroup ? activeGroup.name : allProjects ? t("todos.title") : projectName ?? t("todos.title")}
            </h2>
            <span className="todo-head-sub">
              {allProjects ? (activeGroup?.projectKey ? projectLabelOf(activeGroup) : t("todos.allProjects")) : t("todos.title")}
            </span>
          </div>
          {activeGroup && doneCount > 0 && (
            <button
              type="button"
              className="todo-clear-done"
              disabled={busy}
              onClick={() => void mutate({ action: "clear-done", groupId: activeGroup.id })}
            >
              {t("todos.clearDone")}
            </button>
          )}
          {onClose && (
            <button type="button" className="todo-close" aria-label={t("i18n.close")} title={t("i18n.close")} onClick={onClose}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
            </button>
          )}
        </div>

        <div className="todo-new">
          <input
            ref={draftInputRef}
            className="todo-new-input"
            value={quickDraft}
            placeholder={activeGroup ? t("todos.newTaskPlaceholder") : t("todos.pickGroup")}
            maxLength={200}
            disabled={!activeGroup}
            onChange={(event) => {
              setQuickDraft(event.target.value);
              draftRef.current = event.target.value;
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                createTask();
              }
            }}
          />
          <button
            type="button"
            className="todo-new-add"
            disabled={!quickDraft.trim() || !activeGroup || busy}
            aria-label={t("todos.add")}
            title={t("todos.add")}
            onClick={createTask}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
          </button>
        </div>

        <div className="todo-search-row">
          <input
            className="todo-search"
            value={keyword}
            placeholder={t("todos.searchPlaceholder")}
            onChange={(event) => setKeyword(event.target.value)}
          />
        </div>

        {error && <div className="todo-error" role="alert">{error === "network" ? t("todos.loadFailed") : error}</div>}

        {groups === null ? (
          <div className="todo-empty">{t("sidebar.loading")}</div>
        ) : !activeGroup ? (
          <div className="todo-empty">{allProjects ? t("todos.empty") : t("todos.noGroupInProject")}</div>
        ) : activeTasks.length === 0 ? (
          <div className="todo-empty">{keywordTrimmed ? t("todos.noMatch", { keyword }) : t("todos.groupEmpty")}</div>
        ) : (
          <div className="todo-list">
            {SECTION_ORDER.map((status) => {
              const items = activeTasks.filter((task) => task.status === status);
              if (!items.length) return null;
              return (
                <section key={status} className={`todo-section is-${status}`}>
                  <h3 className="todo-section-head">
                    <span className="todo-section-label">{t(status === "todo" ? "todos.statusTodo" : status === "in_progress" ? "todos.statusInProgress" : "todos.statusDone")}</span>
                    <span className="todo-section-count">· {items.length}</span>
                  </h3>
                  {items.map((task) => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      expanded={expandedId === task.id}
                      today={today}
                      keywordHit={keywordHitIds.has(task.id)}
                      dragging={dragTaskId === task.id}
                      onCycle={() => cycleStatus(task)}
                      onToggle={() => setExpandedId((current) => (current === task.id ? null : task.id))}
                      onPatch={(patch) => void mutate({ action: "update-task", id: task.id, patch })}
                      onRemoveAttachment={(attachment) => setTaskDialog({ kind: "delete-attachment", task, attachment })}
                      onDelete={() => setTaskDialog({ kind: "delete-task", task })}
                      onSetStatus={(status) => void mutate({ action: "update-task", id: task.id, patch: { status } })}
                      reload={reload}
                      onDragStart={() => setDragTaskId(task.id)}
                      onDragEnd={() => setDragTaskId(null)}
                      onDropBefore={() => {
                        if (dragTaskId && dragTaskId !== task.id) moveTask(dragTaskId, activeGroup.id, task.id);
                        setDragTaskId(null);
                      }}
                    />
                  ))}
                  {status !== "done" && (
                    <div
                      className={`todo-drop-tail${dragTaskId ? " is-armed" : ""}`}
                      onDragOver={(event) => {
                        if (dragTaskId == null) return;
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "move";
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        if (dragTaskId) moveTask(dragTaskId, activeGroup.id);
                        setDragTaskId(null);
                      }}
                    />
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>

      {dialog?.kind === "rename" && (
        <div className="todo-mask" onClick={() => setDialog(null)}>
          <div className="todo-dialog" onClick={(event) => event.stopPropagation()}>
            <h4>{t("todos.renameGroup")}</h4>
            <input
              autoFocus
              value={renameDraft}
              maxLength={80}
              onChange={(event) => setRenameDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  submitRename();
                }
                if (event.key === "Escape") setDialog(null);
              }}
            />
            <div className="todo-dialog-actions">
              <button type="button" className="todo-dialog-btn" onClick={() => setDialog(null)}>{t("todos.cancel")}</button>
              <button type="button" className="todo-dialog-btn is-primary" onClick={submitRename}>{t("todos.save")}</button>
            </div>
          </div>
        </div>
      )}

      {dialog?.kind === "delete" && (
        <div className="todo-mask" onClick={() => setDialog(null)}>
          <div className="todo-dialog" onClick={(event) => event.stopPropagation()}>
            <h4>{t("todos.deleteGroupQuestion", { name: dialog.group.name })}</h4>
            <div className="todo-dialog-options">
              <label>
                <input type="radio" name="todo-delete-mode" checked={deleteMode === "delete"} onChange={() => setDeleteMode("delete")} />
                {t("todos.deleteGroupTasks", { count: dialog.group.tasks.length })}
              </label>
              <label className={otherVisibleGroups.length === 0 ? "is-disabled" : ""}>
                <input
                  type="radio"
                  name="todo-delete-mode"
                  checked={deleteMode === "move"}
                  disabled={otherVisibleGroups.length === 0}
                  onChange={() => setDeleteMode("move")}
                />
                {otherVisibleGroups.length === 0
                  ? t("todos.noOtherGroup")
                  : t("todos.moveGroupTasksTo", { name: otherVisibleGroups[0].name })}
              </label>
            </div>
            <div className="todo-dialog-actions">
              <button type="button" className="todo-dialog-btn" onClick={() => setDialog(null)}>{t("todos.cancel")}</button>
              <button type="button" className="todo-dialog-btn is-danger" onClick={submitDelete}>{t("todos.delete")}</button>
            </div>
          </div>
        </div>
      )}

      {taskDialog && (
        <div className="todo-mask" onClick={() => setTaskDialog(null)}
          onKeyDown={(event) => { if (event.key === "Escape") setTaskDialog(null); }}
        >
          <div className="todo-dialog" onClick={(event) => event.stopPropagation()}>
            <h4>
              {taskDialog.kind === "delete-task"
                ? t("todos.deleteTaskQuestion", { name: taskDialog.task.title })
                : t("todos.deleteAttachmentQuestion", { name: taskDialog.attachment.name })}
            </h4>
            {taskDialog.kind === "delete-task" && taskDialog.task.attachments.length > 0 && (
              <div className="todo-dialog-note">{t("todos.deleteTaskAttachmentsNote", { count: taskDialog.task.attachments.length })}</div>
            )}
            <div className="todo-dialog-actions">
              {/* Focus lands on Cancel, so Enter never deletes (the sidebar's
                  delete questions follow the same rule). */}
              <button type="button" className="todo-dialog-btn" autoFocus onClick={() => setTaskDialog(null)}>{t("todos.cancel")}</button>
              <button type="button" className="todo-dialog-btn is-danger" onClick={submitTaskDialog}>{t("todos.delete")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
