"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useTodos } from "@/hooks/useTodos";
import {
  TODO_URGENCIES,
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

/** One task's inline editor: title, notes, due date and urgency. Notes save
 *  debounced; everything else saves on commit. */
function TaskEditor({ task, onUpdate, onDelete }: {
  task: TodoTask;
  onUpdate: (patch: Partial<Pick<TodoTask, "title" | "detail" | "dueDate" | "urgency">>) => void;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const [titleDraft, setTitleDraft] = useState(task.title);
  const [detailDraft, setDetailDraft] = useState(task.detail);
  const [saved, setSaved] = useState(false);
  const detailTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The drafts follow a different task only when the panel re-uses this editor
  // for another row; the open one keeps its text while the user types.
  useEffect(() => {
    setTitleDraft(task.title);
    setDetailDraft(task.detail);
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
    if (trimmed && trimmed !== task.title) onUpdate({ title: trimmed });
    else setTitleDraft(task.title);
  };

  const saveDetail = (detail: string) => {
    if (detailTimer.current) clearTimeout(detailTimer.current);
    detailTimer.current = setTimeout(() => {
      if (detail !== task.detail) {
        onUpdate({ detail });
        flashSaved();
      }
    }, 500);
  };

  return (
    <div className="todo-editor">
      <input
        className="todo-editor-title"
        value={titleDraft}
        maxLength={200}
        onChange={(event) => setTitleDraft(event.target.value)}
        onBlur={commitTitle}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            (event.target as HTMLInputElement).blur();
          }
        }}
      />
      <textarea
        className="todo-editor-detail"
        value={detailDraft}
        placeholder={t("todos.detailPlaceholder")}
        rows={4}
        onChange={(event) => {
          setDetailDraft(event.target.value);
          saveDetail(event.target.value);
        }}
      />
      <div className="todo-editor-row">
        <label className="todo-editor-field">
          <span>{t("todos.dueDate")}</span>
          <input
            type="date"
            value={task.dueDate ?? ""}
            onChange={(event) => onUpdate({ dueDate: event.target.value || null })}
          />
        </label>
        <div className="todo-editor-field" role="group" aria-label={t("todos.urgency")}>
          {TODO_URGENCIES.map((level) => (
            <button
              key={level}
              type="button"
              className={`todo-urgency${task.urgency === level ? " is-active" : ""}${level === 0 && task.urgency !== 0 ? " is-quiet" : ""}`}
              title={level === 0 ? t("todos.urgencyNormal") : level === 1 ? t("todos.urgencyUrgent") : t("todos.urgencyVeryUrgent")}
              onClick={() => task.urgency !== level && onUpdate({ urgency: level })}
            >
              {level === 0 ? "·" : URGENCY_ICON[level]}
            </button>
          ))}
        </div>
        <span className="todo-editor-saved" role="status">{saved ? t("todos.saved") : ""}</span>
        <button type="button" className="todo-editor-delete" onClick={onDelete}>
          {t("todos.delete")}
        </button>
      </div>
    </div>
  );
}

const TaskRow = memo(function TaskRow({ task, expanded, today, keywordHit, dragging, onCycle, onToggle, onUpdate, onDelete, onDragStart, onDragEnd, onDropBefore }: {
  task: TodoTask;
  expanded: boolean;
  today: string;
  /** The row matches the search, so it shows highlighted even outside the title. */
  keywordHit: boolean;
  dragging: boolean;
  onCycle: () => void;
  onToggle: () => void;
  onUpdate: (patch: Partial<Pick<TodoTask, "title" | "detail" | "dueDate" | "urgency">>) => void;
  onDelete: () => void;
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
      {expanded && <TaskEditor task={task} onUpdate={onUpdate} onDelete={onDelete} />}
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
  const { groups, error, busy, mutate } = useTodos();
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [keyword, setKeyword] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [dragTaskId, setDragTaskId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<GroupDialog>(null);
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
                      onUpdate={(patch) => void mutate({ action: "update-task", id: task.id, patch })}
                      onDelete={() => void mutate({ action: "delete-task", id: task.id })}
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
              <button type="button" className="todo-dialog-btn is-primary" onClick={submitDelete}>{t("todos.delete")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
