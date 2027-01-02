"use client";

import { useEffect, useImperativeHandle, useLayoutEffect, useState, useCallback, useMemo, useRef, type CSSProperties, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { type SessionInfo } from "@/lib/types";
import { listSessionFamilies, groupFamiliesByDay, isHiddenRelation, type SessionDayGroup } from "@/lib/session-family";
import { loadExplorerOpen, saveExplorerOpen } from "@/lib/file-explorer-state";
import { clearDraft } from "@/lib/draft-store";
import { loadCollapsedDayGroups, saveCollapsedDayGroups, hasCollapseBeenSeeded, markCollapseSeeded } from "@/lib/session-day-collapse";
import { dispatchSessionRowContextMenu } from "@/lib/session-row-context-menu";
import { isPlainActivation, sessionDeepLink } from "@/lib/session-links";
import { SidebarToast, type SidebarToastAction, type SidebarToastData } from "./SidebarToast";
import { worktreeCreateFailure } from "@/lib/sidebar-actions";
import { shortenPath } from "@/lib/display-path";
import {
  newSessionContextKey,
  projectForCwd,
  type NewSessionContext,
  type NewSessionOptions,
  type NewSessionTarget,
  type ProjectChoice,
} from "@/lib/new-session-context";
import { skillExpansionToCommand } from "@/lib/slash-display";
import { getProjectActivity, getRecentProjects, mergeProjectLists, sessionsForProject, type ProjectSelection } from "@/lib/project-groups";
import { loadProjectAliases, projectDisplayName, projectFolderName, setProjectAlias, type ProjectAliasMap } from "@/lib/project-alias";
import { workspaceKeyOf } from "@/lib/workspace-memory";
import { collectDroppedFolders, isFileDrag, type DroppedFolderPaths } from "@/lib/dropped-folders";
import { displayCwd } from "@/lib/cwd-display";
import { openInFileBrowser } from "@/lib/file-browser";
import { copyText } from "@/lib/clipboard";
import type { WorktreeEntry, WorktreeState } from "@/lib/worktree-types";
import type { RunningRpcSessionDetail } from "@/lib/rpc-manager";
import { calendarDaysAgo, formatSessionTimestamp, formatDayLabel } from "@/lib/i18n/format";
import { countFaviconUnread, syncFaviconBadge } from "@/lib/favicon-badge";
import { noteRunningPoll } from "@/lib/page-debug";
import { useI18n } from "@/hooks/useI18n";
import type { Translate } from "@/lib/i18n/types";
import { useResizablePanel } from "@/hooks/useResizablePanel";
import { useScrollbarVisibility } from "@/hooks/useScrollbarVisibility";
import { DirectoryPicker } from "./DirectoryPicker";
import { DismissButton } from "./DismissButton";
import { FileExplorer, type FileExplorerHandle } from "./FileExplorer";
import type { FileTabMutation } from "./file-tab-state";
import { WorktreeSwitcher } from "./WorktreeSwitcher";
import { SessionSearch } from "./SessionSearch";

// Fixed row height for the session list. SessionItem renders at exactly this
// height, so the list can be windowed (only the visible slice is mounted).
const SESSION_LIST_ITEM_HEIGHT = 54;

interface FileManagerAvailability {
  supported: boolean;
  reason: string | null;
  platform: string;
}

// Server error codes with a translation; any other code is shown verbatim.
const FILE_MANAGER_ERROR_KEYS = {
  remote: "sidebar.openInExplorerRemoteOnly",
  "unsupported-platform": "sidebar.openInExplorerUnsupported",
} as const;

export function getSessionListIndices(count: number, scrollTop: number, viewportHeight: number, focusedIndex = -1): number[] {
  const overscan = 8;
  const visibleCount = Math.ceil((viewportHeight || 600) / SESSION_LIST_ITEM_HEIGHT) + overscan * 2;
  const start = Math.max(0, Math.min(Math.floor(scrollTop / SESSION_LIST_ITEM_HEIGHT) - overscan, count - visibleCount));
  const end = Math.min(count, start + visibleCount);
  const indices = Array.from({ length: end - start }, (_, offset) => start + offset);
  // Keep a focused row mounted so scrolling cannot discard an inline rename.
  if (focusedIndex >= 0 && focusedIndex < start) indices.unshift(focusedIndex);
  if (focusedIndex >= end && focusedIndex < count) indices.push(focusedIndex);
  return indices;
}

/** Shared display title for a session: stored name, else the first message
 *  (SDK-expanded skill blocks collapsed back to /skill commands), else a
 *  short id fallback. Used by the session row and the project-rail tooltip
 *  so both surfaces label a session the same way. */
function sessionDisplayName(session: SessionInfo): string {
  const displayFirstMessage = skillExpansionToCommand(session.firstMessage) ?? session.firstMessage;
  return session.name || displayFirstMessage.slice(0, 50) || session.id.slice(0, 12);
}

function ToolbarIconButton({
  onClick,
  title,
  disabled,
  skipHover,
  color,
  background = "none",
  marginRight,
  ariaPressed,
  children,
}: {
  onClick: () => void;
  title: string;
  disabled?: boolean;
  skipHover?: boolean;
  color: string;
  background?: string;
  marginRight?: number;
  ariaPressed?: boolean;
  children: ReactNode;
}) {
  const enter = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (disabled || skipHover) return;
    e.currentTarget.style.color = "var(--text-muted)";
    e.currentTarget.style.background = "var(--bg-hover)";
  };
  const leave = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (disabled || skipHover) return;
    e.currentTarget.style.color = color;
    e.currentTarget.style.background = background;
  };
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={ariaPressed}
      style={{
        position: "relative",
        display: "flex", alignItems: "center", justifyContent: "center",
        width: 26, height: 26, padding: 0, marginRight,
        background,
        border: "none",
        color,
        cursor: disabled ? "default" : "pointer",
        borderRadius: 5,
        flexShrink: 0,
        opacity: disabled ? 0.6 : 1,
        transition: "color 0.3s, background 0.3s",
      }}
      onMouseEnter={enter}
      onMouseLeave={leave}
    >
      {children}
    </button>
  );
}

function sessionListUrl(summary: boolean, force: boolean): string {
  if (summary) return "/api/sessions?summary=1";
  if (force) return "/api/sessions?force=1";
  return "/api/sessions";
}

/** A temporary session id generated client-side; Pi spawns lazily on the
 *  first message, so no backend call is needed. */
function makeTempSessionId(): string {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

/** Options a session pick may carry back to the shell. */
export interface SelectSessionOptions {
  /** Leave a phone's drawer open: the sidebar has more to show (a fork's revealed row and its toast). */
  keepSidebarOpen?: boolean;
  /** Land on this exact session: a search hit's parent or a notification's target, never the family's remembered member. */
  exact?: boolean;
}

interface Props {
  selectedSessionId: string | null;
  onSelectSession: (session: SessionInfo, isRestore?: boolean, entryId?: string, blockIndex?: number, options?: SelectSessionOptions) => void;
  /** A side chat's search hit: its parent opens, then the side chat's tab. The fork's rail
   *  handles side chats in its own row UI; accepted for shell compatibility. */
  onSelectSideChat?: (session: SessionInfo) => void;
  onNewSession?: (sessionId: string, cwd: string, projectKey?: string | null, options?: NewSessionOptions) => void;
  /** Imperative control for the shell (the bar above a fresh composer).
   *  The fork sidebar keeps its rail/day-group UI but exposes the same
   *  control surface the upstream sidebar reports (`SessionSidebarControl`). */
  controlRef?: Ref<SessionSidebarControl | null>;
  /** What the sidebar shows for its cwd, for the bar above a fresh composer. */
  onNewSessionContextChange?: (context: NewSessionContext | null) => void;
  initialSessionId?: string | null;
  /** `initialSessionId` is the URL's `?session=`: a toast says so when it is gone. */
  initialSessionLinked?: boolean;
  skipInitialProjectSelection?: boolean;
  onInitialRestoreDone?: () => void;
  refreshKey?: number;
  onSessionDeleted?: (sessionId: string) => void;
  /** After a project's sessions are deleted when that project is the active
   *  one, relocate the open composer to the given next project root (null to
   *  start empty). Lets the shell remount so the deleted rail tile disappears. */
  onProjectDeleted?: (nextRoot: string | null) => void;
  selectedCwd?: string | null;
  onCwdChange?: (
    cwd: string | null,
    projectRoot?: string | null,
    projectKey?: string | null,
  ) => void;
  onOpenFile?: (filePath: string, fileName: string, options?: { sourceSessionId?: string | null; modeHint?: "diff" }) => void;
  onFileMutation?: (mutation: FileTabMutation) => void;
  onFileEntryMoved?: (from: string, to: string) => void;
  onFileEntryDeleted?: (path: string) => void;
  onOpenTerminal?: (cwd: string) => void;
  explorerRefreshKey?: number;
  onExplorerRefresh?: () => void;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onAtMentions?: (entries: Array<{ path: string; isDir: boolean }>) => void;
  /** Row menu's "Insert into chat": the session becomes a chip in the open
   *  composer and its token is written when that message is sent (#1716).
   *  Accepted for shell compatibility; the fork's row menu wires it later. */
  onInsertSessionReference?: (session: SessionInfo) => void;
  /** Fired when a session that is not currently selected finishes running.
   *  Lets the app play a cross-workspace completion tone. */
  onBackgroundTaskDone?: (sessionIds: string[], since: number) => void;
  /**
   * Sessions that finished while the tab was hidden (#1484): usually the
   * selected one, which `unreadSessionIds` excludes. Counted by the favicon
   * until the tab is opened again; never persisted, never dotted.
   */
  hiddenFinishedSessionIds?: Set<string>;
  onRunningSessionIdsChange?: (ids: Set<string>) => void;
  onSessionsChange?: (sessions: SessionInfo[]) => void;
  /** The sidebar's todo entries: null = the global view, a project = its own
   *  todos. The rail's global button, each tooltip's button and the
   *  conversations bar's button all land here. */
  onOpenTodos?: (project: { key: string; name: string; root: string | null } | null) => void;
  /** The project-rail column grew/shrank; the shell widens the sidebar to
   *  match so the rail never squeezes the conversations area. */
  onRailWidthChange?: (width: number, previousWidth: number) => void;
  /** Whether the sidebar is on screen (`sidebarOpen` in AppShell). While it is
   *  hidden the running-sessions poll pauses; the row state itself is kept. */
  visible?: boolean;
}


/** Imperative control surface the shell holds via `controlRef`.
 *  Mirrors the upstream sidebar contract so AppShell needs no fork branch. */
export interface SessionSidebarControl {
  /** Start a fresh session in the target cwd, adopting its project identity. */
  startNewSessionIn(target: NewSessionTarget): void;
  /** The header "+" (Ctrl+Alt+N too): false when the sidebar has no folder to start in. */
  startNewSession(): boolean;
  /** Open the directory picker on behalf of the shell; the pick goes to the callback. */
  openFolderForNewSession(onPicked: (target: NewSessionTarget) => void, returnFocusTo: HTMLElement | null): void;
  /** Pick the default working directory on behalf of the shell. */
  openDefaultDirectoryForNewSession(onPicked: (target: NewSessionTarget) => void): void;
  /** The no-project page's "Starter project": ~/pi-cwd/starter, created if missing, validated like a pick. */
  openStarterProjectForNewSession(onPicked: (target: NewSessionTarget) => void): void;
  refreshWorktrees(): void;
  /** Open a session by id (a quoted session's title in the transcript); false when unknown. */
  openSession(sessionId: string): boolean;
  /** Upstream's tab switch (the phone swipe's "open Sessions"); see the
   *  handle below for why this fork's sidebar only takes the drawer opening. */
  showSessions(): void;
  createWorktree(project: ProjectChoice, branch: string): Promise<{ path: string } | { error: string }>;
}

interface ValidatedProject {
  cwd: string;
  root: string;
  key: string;
}

const UNREAD_SESSIONS_STORAGE_KEY = "pi-web:unread-session-ids";
const PROJECT_RAIL_STORAGE_KEY = "pi-web:project-rail-history";
/** How long the browser-cannot-resolve-paths notice stays after a folder drop. */
const FOLDER_DROP_NOTICE_MS = 8000;
const LAST_CUSTOM_CWD_STORAGE_KEY = "pi-web:last-custom-cwd";
const RUNNING_SESSIONS_POLL_MS = 2500;
// Grace period before the rail tooltip closes after the pointer leaves the
// tile/card, so crossing the gap between them never blinks the card.
const PROJECT_RAIL_TOOLTIP_HIDE_DELAY_MS = 160;
const SESSION_DETAILS_HYDRATION_DELAY_MS = 750;
// How long the running poll leaves an unknown list version to the first summary (a cold disk).
const INITIAL_SUMMARY_WAIT_MS = 15_000;
const SESSION_PANE_MIN_HEIGHT = 80;
const EXPLORER_PANE_MIN_HEIGHT = 120;
const EXPLORER_PANE_DEFAULT_HEIGHT = 320;
const EXPLORER_PANE_MAX_HEIGHT = 2000;
/** Project rail (signal-light column) width limits for drag resizing. */
const PROJECT_RAIL_DEFAULT_WIDTH = 52;
const PROJECT_RAIL_MIN_WIDTH = 52;
const PROJECT_RAIL_MAX_WIDTH = 160;

function loadLastCustomCwd(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(LAST_CUSTOM_CWD_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveLastCustomCwd(cwd: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LAST_CUSTOM_CWD_STORAGE_KEY, cwd);
  } catch {
    // Persistence is best-effort.
  }
}

function parseUnreadSessionIds(raw: string | null): Set<string> {
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return new Set(parsed.filter((id): id is string => typeof id === "string"));
  } catch {
    // A malformed value (an interrupted write, another client) means no markers.
  }
  return new Set();
}

function loadUnreadSessionIds(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    return parseUnreadSessionIds(window.localStorage.getItem(UNREAD_SESSIONS_STORAGE_KEY));
  } catch {
    return new Set();
  }
}

function saveUnreadSessionIds(ids: Set<string>): void {
  if (typeof window === "undefined") return;
  try {
    if (ids.size === 0) window.localStorage.removeItem(UNREAD_SESSIONS_STORAGE_KEY);
    else window.localStorage.setItem(UNREAD_SESSIONS_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // ignore storage quota / privacy-mode errors
  }
}

/** Unlike session-backed projects, an opened empty directory has no JSONL file
 * to rediscover on the next selection. Keep a small local history so it stays
 * a first-class project in the rail. */
function loadProjectRailHistory(): ProjectSelection[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(PROJECT_RAIL_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is ProjectSelection => (
        typeof item === "object" && item !== null
        && typeof (item as ProjectSelection).root === "string"
        && typeof (item as ProjectSelection).key === "string"
      ))
      .slice(0, 30);
  } catch {
    return [];
  }
}


/**
 * Path label that ellipsizes on the LEFT, keeping the (most relevant) trailing
 * segments visible: "…orkspace/pi-web". Shows as much of the path as fits
 * instead of a fixed number of segments. The rtl container moves the ellipsis
 * to the left edge; the inner plaintext bidi isolation keeps the path itself
 * rendered strictly left-to-right (no punctuation reordering).
 */
function PathLabel({ text, style }: { text: string; style?: CSSProperties }) {
  return (
    <span
      style={{
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        display: "block",
        minWidth: 0,
        lineHeight: 1.35,
        direction: "rtl",
        textAlign: "left",
        ...style,
      }}
    >
      <span style={{ unicodeBidi: "plaintext" }}>{text}</span>
    </span>
  );
}

const DROPDOWN_ANIMATION_MS = 140;

function AnimatedDropdown({ open, children, style }: { open: boolean; children: ReactNode; style: CSSProperties }) {
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(open);

  useEffect(() => {
    let frame: number | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;

    if (open) {
      setMounted(true);
      setVisible(false);
      frame = window.requestAnimationFrame(() => {
        frame = window.requestAnimationFrame(() => setVisible(true));
      });
    } else {
      setVisible(false);
      timeout = setTimeout(() => setMounted(false), DROPDOWN_ANIMATION_MS);
    }

    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      if (timeout) clearTimeout(timeout);
    };
  }, [open]);

  if (!mounted) return null;

  return (
    <div
      style={{
        ...style,
        opacity: visible ? 1 : 0,
        transform: visible ? "translateY(0) scale(1)" : "translateY(-8px) scale(0.96)",
        transformOrigin: "top center",
        transition: `opacity ${DROPDOWN_ANIMATION_MS}ms ease, transform ${DROPDOWN_ANIMATION_MS}ms ease`,
        pointerEvents: open ? "auto" : "none",
      }}
    >
      {children}
    </div>
  );
}

/**
 * Hover tooltip for a session row that shows the full (untruncated) title.
 * Unlike the native `title` attribute, this supports wrapping and a vertical
 * scrollbar when the title is very long, so the user can read the whole
 * thing. Anchored above the row (or below if there isn't room), clamped to
 * the viewport, and shown after a short hover delay so quick mouse passes
 * don't flicker it on.
 */
const SESSION_TITLE_TOOLTIP_DELAY_MS = 450;
const SESSION_TITLE_TOOLTIP_MAX_WIDTH = 360;
const SESSION_TITLE_TOOLTIP_MAX_HEIGHT = 220;

function SessionTitleTooltip({
  anchorEl,
  open,
  title,
  messageCount,
  timestamp,
  t,
}: {
  anchorEl: HTMLElement | null;
  open: boolean;
  title: string;
  messageCount: number;
  timestamp: string;
  t: Translate;
}) {
  // `open` is true while the row is hovered; we add a short delay before the
  // card actually appears so a quick mouse pass doesn't flicker it on, and
  // hide immediately on leave.
  const [visible, setVisible] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      setVisible(false);
      return;
    }
    const showTimer = setTimeout(() => setVisible(true), SESSION_TITLE_TOOLTIP_DELAY_MS);
    return () => { if (showTimer) clearTimeout(showTimer); };
  }, [open]);

  // Measure + position the card. Runs whenever it becomes visible, when the
  // anchor changes, when the title changes (height can change), and on scroll/
  // resize so the card stays pinned to the row while the user reads it.
  const measure = useCallback(() => {
    if (!anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const card = cardRef.current;
    const cardW = card?.offsetWidth ?? SESSION_TITLE_TOOLTIP_MAX_WIDTH;
    const cardH = card?.offsetHeight ?? 0;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // Center horizontally on the row, clamped to the viewport.
    let left = rect.left + rect.width / 2 - cardW / 2;
    left = Math.max(8, Math.min(left, vw - cardW - 8));
    // Prefer above the row; fall back to below when there isn't room.
    const gap = 8;
    let top: number;
    if (rect.top - gap - cardH >= 8) {
      top = rect.top - gap - cardH;
    } else {
      top = rect.bottom + gap;
      if (top + cardH > vh - 8) top = Math.max(8, vh - cardH - 8);
    }
    setPos({ left, top });
  }, [anchorEl]);

  useLayoutEffect(() => {
    if (!visible) return;
    measure();
  }, [visible, measure, title]);

  useEffect(() => {
    if (!visible) return;
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [visible, measure]);

  if (!visible) return null;

  return createPortal(
    <div
      ref={cardRef}
      role="tooltip"
      className="session-title-tooltip"
      style={{
        position: "fixed",
        left: pos.left,
        top: pos.top,
        zIndex: 9999,
        maxWidth: SESSION_TITLE_TOOLTIP_MAX_WIDTH,
        maxHeight: SESSION_TITLE_TOOLTIP_MAX_HEIGHT,
      }}
    >
      <div className="session-title-tooltip-body">{title}</div>
      <div className="session-title-tooltip-meta">
        <span>{timestamp}</span>
        <span aria-hidden="true">·</span>
        <span>{t("sidebar.messagesCount", { count: messageCount })}</span>
      </div>
    </div>,
    document.body,
  );
}


const SCRAMBLE_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*";

function useScramble(target: string, running: boolean): string {
  const [display, setDisplay] = useState(target);
  const frameRef = useRef<number | null>(null);
  const iterRef = useRef(0);

  useEffect(() => {
    if (!running) {
      setDisplay(target);
      return;
    }
    iterRef.current = 0;
    const totalFrames = target.length * 4;

    const step = () => {
      iterRef.current += 1;
      const progress = iterRef.current / totalFrames;
      const resolved = Math.floor(progress * target.length);

      setDisplay(
        target
          .split("")
          .map((char, i) => {
            if (char === " ") return " ";
            if (i < resolved) return char;
            return SCRAMBLE_CHARS[Math.floor(Math.random() * SCRAMBLE_CHARS.length)];
          })
          .join("")
      );

      if (iterRef.current < totalFrames) {
        frameRef.current = requestAnimationFrame(step);
      } else {
        setDisplay(target);
      }
    };

    frameRef.current = requestAnimationFrame(step);
    return () => { if (frameRef.current) cancelAnimationFrame(frameRef.current); };
  }, [target, running]);

  return display;
}

function PiWebTitle({ projectName }: { projectName: string | null }) {
  const [showVersion, setShowVersion] = useState(false);
  const [scrambling, setScrambling] = useState(false);
  const revertTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const brandName = projectName ?? "Pi Web";
  const target = showVersion ? `${process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0"}p${process.env.NEXT_PUBLIC_PI_VERSION ?? "0.0.0"}` : brandName;
  const display = useScramble(target, scrambling);

  const triggerScramble = useCallback((toVersion: boolean) => {
    setShowVersion(toVersion);
    setScrambling(true);
    setTimeout(() => setScrambling(false), (toVersion ? 6 : 8) * 4 * (1000 / 60) + 100);
  }, []);

  const handleClick = useCallback(() => {
    if (revertTimerRef.current) clearTimeout(revertTimerRef.current);

    const next = !showVersion;
    triggerScramble(next);

    if (next) {
      revertTimerRef.current = setTimeout(() => triggerScramble(false), 3000);
    }
  }, [showVersion, triggerScramble]);

  useEffect(() => () => { if (revertTimerRef.current) clearTimeout(revertTimerRef.current); }, []);

  return (
    <button
      onClick={handleClick}
      style={{
        background: "none", border: "none", padding: 0, cursor: "default",
        fontWeight: 700, fontSize: 15, letterSpacing: "-0.01em",
        color: showVersion ? "var(--accent)" : "var(--text)",
        fontFamily: "var(--font-mono)",
        minWidth: "6ch",
        maxWidth: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      }}
    >
      {display}
    </button>
  );
}

/**
 * The same set as `ids`, keeping `previous` when it holds exactly those: the
 * running poll runs every few seconds and its sets feed memoized rows.
 */
export function sameIdsOr(previous: Set<string>, ids: readonly string[]): Set<string> {
  const next = new Set(ids);
  if (next.size !== previous.size) return next;
  for (const id of next) {
    if (!previous.has(id)) return next;
  }
  return previous;
}

export function SessionSidebar({ selectedSessionId, onSelectSession, onSelectSideChat, onNewSession, controlRef, onNewSessionContextChange, initialSessionId, initialSessionLinked, skipInitialProjectSelection, onInitialRestoreDone, refreshKey, onSessionDeleted, onProjectDeleted, selectedCwd: selectedCwdProp, onCwdChange, onOpenFile, onOpenTerminal, onFileMutation, explorerRefreshKey, onExplorerRefresh, onAtMention, onAtMentions, onBackgroundTaskDone, hiddenFinishedSessionIds, onRunningSessionIdsChange, onSessionsChange, onOpenTodos, onRailWidthChange, visible = true }: Props) {
  const { t, locale } = useI18n();
  const [allSessions, setAllSessions] = useState<SessionInfo[]>([]);
  const [toast, setToast] = useState<SidebarToastData | null>(null);
  const toastIdRef = useRef(0);
  const showToast = useCallback((message: string, actions: SidebarToastAction[] = [], tail?: string, detail?: string) => {
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, message, ...(tail ? { tail } : {}), ...(detail ? { detail } : {}), actions });
  }, []);
  // Tracked in a ref only: the version is compared against the polled value to
  // decide whether the list needs reloading, and no render reads it.
  const sessionListVersionRef = useRef<number | null>(null);
  const sessionLoadIdRef = useRef(0);
  // While the first summary list is in flight, the running poll must not take the
  // unknown list version for an invalidation and supersede it with a full scan.
  // Bounded: a summary request that stalls (a dropped phone connection) must not
  // keep the poll from loading the list forever.
  const initialSummaryStartedAtRef = useRef<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedCwd, setSelectedCwd] = useState<string | null>(null);
  const [homeDir, setHomeDir] = useState<string>("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [projectFilter, setProjectFilter] = useState("");
  const [customPathOpen, setCustomPathOpen] = useState(false);
  const [customPathValue, setCustomPathValue] = useState(loadLastCustomCwd);
  const [customPathError, setCustomPathError] = useState<string | null>(null);
  const [customPathValidating, setCustomPathValidating] = useState(false);
  // Shown after a folder drop the browser recognizes but cannot resolve to an
  // absolute path (a browser security rule — only the desktop shell maps File
  // objects to real paths). Explains the limitation instead of surprising the
  // user with the picker dialog.
  const [folderDropNotice, setFolderDropNotice] = useState(false);
  const folderDropNoticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The composer's bar opens the directory picker through `controlRef`; its
  // pick goes back to the shell instead of moving this sidebar's cwd.
  const folderPickRef = useRef<((target: NewSessionTarget) => void) | null>(null);
  const folderReturnFocusRef = useRef<HTMLElement | null>(null);
  const [validatedProject, setValidatedProject] = useState<ValidatedProject | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  // Worktree switcher state
  const [worktreeState, setWorktreeState] = useState<WorktreeState | null>(null);
  const [worktreeLoadingCwd, setWorktreeLoadingCwd] = useState<string | null>(null);
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [explorerKey, setExplorerKey] = useState(0);
  const [explorerUploadBusy, setExplorerUploadBusy] = useState(false);
  const [fileSearchOpen, setFileSearchOpen] = useState(false);
  const [fileBrowserOpening, setFileBrowserOpening] = useState(false);
  const [changesCount, setChangesCount] = useState(0);
  const [changesCollapsed, setChangesCollapsed] = useState(true);
  const [collapsedDayGroups, setCollapsedDayGroups] = useState<Set<string>>(() => loadCollapsedDayGroups());
  const [conversationsTab, setConversationsTab] = useState<"active" | "favorites" | "archived">("active");
  const [sessionRefreshDone, setSessionRefreshDone] = useState(false);
  const sessionRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
  const [sessionSearchQuery, setSessionSearchQuery] = useState("");
  const [explorerRefreshDone, setExplorerRefreshDone] = useState(false);
  const [fileManager, setFileManager] = useState<FileManagerAvailability | null>(null);
  const [fileManagerError, setFileManagerError] = useState<string | null>(null);
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(() => new Set());
  // Per-running-session model/cwd/state snapshot, refreshed by the running
  // poller. Feeds the project-rail indicator tooltip without per-session
  // get_state round trips.
  const [runningSessionDetails, setRunningSessionDetails] = useState<RunningRpcSessionDetail[]>([]);
  const [awaitingInputSessionIds, setAwaitingInputSessionIds] = useState<Set<string>>(() => new Set());
  // Sessions whose subagents can still report back with a run there: not done yet (#1434).
  const [subagentsActiveSessionIds, setSubagentsActiveSessionIds] = useState<Set<string>>(() => new Set());
  const [unreadSessionIds, setUnreadSessionIds] = useState<Set<string>>(() => loadUnreadSessionIds());
  const [projectRailHistory, setProjectRailHistory] = useState<ProjectSelection[]>(() => loadProjectRailHistory());
  // Per-project display names ("rename project") from the rail tooltip.
  // Read once on mount; updates go straight to localStorage (best-effort).
  const [projectAliases, setProjectAliases] = useState<ProjectAliasMap>(() => loadProjectAliases());
  const handleRenameProject = useCallback((project: ProjectSelection, name: string) => {
    setProjectAlias(project.key, name);
    setProjectAliases((previous) => {
      const trimmed = name.trim();
      if (trimmed && previous[project.key] === trimmed) return previous;
      const next = { ...previous };
      if (trimmed) next[project.key] = trimmed;
      else delete next[project.key];
      return next;
    });
  }, []);
  const previousRunningSessionIdsRef = useRef<Set<string>>(new Set());
  const previousActiveSessionIdsRef = useRef<Set<string>>(new Set());
  const currentSuppressedCompletionSessionIdsRef = useRef<Set<string>>(new Set());
  const previousSuppressedCompletionSessionIdsRef = useRef<Set<string>>(new Set());
  // Once polling has delivered a snapshot it is the source of truth for
  // running state; late /api/sessions responses must not overwrite it.
  const runningPollAuthoritativeRef = useRef(false);
  const detailsHydrationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const explorerRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileExplorerRef = useRef<FileExplorerHandle>(null);
  const explorerScrollRef = useRef<HTMLDivElement>(null);
  useScrollbarVisibility(explorerScrollRef, explorerOpen && Boolean(selectedCwdProp || selectedCwd));
  // The conversations list and the file explorer share the sidebar's height:
  // the explorer's height is the separator's (--sidebar-files-height), the
  // conversations take the rest. Only a separator that moved, a key or a
  // reset saves; a window too short shows less without saving that.
  const conversationsSectionRef = useRef<HTMLDivElement>(null);
  const explorerSectionRef = useRef<HTMLDivElement>(null);
  const workspaceSectionRef = useRef<HTMLDivElement>(null);
  const filesHeightRef = useRef(EXPLORER_PANE_DEFAULT_HEIGHT);
  const explorerResizable = explorerOpen && Boolean(selectedCwdProp || selectedCwd);
  const sectionsAvailableHeight = useCallback(() => {
    const conversations = conversationsSectionRef.current?.getBoundingClientRect().height ?? 0;
    const explorer = explorerSectionRef.current?.getBoundingClientRect().height ?? 0;
    return conversations + explorer;
  }, []);
  const getDefaultFilesHeight = useCallback(() => {
    if (!explorerResizable) return EXPLORER_PANE_DEFAULT_HEIGHT;
    const available = sectionsAvailableHeight();
    return available > 0 ? Math.round(available / 2) : EXPLORER_PANE_DEFAULT_HEIGHT;
  }, [explorerResizable, sectionsAvailableHeight]);
  const getMaxFilesHeight = useCallback(() => {
    if (!explorerResizable) return EXPLORER_PANE_MAX_HEIGHT;
    const available = sectionsAvailableHeight();
    if (available <= 0) return EXPLORER_PANE_MAX_HEIGHT;
    return Math.max(EXPLORER_PANE_MIN_HEIGHT, available - SESSION_PANE_MIN_HEIGHT);
  }, [explorerResizable, sectionsAvailableHeight]);
  const filesResizer = useResizablePanel({
    ariaLabel: t("sidebar.resizeFiles"),
    axis: "vertical",
    cssVariable: "--sidebar-files-height",
    defaultWidth: EXPLORER_PANE_DEFAULT_HEIGHT,
    getDefaultWidth: getDefaultFilesHeight,
    getMaxWidth: getMaxFilesHeight,
    growthDirection: "up",
    maxWidth: EXPLORER_PANE_MAX_HEIGHT,
    minWidth: EXPLORER_PANE_MIN_HEIGHT,
    persistClamp: false,
    storageKey: "pi-web:sidebar-files-height",
    widthRef: filesHeightRef,
  });
  const reclampFilesHeight = filesResizer.reclampWidth;
  // The workspace section above the two grows (a worktree switcher, a longer
  // project box) and the window is not the only thing that changes the room:
  // fit the explorer again whenever either moves.
  useEffect(() => {
    const root = filesResizer.panelRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => reclampFilesHeight());
    observer.observe(root);
    if (workspaceSectionRef.current) observer.observe(workspaceSectionRef.current);
    return () => observer.disconnect();
  }, [filesResizer.panelRef, reclampFilesHeight]);
  useEffect(() => {
    reclampFilesHeight();
  }, [explorerOpen, selectedCwd, selectedCwdProp, reclampFilesHeight]);
  // Draggable project-rail column width, persisted in localStorage by the hook.
  const railWidthRef = useRef(PROJECT_RAIL_DEFAULT_WIDTH);
  const railResizer = useResizablePanel({
    ariaLabel: t("layout.resizeProjectRail"),
    cssVariable: "--project-rail-width",
    defaultWidth: PROJECT_RAIL_DEFAULT_WIDTH,
    getMaxWidth: () => Math.max(PROJECT_RAIL_MIN_WIDTH, Math.floor(window.innerWidth * 0.25)),
    growthDirection: "right",
    maxWidth: PROJECT_RAIL_MAX_WIDTH,
    minWidth: PROJECT_RAIL_MIN_WIDTH,
    storageKey: "pi-project-rail-width",
    widthRef: railWidthRef,
  });
  // Report committed rail-width deltas so the shell can grow the sidebar by
  // the same amount (the rail must push the sidebar wider, not squeeze the
  // conversations area beside it).
  const reportedRailWidthRef = useRef<number | null>(null);
  useEffect(() => {
    // Skip pre-restore commits: the stored width returning from localStorage
    // is restoration, not a resize the sidebar should grow by.
    if (!railResizer.restored) return;
    if (reportedRailWidthRef.current === null) {
      reportedRailWidthRef.current = railResizer.width;
      return;
    }
    if (railResizer.width !== reportedRailWidthRef.current) {
      onRailWidthChange?.(railResizer.width, reportedRailWidthRef.current);
      reportedRailWidthRef.current = railResizer.width;
    }
  }, [railResizer.width, railResizer.restored, onRailWidthChange]);

  // NOTE: upstream's virtualized session-list window (listScrollRef,
  // listViewportH/listScrollTop, focusedSessionId, handleListScroll and
  // virtualIndices) was dropped in favor of HEAD's day-group rendering.
  // getSessionListIndices stays exported for its unit tests.

  const loadSessions = useCallback(async (showLoading = false, force = false, summary = false): Promise<boolean> => {
    const loadId = ++sessionLoadIdRef.current;
    try {
      if (showLoading) setLoading(true);
      const res = await fetch(sessionListUrl(summary, force), {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as {
        sessions: SessionInfo[];
        sessionListVersion: number;
        runningSessionIds?: string[];
        completionNotificationSuppressedSessionIds?: string[];
      };
      if (loadId !== sessionLoadIdRef.current) return false;
      sessionListVersionRef.current = data.sessionListVersion;
      setAllSessions(data.sessions);
      // A summary row whose file changed since the last scan is the only one
      // without its details; the others were checked against their file's stat.
      const needsDetails = data.sessions.some((session) => session.detailsPending === true);
      // Treat the fetched running set as an initial fallback only. Once the
      // lightweight poll is live, a slow session-list fetch cannot overwrite it.
      if (!runningPollAuthoritativeRef.current) {
        currentSuppressedCompletionSessionIdsRef.current = new Set(
          data.completionNotificationSuppressedSessionIds ?? [],
        );
        setRunningSessionIds(new Set(data.runningSessionIds ?? []));
      }
      // Drop markers for deleted sessions and for hidden family members
      // (subagents, side chats), whose completion is intentionally silent
      // even if an older client marked them unread.
      const unreadEligibleIds = new Set(
        data.sessions
          .filter((session) => !isHiddenRelation(session.relation))
          .map((session) => session.id),
      );
      setUnreadSessionIds((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set([...prev].filter((id) => unreadEligibleIds.has(id)));
        return next.size === prev.size ? prev : next;
      });
      setError(null);
      if (!showLoading) {
        setSessionRefreshDone(true);
        if (sessionRefreshTimerRef.current) clearTimeout(sessionRefreshTimerRef.current);
        sessionRefreshTimerRef.current = setTimeout(() => setSessionRefreshDone(false), 2000);
      }
      return needsDetails;
    } catch (e) {
      if (loadId === sessionLoadIdRef.current) setError(String(e));
      return false;
    } finally {
      if (loadId === sessionLoadIdRef.current) setLoading(false);
    }
  }, []);

  const initialLoadDone = useRef(false);
  useEffect(() => {
    const isFirst = !initialLoadDone.current;
    initialLoadDone.current = true;
    let active = true;

    if (isFirst) {
      // Header/stat metadata is enough to select the URL session and paint the
      // sidebar. Hydrate exact counts, names, and first messages once the
      // selected chat has had a chance to start loading.
      initialSummaryStartedAtRef.current = Date.now();
      void loadSessions(true, false, true).then((needsDetails) => {
        initialSummaryStartedAtRef.current = null;
        if (!active || !needsDetails) return;
        detailsHydrationTimerRef.current = setTimeout(() => {
          detailsHydrationTimerRef.current = null;
          if (active) void loadSessions(false, true);
        }, SESSION_DETAILS_HYDRATION_DELAY_MS);
      });
    } else {
      // Every refreshKey bump follows a change the server already invalidated
      // the list for (a run's agent_end, a fork, a delete, a name, a new
      // session). Forcing would rescan again and bump the version, so every
      // other open tab would reload the list once more.
      void loadSessions();
    }

    return () => {
      active = false;
      if (detailsHydrationTimerRef.current) {
        clearTimeout(detailsHydrationTimerRef.current);
        detailsHydrationTimerRef.current = null;
      }
    };
  }, [loadSessions, refreshKey]);

  // Browser storage is unavailable during server rendering. Restore the panel
  // preference after hydration so a collapsed explorer stays collapsed on reload.
  useEffect(() => {
    setExplorerOpen(loadExplorerOpen());
  }, []);

  // Only the server can raise a file-manager window, and only when the browser
  // runs on that same machine. Ask it once so the button can pick the right
  // label (Explorer / Finder / generic) and disable itself when unavailable.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/open-in-explorer")
      .then((res) => res.ok ? res.json() as Promise<FileManagerAvailability> : null)
      .then((data) => { if (!cancelled && data) setFileManager(data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // A failure belongs to the project it happened on.
  useEffect(() => {
    setFileManagerError(null);
  }, [selectedCwd, selectedCwdProp]);

  const openInFileManager = useCallback(async () => {
    const dir = selectedCwd ?? selectedCwdProp;
    if (!dir) return;
    try {
      const res = await fetch("/api/open-in-explorer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: dir }),
      });
      if (res.ok) {
        setFileManagerError(null);
        return;
      }
      const data = await res.json().catch(() => ({})) as { error?: string };
      setFileManagerError(data.error ?? `HTTP ${res.status}`);
    } catch (error) {
      setFileManagerError(error instanceof Error ? error.message : String(error));
    }
  }, [selectedCwd, selectedCwdProp]);

  const fileManagerLabel = t(
    fileManager?.platform === "darwin"
      ? "sidebar.openInFinder"
      : fileManager?.platform === "win32"
        ? "sidebar.openInExplorer"
        : "sidebar.openInFileManager",
  );
  const fileManagerUnavailable = fileManager?.supported === false;
  const fileManagerErrorMessage = fileManagerError
    ? t(FILE_MANAGER_ERROR_KEYS[fileManagerError as keyof typeof FILE_MANAGER_ERROR_KEYS] ?? "sidebar.openInExplorerUnsupported")
    : null;

  // Persist unread markers so they survive a browser refresh before the user
  // has actually opened the completed session.
  useEffect(() => {
    saveUnreadSessionIds(unreadSessionIds);
  }, [unreadSessionIds]);

  // Another tab's read or mark-unread of the same session: its localStorage
  // write is the only cross-tab notice there is, and the browser fires the
  // storage event only in the tabs that did not write. Without adopting the
  // written set here, a session read in the other tab keeps its dot in this
  // one, and this tab's next local write would persist the stale marker
  // again, resurrecting it everywhere after a refresh.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== UNREAD_SESSIONS_STORAGE_KEY) return;
      setUnreadSessionIds((prev) => sameIdsOr(prev, [...parseUnreadSessionIds(event.newValue)]));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    saveCollapsedDayGroups(collapsedDayGroups);
  }, [collapsedDayGroups]);

  useEffect(() => {
    try {
      if (projectRailHistory.length === 0) window.localStorage.removeItem(PROJECT_RAIL_STORAGE_KEY);
      else window.localStorage.setItem(PROJECT_RAIL_STORAGE_KEY, JSON.stringify(projectRailHistory));
    } catch {
      // ignore storage quota / privacy-mode errors
    }
  }, [projectRailHistory]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;

    const clearTimer = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };

    const schedule = () => {
      clearTimer();
      if (stopped || !visible || document.visibilityState !== "visible") return;
      timer = setTimeout(() => void poll(), RUNNING_SESSIONS_POLL_MS);
    };

    const poll = async () => {
      if (stopped || !visible || document.visibilityState !== "visible") return;
      const current = new AbortController();
      controller?.abort();
      controller = current;
      // The debug panel's record of this poll (noteRunningPoll() in the finally): the request
      // alone, up to its answer, without the session-list reload that may follow.
      const startedAt = Date.now();
      let answeredAt: number | null = null;
      let outcome: "ok" | "error" | "aborted" = "error";
      let httpStatus: number | null = null;
      try {
        const res = await fetch("/api/agent/running", {
          cache: "no-store",
          signal: current.signal,
        });
        httpStatus = res.status;
        if (!res.ok) return;
        outcome = "ok";
        const data = await res.json() as {
          sessionListVersion: number;
          runningSessionIds?: string[];
          runningSessionDetails?: RunningRpcSessionDetail[];
          completionNotificationSuppressedSessionIds?: string[];
          awaitingInputSessionIds?: string[];
          subagentsActiveSessionIds?: string[];
          sessionUiStateRevision?: number | null;
        };
        answeredAt = Date.now();
        if (stopped || controller !== current) return;
        runningPollAuthoritativeRef.current = true;
        currentSuppressedCompletionSessionIdsRef.current = new Set(
          data.completionNotificationSuppressedSessionIds ?? [],
        );
        setRunningSessionIds((previous) => sameIdsOr(previous, data.runningSessionIds ?? []));
        setRunningSessionDetails(data.runningSessionDetails ?? []);
        setAwaitingInputSessionIds((previous) => sameIdsOr(previous, data.awaitingInputSessionIds ?? []));
        setSubagentsActiveSessionIds((previous) => sameIdsOr(previous, data.subagentsActiveSessionIds ?? []));
        // The first summary may still be in flight (a cold disk): its version is
        // unknown, not stale, so a full scan must not supersede it.
        const summaryStartedAt = initialSummaryStartedAtRef.current;
        const summaryInFlight = summaryStartedAt !== null && Date.now() - summaryStartedAt < INITIAL_SUMMARY_WAIT_MS;
        if (!summaryInFlight && data.sessionListVersion !== sessionListVersionRef.current) {
          // Reuse the invalidated cache; forcing a scan would change the version again.
          await loadSessions();
        }
      } catch {
        // Keep the last known state; the next visible-tab poll retries.
        outcome = current.signal.aborted ? "aborted" : "error";
      } finally {
        if (controller === current) controller = null;
        schedule();
        // Assignments only, after the next poll is scheduled: it cannot change how polling goes on.
        noteRunningPoll(startedAt, outcome, httpStatus, answeredAt);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void poll();
        return;
      }
      clearTimer();
      controller?.abort();
      controller = null;
    };

    void poll();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stopped = true;
      clearTimer();
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [loadSessions, visible]);

  useEffect(() => {
    onRunningSessionIdsChange?.(runningSessionIds);
  }, [onRunningSessionIdsChange, runningSessionIds]);

  useEffect(() => {
    onSessionsChange?.(allSessions);
  }, [allSessions, onSessionsChange]);

  // The tab strip's favicon mirrors what the rows show (#1483): a persistent
  // badge after the completion sound fades, cleared the same way the blue dot is.
  // Sessions that finished while the tab was hidden count too (#1484): the rows
  // exclude the selected session ("already looking"), which is false while hidden.
  useEffect(() => {
    syncFaviconBadge({
      awaiting: awaitingInputSessionIds.size,
      unread: countFaviconUnread(unreadSessionIds, hiddenFinishedSessionIds),
    });
  }, [awaitingInputSessionIds, unreadSessionIds, hiddenFinishedSessionIds]);

  useEffect(() => {
    const previous = previousRunningSessionIdsRef.current;
    const completedInBackground = [...previous].filter((id) => !runningSessionIds.has(id) && id !== selectedSessionId);
    // A session is done once it neither runs nor waits for a subagent's report, which starts
    // another run there: its first run's end is not the task's (#1434). Leaving that set is the
    // completion, so a last run too short for any poll to see still counts.
    const active = new Set([...runningSessionIds, ...subagentsActiveSessionIds]);
    const finishedInBackground = [...previousActiveSessionIdsRef.current].filter((id) => !active.has(id) && id !== selectedSessionId);
    // Subagent runs and side chats finish silently: a side chat is an aside
    // the user drives, not a background task that owes a notification.
    const knownSubagentIds = new Set(
      allSessions
        .filter((session) => isHiddenRelation(session.relation))
        .map((session) => session.id),
    );
    const completedWithNotifications = finishedInBackground.filter(
      (id) => !previousSuppressedCompletionSessionIdsRef.current.has(id) && !knownSubagentIds.has(id),
    );
    const newlyRunning = [...runningSessionIds].filter((id) => !previous.has(id));

    if (completedWithNotifications.length > 0 || newlyRunning.length > 0) {
      setUnreadSessionIds((prev) => {
        const next = new Set(prev);
        runningSessionIds.forEach((id) => next.delete(id));
        completedWithNotifications.forEach((id) => next.add(id));
        return next;
      });
    }
    const hasUnlistedRunningSession = newlyRunning.some(
      (id) => !allSessions.some((session) => session.id === id),
    );
    if (completedInBackground.length > 0 || hasUnlistedRunningSession) {
      // Not forced: a run's agent_end has already invalidated the server's list,
      // and a forced rescan here, in every tab not showing that session, bumped
      // the version again and made all the others reload once more.
      void loadSessions();
    }
    if (completedWithNotifications.length > 0) {
      // They finished after the poll that last saw them running started. Without one
      // (the set came from the session list), the last two polls' span stands in.
      const since = Date.now() - 2 * RUNNING_SESSIONS_POLL_MS;
      onBackgroundTaskDone?.(completedWithNotifications, since);
    }

    previousRunningSessionIdsRef.current = runningSessionIds;
    previousActiveSessionIdsRef.current = active;
    const previousSuppressed = previousSuppressedCompletionSessionIdsRef.current;
    previousSuppressedCompletionSessionIdsRef.current = new Set(
      [...active].filter(
        (id) => currentSuppressedCompletionSessionIdsRef.current.has(id) || knownSubagentIds.has(id)
          // A subagent waiting for its own subagents is no longer listed as suppressed.
          || (previousSuppressed.has(id) && !runningSessionIds.has(id)),
      ),
    );
  }, [runningSessionIds, subagentsActiveSessionIds, selectedSessionId, allSessions, loadSessions, onBackgroundTaskDone]);

  useEffect(() => {
    if (!selectedSessionId) return;
    setUnreadSessionIds((prev) => {
      if (!prev.has(selectedSessionId)) return prev;
      const next = new Set(prev);
      next.delete(selectedSessionId);
      return next;
    });
  }, [selectedSessionId]);

  useEffect(() => {
    if (explorerRefreshKey !== undefined) setExplorerKey((k) => k + 1);
  }, [explorerRefreshKey]);

  useEffect(() => {
    fetch("/api/home").then((r) => r.json()).then((d: { home?: string }) => {
      if (d.home) setHomeDir(d.home);
    }).catch(() => {});
  }, []);

  const restoredRef = useRef(false);

  /** Resolve both display root and stable identity from server-provided data. */
  const projectFor = useCallback((cwd: string | null): ProjectSelection | null => (
    cwd ? projectForCwd(cwd, { validated: validatedProject, listing: worktreeState, sessions: allSessions }) : null
  ), [validatedProject, worktreeState, allSessions]);

  // A worktree/session refresh can hydrate the stable key without changing
  // cwd, so notify when either changes. The parent treats same-cwd key changes
  // as identity hydration rather than a workspace switch.
  const lastNotifiedProjectRef = useRef<{ cwd: string | null; key: string | null } | null>(null);
  useEffect(() => {
    const project = projectFor(selectedCwd);
    const previous = lastNotifiedProjectRef.current;
    if (previous?.cwd === selectedCwd && previous.key === (project?.key ?? null)) return;
    lastNotifiedProjectRef.current = { cwd: selectedCwd, key: project?.key ?? null };
    onCwdChange?.(
      selectedCwd,
      project?.root ?? null,
      project?.key ?? null,
    );
  }, [selectedCwd, onCwdChange, projectFor]);

  // Sync the worktree switcher to the selected session's cwd. Sessions of all
  // worktrees in a project share one list, so clicking a session from another
  // worktree should move the effective cwd there. Only fires when the prop
  // value changes, so a manual switcher change is not snapped back.
  const lastSyncedCwdPropRef = useRef<string | null>(null);
  useEffect(() => {
    if (selectedCwdProp && selectedCwdProp !== lastSyncedCwdPropRef.current) {
      lastSyncedCwdPropRef.current = selectedCwdProp;
      setSelectedCwd(selectedCwdProp);
    }
  }, [selectedCwdProp]);

  // Load worktrees for the current effective cwd
  const [wtRefreshKey, setWtRefreshKey] = useState(0);
  useLayoutEffect(() => {
    if (!selectedCwd) {
      setWorktreeState(null);
      setWorktreeLoadingCwd(null);
      return;
    }
    let cancelled = false;
    setWorktreeLoadingCwd(selectedCwd);
    fetch(`/api/worktrees?cwd=${encodeURIComponent(selectedCwd)}`)
      .then((r) => r.json())
      .then((d: { projectRoot?: string; projectKey?: string; isGit?: boolean; isTopLevel?: boolean; currentWorktreePath?: string | null; worktrees?: WorktreeEntry[]; error?: string }) => {
        if (cancelled) return;
        setWorktreeLoadingCwd(null);
        if (d.error || !d.projectRoot) {
          setWorktreeState(null);
          return;
        }
        setWorktreeState({
          forCwd: selectedCwd,
          projectRoot: d.projectRoot,
          projectKey: d.projectKey ?? d.projectRoot,
          isGit: d.isGit ?? false,
          isTopLevel: d.isTopLevel ?? false,
          currentWorktreePath: d.currentWorktreePath ?? null,
          worktrees: d.worktrees ?? [],
        });
      })
      .catch(() => {
        if (!cancelled) {
          setWorktreeLoadingCwd(null);
          setWorktreeState(null);
        }
      });
    return () => { cancelled = true; };
  }, [selectedCwd, wtRefreshKey, refreshKey]);

  // Auto-select cwd and restore session from URL on first load
  useEffect(() => {
    if (allSessions.length === 0 || skipInitialProjectSelection) return;

    if (selectedCwd === null) {
      // If restoring a session, set cwd to match that session
      if (initialSessionId && !restoredRef.current) {
        restoredRef.current = true;
        const target = allSessions.find((s) => s.id === initialSessionId);
        if (target) {
          setSelectedCwd(target.cwd);
          onSelectSession(target, true);
          return;
        }
        // Session not found — notify parent so it can show the placeholder
        onInitialRestoreDone?.();
        if (initialSessionLinked) showToast(t("sidebar.sessionNotFound"));
      }
      const projects = getRecentProjects(allSessions);
      if (projects.length > 0) setSelectedCwd(projects[0].root);
    }
  }, [allSessions, selectedCwd, initialSessionId, initialSessionLinked, skipInitialProjectSelection, onSelectSession, onInitialRestoreDone, showToast, t]);

  // Prefer an exact UI selection while a refetch is in flight. Once the
  // response catches up, the server-resolved path handles Windows case and
  // separator differences without teaching the browser OS path semantics.
  const currentWorktree = worktreeState
    ? worktreeState.worktrees.find((worktree) => worktree.path === selectedCwd)
      ?? (worktreeState.forCwd === selectedCwd && worktreeState.currentWorktreePath
        ? worktreeState.worktrees.find((worktree) => worktree.path === worktreeState.currentWorktreePath)
        : undefined)
      ?? worktreeState.worktrees.find((worktree) => worktree.isMain)
    : undefined;
  const currentWorktreePath = currentWorktree?.path ?? null;

  const commitCustomPath = useCallback(async (candidate?: string, { remember = true } = {}) => {
    const path = (candidate ?? customPathValue).trim();
    if (!path || customPathValidating) return;

    setCustomPathValidating(true);
    setCustomPathError(null);
    try {
      const res = await fetch("/api/cwd/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: path }),
      });
      const data = await res.json().catch(() => ({})) as {
        cwd?: string;
        projectRoot?: string;
        projectKey?: string;
        error?: string;
      };
      if (!res.ok || data.error || !data.cwd || !data.projectRoot || !data.projectKey) {
        setCustomPathError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      if (folderPickRef.current) {
        // The composer's bar asked: the shell decides whether its fresh
        // composer moves there, and the sidebar's cwd moves only with it.
        const pick = folderPickRef.current;
        const opener = folderReturnFocusRef.current;
        folderPickRef.current = null;
        folderReturnFocusRef.current = null;
        setCustomPathOpen(false);
        setDropdownOpen(false);
        pick({ cwd: data.cwd, projectKey: data.projectKey, projectRoot: data.projectRoot });
        // Not moved (the folder in use): the bar's control takes focus back.
        if (opener?.isConnected) opener.focus();
        return;
      }
      setValidatedProject({
        cwd: data.cwd,
        root: data.projectRoot,
        key: data.projectKey,
      });
      // An explicitly re-added directory may have been deleted earlier in this
      // session; clear the deletion guard so it re-enters the persisted rail
      // history instead of vanishing again on the next project switch.
      deletedProjectKeysRef.current.delete(data.projectKey);
      deletedProjectKeysRef.current.delete(data.projectRoot);
      deletedProjectKeysRef.current.delete(data.cwd);
      if (remember) {
        saveLastCustomCwd(data.cwd);
        setCustomPathValue(data.cwd);
      }
      setSelectedCwd(data.cwd);
      setCustomPathOpen(false);
      setDropdownOpen(false);
    } catch (e) {
      setCustomPathError(e instanceof Error ? e.message : String(e));
    } finally {
      setCustomPathValidating(false);
    }
  }, [customPathValue, customPathValidating]);

  const handleCustomPathClick = useCallback(() => {
    setFolderDropNotice(false);
    setCustomPathOpen(true);
    setCustomPathError(null);
    setDropdownOpen(false);
  }, []);

  const showFolderDropNotice = useCallback(() => {
    setFolderDropNotice(true);
    if (folderDropNoticeTimer.current !== null) clearTimeout(folderDropNoticeTimer.current);
    folderDropNoticeTimer.current = setTimeout(() => {
      folderDropNoticeTimer.current = null;
      setFolderDropNotice(false);
    }, FOLDER_DROP_NOTICE_MS);
  }, []);
  useEffect(() => () => {
    if (folderDropNoticeTimer.current !== null) clearTimeout(folderDropNoticeTimer.current);
  }, []);

  // Dropping folders from the OS onto the project rail adds them to the
  // workspace. Resolved paths (desktop runtime) go through the same
  // /api/cwd/validate flow as a manual selection, so identity, allow-roots
  // registration, and deletion guards behave identically. A plain browser
  // cannot read absolute paths from an OS drag, so a drop it recognizes as
  // directories shows an inline notice with a manual-pick shortcut instead
  // of being ignored or popping a dialog on its own.
  const handleDroppedProjectFolders = useCallback(async (dropped: DroppedFolderPaths) => {
    if (dropped.paths.length > 0) {
      for (const path of dropped.paths) {
        await commitCustomPath(path);
      }
      return;
    }
    if (dropped.hasDirectories) showFolderDropNotice();
  }, [commitCustomPath, showFolderDropNotice]);

  // Shared by the rail tiles and the workspace dropdown so both entrances
  // behave identically. Explicit re-selection clears the deletion guard so a
  // directory the user deliberately deleted and re-added can re-enter the
  // persisted rail history instead of vanishing on the next project switch.
  const selectProject = useCallback((project: ProjectSelection) => {
    deletedProjectKeysRef.current.delete(project.key);
    deletedProjectKeysRef.current.delete(project.root);
    setSelectedCwd(project.root);
    setProjectFilter("");
    setCustomPathOpen(false);
    setCustomPathValue("");
    setCustomPathError(null);
    setDropdownOpen(false);
  }, []);
  const handleDefaultCwd = useCallback(async () => {
    try {
      const res = await fetch("/api/default-cwd", { method: "POST" });
      const data = await res.json() as { cwd?: string; error?: string };
      // Select it like any other directory, so validation, project identity and
      // the file allow-list all go through /api/cwd/validate. It is not a path
      // the user typed, so the custom-path picker does not remember it, but it
      // still clears the deletion guard so it can re-enter the rail history.
      if (data.cwd) deletedProjectKeysRef.current.delete(data.cwd);
      if (data.cwd) await commitCustomPath(data.cwd, { remember: false });
    } catch {
      // ignore
    }
  }, [commitCustomPath]);

  // The no-project page's "Starter project": ~/pi-cwd/starter, created if
  // missing, then selected like any other directory.
  const handleStarterProject = useCallback(async () => {
    try {
      const res = await fetch("/api/starter-project", { method: "POST" });
      const data = await res.json() as { cwd?: string; error?: string };
      if (data.cwd) deletedProjectKeysRef.current.delete(data.cwd);
      if (data.cwd) await commitCustomPath(data.cwd, { remember: false });
    } catch {
      // ignore
    }
  }, [commitCustomPath]);

  // Close dropdowns on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
        setProjectFilter("");
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // Both pickers create through here: the worktree is listed at once, so
  // projectFor() keeps it in the project before the refetch lands, and
  // listed even when nobody moves there. The picker moves there itself.
  const createWorktree = useCallback(async (project: ProjectChoice, branch: string): Promise<{ path: string } | { error: string }> => {
    try {
      const res = await fetch("/api/worktrees", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: project.root, branch }),
      });
      const data = await res.json().catch(() => ({})) as { path?: string; error?: string; code?: string; branch?: string; worktreePath?: string };
      if (!res.ok || data.error || !data.path) {
        const failure = worktreeCreateFailure(data, res.status);
        return "key" in failure
          ? { error: t(failure.key, { ...failure.params, path: shortenPath(failure.params.path) }) }
          : failure;
      }
      const path = data.path;
      setWorktreeState((prev) => (prev && prev.projectKey === project.key && !prev.worktrees.some((worktree) => worktree.path === path)
        ? { ...prev, worktrees: [...prev.worktrees, { path, branch, isMain: false }] }
        : prev));
      setWtRefreshKey((k) => k + 1);
      return { path };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [t]);

  // Shared callback for the worktree switcher (sidebar + chat input):
  // move the effective cwd to the chosen/created checkout and refresh the
  // worktree list. Removing the active checkout falls back to the main root.
  const handleWorktreeSwitch = useCallback((nextCwd: string) => {
    setSelectedCwd(nextCwd);
    setWtRefreshKey((k) => k + 1);
  }, []);

  // Clicking a session moves the effective cwd to that session's worktree.
  // Done on the click path (not via the selectedCwd prop sync) so it also
  // works when the prop value won't change — e.g. re-clicking the already
  // open session after manually switching worktrees.
  const handleSelectSessionFromList = useCallback((s: SessionInfo, entryId?: string, blockIndex?: number, options?: SelectSessionOptions) => {
    setAllSessions((current) => current.some((session) => session.id === s.id) ? current : [s, ...current]);
    if (s.cwd) setSelectedCwd(s.cwd);
    onSelectSession(s, false, entryId, blockIndex, options);
  }, [onSelectSession]);

  const handleSelectSessionFromRail = useCallback((s: SessionInfo) => {
    setScrollTargetSessionId(s.id);
    handleSelectSessionFromList(s);
  }, [handleSelectSessionFromList]);

  // Every "new session" goes through here: the cwd moves on the click path,
  // and the shell gets the target's project so it adopts it up front.
  const startNewSessionIn = useCallback(({ cwd, projectKey, projectRoot, carryComposer }: NewSessionTarget) => {
    // A worktree without sessions has no other source of identity yet.
    if (projectKey && projectRoot) setValidatedProject({ cwd, root: projectRoot, key: projectKey });
    setSelectedCwd(cwd);
    const tempId = makeTempSessionId();
    onNewSession?.(tempId, cwd, projectKey ?? null, carryComposer ? { carryComposer: true } : undefined);
  }, [onNewSession]);
  // The handle below is made once: it calls the newest closure.
  const startNewSessionInRef = useRef(startNewSessionIn);
  startNewSessionInRef.current = startNewSessionIn;

  // Header "+": a new session in the sidebar's current cwd (worktree).
  const handleNewSession = useCallback(() => {
    if (!selectedCwd) return;
    startNewSessionIn({ cwd: selectedCwd });
  }, [selectedCwd, startNewSessionIn]);

  const refreshWorktrees = useCallback(() => setWtRefreshKey((k) => k + 1), []);

  useImperativeHandle(controlRef, () => ({
    startNewSessionIn: (target) => startNewSessionInRef.current(target),
    startNewSession: () => {
      if (!selectedCwd) return false;
      startNewSessionInRef.current({ cwd: selectedCwd });
      return true;
    },
    openFolderForNewSession: (onPicked, returnFocusTo) => {
      folderPickRef.current = onPicked;
      folderReturnFocusRef.current = returnFocusTo;
      setCustomPathError(null);
      setDropdownOpen(false);
      setCustomPathOpen(true);
    },
    openDefaultDirectoryForNewSession: (onPicked) => {
      folderPickRef.current = onPicked;
      folderReturnFocusRef.current = null;
      void handleDefaultCwd();
    },
    openStarterProjectForNewSession: (onPicked) => {
      folderPickRef.current = onPicked;
      folderReturnFocusRef.current = null;
      void handleStarterProject();
    },
    refreshWorktrees,
    openSession: (sessionId) => {
      const session = allSessions.find((s) => s.id === sessionId);
      if (!session) return false;
      handleSelectSessionFromRail(session);
      return true;
    },
    // Upstream switches to the Sessions tab here (the phone swipe). This
    // sidebar has no tabs — the session list is always visible above the
    // explorer — so the drawer opening itself (the shell's setSidebarOpen,
    // called right after) is the whole effect.
    showSessions: () => undefined,
    createWorktree,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handleDefaultCwd is stable and read through the imperative handle
  }), [createWorktree, refreshWorktrees, allSessions, handleSelectSessionFromRail, handleStarterProject, selectedCwd]);

  // Open the OS native file browser at the explorer's current root. Disabled
  // briefly while a request is in flight so the button never looks dead
  // (same pattern as terminalOpening).
  const handleOpenInFileBrowser = useCallback(async () => {
    const targetCwd = selectedCwd ?? selectedCwdProp;
    if (!targetCwd || fileBrowserOpening) return;
    setFileBrowserOpening(true);
    const result = await openInFileBrowser(targetCwd);
    if (!result.ok) {
      window.alert(`${t("files.openInFileBrowserFailed")}: ${result.error ?? ""}`);
    }
    setTimeout(() => setFileBrowserOpening(false), 600);
  }, [selectedCwd, selectedCwdProp, fileBrowserOpening, t]);

  const recentProjects = useMemo(() => getRecentProjects(allSessions), [allSessions]);

  // Sessions of every worktree in the selected project are shown together
  const selectedProject = useMemo(() => projectFor(selectedCwd), [projectFor, selectedCwd]);

  // Per-project activity counts (running / unread) for the workspace selector.
  // Uses the same stable server key as the project list and filtering.
  const projectActivity = useMemo(
    () => getProjectActivity(allSessions, runningSessionIds, unreadSessionIds),
    [allSessions, runningSessionIds, unreadSessionIds],
  );

  // Any activity in a project other than the one currently selected — shown as
  // a dot on the (collapsed) selector button so it is visible without opening
  // the dropdown.
  const hasOtherWorkspaceActivity = useMemo(
    () => [...projectActivity.entries()].some(
      ([key, { running, unread }]) => key !== selectedProject?.key && (running > 0 || unread > 0),
    ),
    [projectActivity, selectedProject],
  );

  const filteredSessions = selectedProject
    ? sessionsForProject(allSessions, selectedProject.key)
    : allSessions;

  // Split by archive/favorite flag so each sidebar tab renders its own day
  // groups. A favorited session stays in the active list (the star is a mark,
  // not a move); the Favorites tab collects the project's starred sessions.
  // Archived ones stay in the Archive tab alone.
  const activeSessions = conversationsTab === "active"
    ? filteredSessions.filter((session) => !session.archived)
    : [];
  const favoriteSessions = conversationsTab === "favorites"
    ? filteredSessions.filter((session) => session.favorited && !session.archived)
    : [];
  const archivedSessions = conversationsTab === "archived"
    ? filteredSessions.filter((session) => session.archived)
    : [];
  const tabSessions = conversationsTab === "active"
    ? activeSessions
    : conversationsTab === "favorites" ? favoriteSessions : archivedSessions;

  // Remember every project that has been selected, including directories with
  // no session file yet. Without this, an empty project disappears as soon as
  // the user clicks elsewhere because getRecentProjects() is session-backed.
  // Deliberately append rather than promote: selecting a rail item must never
  // make the project icons reshuffle underneath the pointer.
  //
  // Projects deleted via the rail are excluded (deletedProjectKeysRef):
  // between the DELETE succeeding and the refreshed session list landing,
  // projectFor(selectedCwd) can still resolve to the deleted project from a
  // stale snapshot, and appending it here would re-persist a tile the user
  // just removed — the delete would look like a no-op. Clicking the tile
  // again clears the guard, so re-adding a directory still works.
  const deletedProjectKeysRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!selectedProject) return;
    if (deletedProjectKeysRef.current.has(selectedProject.key) || deletedProjectKeysRef.current.has(selectedProject.root)) return;
    setProjectRailHistory((previous) => {
      const index = previous.findIndex((project) => project.key === selectedProject.key);
      if (index === -1) return [...previous, selectedProject].slice(-30);
      if (previous[index].root === selectedProject.root) return previous;
      const next = [...previous];
      next[index] = selectedProject;
      return next;
    });
  }, [selectedProject]);

  // One shared list for the rail tiles and the workspace dropdown so the two
  // always render the same projects in the same order. Server-derived
  // projects own identity; the persisted rail history contributes ordering
  // and keeps remembered session-less directories visible.
  const railProjects = useMemo(
    () => mergeProjectLists(projectRailHistory, recentProjects, selectedProject),
    [projectRailHistory, recentProjects, selectedProject],
  );
  // The dropdown renders the same shared list as the rail, with an optional
  // text filter on the displayed root.
  const showProjectFilter = railProjects.length > 8;
  // Filter matches the display alias too, so a renamed project stays findable
  // by its new name (the root path still matches as before).
  const projectFilterText = projectFilter.trim().toLowerCase();
  const visibleProjects = projectFilterText
    ? railProjects.filter((project) => (
        project.root.toLowerCase().includes(projectFilterText)
        || (projectAliases[project.key] ?? "").toLowerCase().includes(projectFilterText)
      ))
    : railProjects;
  const handleDeleteProject = useCallback(async (project: ProjectSelection): Promise<ProjectDeleteOutcome> => {
    let res: Response;
    try {
      res = await fetch(`/api/sessions?projectRoot=${encodeURIComponent(project.root)}`, { method: "DELETE" });
    } catch {
      return { ok: false, reason: "failed" };
    }
    let payload: { ok?: boolean } | undefined;
    try {
      payload = (await res.json().catch(() => undefined)) as { ok?: boolean } | undefined;
    } catch {
      /* ignore */
    }
    if (!res.ok && res.status !== 404) {
      if (res.status === 409) return { ok: false, reason: "blocked-running" };
      // A payload with blocked-running should already be handled above; any
      // other non-2xx is a hard failure.
      if (payload?.ok) return { ok: true };
      return { ok: false, reason: "failed" };
    }

    // Determine whether the folder under the open tab/composer is the one being
    // deleted so we can relocate instead of leaving its icon as the selection.
    const active = selectedSessionId
      ? allSessions.find((session) => session.id === selectedSessionId)
      : undefined;
    const currentProjectKey = active
      ? workspaceKeyOf(active)
      : selectedProject?.key ?? null;

    // Not currently inside the deleted project: removing it from the persisted
    // rail history is enough — refresh and the tile disappears.
    if (currentProjectKey !== project.key) {
      setProjectRailHistory((previous) =>
        previous.filter((entry) => entry.key !== project.key && entry.root !== project.root),
      );
      await loadSessions(false, true);
      return { ok: true };
    }

    // The deleted project was the active one. Block the history-append effect
    // for this identity (key, displayed root, and the exact cwd under the open
    // composer — for worktree sessions that cwd differs from the project root)
    // before any state can change, so no stale render between now and the
    // refreshed session list can re-append the deleted tile.
    deletedProjectKeysRef.current.add(project.key);
    deletedProjectKeysRef.current.add(project.root);
    if (selectedCwd) deletedProjectKeysRef.current.add(selectedCwd);

    // Refresh first, then drop the rail-history entry and relocate in one
    // batch: once allSessions no longer lists the deleted project, the
    // selectedProject effect, rail merge, and (when nothing remains) the
    // auto-select effect all read post-deletion data and cannot resurrect it.
    await loadSessions(false, true);
    setProjectRailHistory((previous) =>
      previous.filter((entry) => entry.key !== project.key && entry.root !== project.root),
    );

    // Auto-jump to the first remaining project in rail order — the topmost
    // tile the user actually sees — falling back to session recency when the
    // rail has nothing else (or only the deleted entry) to offer.
    const nextRoot = railProjects.find(
      (candidate) => candidate.key !== project.key && candidate.root !== project.root,
    )?.root
      ?? getRecentProjects(
        allSessions.filter((session) => workspaceKeyOf(session) !== project.key),
      )[0]?.root
      ?? null;
    setSelectedCwd(nextRoot);
    onProjectDeleted?.(nextRoot);
    return { ok: true };
  }, [allSessions, selectedCwd, selectedSessionId, selectedProject, railProjects, onProjectDeleted, setProjectRailHistory, loadSessions]);

  const canCreateSession = Boolean(selectedCwd);
  const newSessionDisabled = !selectedCwd;
  const showWorktreeSwitcher = Boolean(
    worktreeState?.isGit
    && worktreeState.isTopLevel
    && selectedCwd
    && selectedProject?.key === worktreeState.projectKey
  );
  const worktreeGuide = selectedCwd
    && worktreeState
    && selectedProject?.key === worktreeState.projectKey
    && !showWorktreeSwitcher
    ? (worktreeState.isGit
        ? {
             label: t("sidebar.openRepoRoot"),
             title: t("sidebar.openRepoRootTitle"),
          }
        : {
             label: t("sidebar.gitRepoRootOnly"),
             title: t("sidebar.gitRepoRootOnlyTitle"),
          })
    : null;
  const worktreeLoading = Boolean(selectedCwd && worktreeLoadingCwd === selectedCwd);
  const inactiveWorktreeSelector = worktreeGuide
    ?? (worktreeLoading && !showWorktreeSwitcher
      ? {
           label: t("sidebar.worktrees"),
           title: t("sidebar.checkingWorktrees"),
        }
      : null);

  const sessionFamilies = listSessionFamilies(tabSessions);

  // What the bar above a fresh composer shows for this cwd: the project, its
  // worktrees at the top of a git checkout, and every project the rail knows.
  const newSessionContext = useMemo<NewSessionContext | null>(() => {
    if (!selectedCwd || !selectedProject) return null;
    const listed = showWorktreeSwitcher && worktreeState !== null;
    return {
      cwd: selectedCwd,
      project: { key: selectedProject.key, root: selectedProject.root },
      worktrees: listed
        ? worktreeState.worktrees.map(({ path, branch, isMain }) => ({ path, branch, isMain }))
        : null,
      currentWorktreePath: listed ? currentWorktreePath : null,
      projects: railProjects.map(({ key, root }) => ({ key, root })),
    };
  }, [selectedCwd, selectedProject, showWorktreeSwitcher, worktreeState, currentWorktreePath, railProjects]);
  const newSessionContextRef = useRef(newSessionContext);
  newSessionContextRef.current = newSessionContext;
  const newSessionContextSignature = newSessionContextKey(newSessionContext);
  useEffect(() => {
    onNewSessionContextChange?.(newSessionContextRef.current);
  }, [newSessionContextSignature, onNewSessionContextChange]);

  const sessionDayGroups = useMemo<SessionDayGroup[]>(
    () => groupFamiliesByDay(sessionFamilies),
    [sessionFamilies],
  );

  // Bulk expand/collapse for every day group of the current tab. Mirrors the
  // per-group toggle: while any group is collapsed the button offers
  // "expand all"; once everything is expanded it offers "collapse all".
  const anyDayGroupCollapsed = sessionDayGroups.some((group) => collapsedDayGroups.has(group.dateKey));
  const toggleAllDayGroups = useCallback(() => {
    setCollapsedDayGroups((prev) => {
      const next = new Set(prev);
      for (const group of sessionDayGroups) {
        if (anyDayGroupCollapsed) next.delete(group.dateKey);
        else next.add(group.dateKey);
      }
      return next;
    });
  }, [sessionDayGroups, anyDayGroupCollapsed]);

  // 首次使用（或清空存储后）默认折叠除“今天”以外的所有分组；
  // 一旦应用过一次就标记为已初始化，后续以用户显式选择为准，避免重新加载时覆盖。
  const seededRef = useRef(false);
  useEffect(() => {
    if (seededRef.current) return;
    if (hasCollapseBeenSeeded()) {
      seededRef.current = true;
      return;
    }
    if (sessionDayGroups.length === 0) return;
    const toCollapse = new Set<string>();
    for (const group of sessionDayGroups) {
      if (calendarDaysAgo(group.latestModified) !== 0) toCollapse.add(group.dateKey);
    }
    if (toCollapse.size === 0) {
      markCollapseSeeded();
      seededRef.current = true;
      return;
    }
    setCollapsedDayGroups(toCollapse);
    markCollapseSeeded();
    seededRef.current = true;
  }, [sessionDayGroups]);

  const [scrollTargetSessionId, setScrollTargetSessionId] = useState<string | null>(null);
  const conversationsListRef = useRef<HTMLDivElement>(null);
  // Jumping to a session from the project-rail tooltip: expand the day group
  // holding it (if collapsed), then scroll its row to the top of the visible
  // list so the selected record is always in view.
  useEffect(() => {
    if (!scrollTargetSessionId) return;
    const group = sessionDayGroups.find((g) =>
      g.families.some((f) => [f.root.id, ...f.subagents.map((s) => s.id)].includes(scrollTargetSessionId)),
    );
    if (group && collapsedDayGroups.has(group.dateKey)) {
      setCollapsedDayGroups((prev) => {
        const next = new Set(prev);
        next.delete(group.dateKey);
        return next;
      });
      return; // re-run after the group renders expanded
    }
    const raf = requestAnimationFrame(() => {
      const row = conversationsListRef.current?.querySelector(`[data-session-id="${scrollTargetSessionId}"]`);
      row?.scrollIntoView({ block: "start" });
      setScrollTargetSessionId(null);
    });
    return () => cancelAnimationFrame(raf);
  }, [scrollTargetSessionId, sessionDayGroups, collapsedDayGroups]);

  // 导入留存下来的会话 (.jsonl):上传后服务端落盘到 pi 的会话目录,
  // 列表刷新后它就像本机新建的一样出现。失败的原因在 toast 里说明。
  const sessionImportInputRef = useRef<HTMLInputElement | null>(null);
  const [importingSession, setImportingSession] = useState(false);
  // 导入成功后新行闪两下:等到行的分组展开、行真的渲染出来再闪(最多等
  // 20 帧),动画结束自己把类摘掉。类加在 DOM 上,React 的行重渲染不写
  // className,这个类不会被打掉。
  const flashImportedRow = useCallback((id: string) => {
    let tries = 0;
    const tick = () => {
      const row = conversationsListRef.current?.querySelector(`[data-session-id="${id}"]`);
      if (!row && ++tries < 20) {
        requestAnimationFrame(tick);
        return;
      }
      if (!row) return;
      row.classList.add("session-row-flash");
      row.addEventListener("animationend", () => row.classList.remove("session-row-flash"), { once: true });
    };
    requestAnimationFrame(tick);
  }, []);
  const handleImportSessionFile = useCallback(async (file: File) => {
    setImportingSession(true);
    try {
      const form = new FormData();
      form.append("file", file);
      // 会话归到当前选中的项目:列表按项目过滤,不重定向的话,从别的
      // 项目(或别的机器)导进来的行根本不会出现在这张列表里。
      const targetCwd = selectedCwd ?? selectedCwdProp;
      if (targetCwd) form.append("cwd", targetCwd);
      const res = await fetch("/api/sessions/import", { method: "POST", body: form });
      if (!res.ok) {
        const data = await res.json().catch(() => null) as { error?: string } | null;
        showToast(t("sidebar.importFailed", { error: data?.error || `HTTP ${res.status}` }));
        return;
      }
      const row = await res.json() as { id: string; cwd: string; projectRoot?: string; projectKey?: string };
      showToast(t("sidebar.importDone"), [], undefined, t("sidebar.importedTo", {
        project: projectDisplayName(row.projectRoot ?? row.cwd, row.projectKey ? projectAliases[row.projectKey] : undefined),
      }));
      // 新会话在活动列表里:收藏/归档视图看不见,切回去再定位。
      setConversationsTab((tab) => (tab === "active" ? tab : "active"));
      await loadSessions(false, true);
      setScrollTargetSessionId(row.id);
      flashImportedRow(row.id);
    } catch (error) {
      showToast(t("sidebar.importFailed", { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      setImportingSession(false);
    }
  }, [loadSessions, showToast, t, flashImportedRow, selectedCwd, selectedCwdProp, projectAliases]);

  return (
    <div ref={railResizer.panelRef} className="project-sidebar-shell" style={{ display: "flex", height: "100%", overflow: "hidden", position: "relative" }}>
      {customPathOpen && (
        <DirectoryPicker
          initialPath={customPathValue}
          busy={customPathValidating}
          error={customPathError}
          onCancel={() => {
            // The composer's "Open another project…" puts focus back on its
            // control: the picker took it and leaves nothing behind.
            const opener = folderReturnFocusRef.current;
            folderPickRef.current = null;
            folderReturnFocusRef.current = null;
            setCustomPathOpen(false);
            setCustomPathError(null);
            if (opener?.isConnected) opener.focus();
          }}
          onSelect={(path) => void commitCustomPath(path)}
        />
      )}
      <ProjectRail
        projects={railProjects}
        selectedProjectKey={selectedProject?.key ?? null}
        selectedSessionId={selectedSessionId}
        activity={projectActivity}
        allSessions={allSessions}
        runningSessionIds={runningSessionIds}
        runningSessionDetails={runningSessionDetails}
        unreadSessionIds={unreadSessionIds}
        onSelect={selectProject}
        onSelectSession={handleSelectSessionFromRail}
        onAddProject={handleCustomPathClick}
        onAddDroppedFolders={handleDroppedProjectFolders}
        folderDropNotice={folderDropNotice}
        onDismissFolderDropNotice={() => setFolderDropNotice(false)}
        onReorder={(keys) => {
          const byKey = new Map(railProjects.map((project) => [project.key, project]));
          setProjectRailHistory(keys.flatMap((key) => {
            const project = byKey.get(key);
            return project ? [project] : [];
          }));
        }}
        onDeleteProject={handleDeleteProject}
        projectAliases={projectAliases}
        onRenameProject={handleRenameProject}
        onOpenAllTodos={onOpenTodos ? () => onOpenTodos(null) : undefined}
        onOpenTodos={onOpenTodos ? (project) => onOpenTodos({ key: project.key, name: projectDisplayName(project.root, projectAliases[project.key]), root: project.root }) : undefined}
      />
      <div
        {...railResizer.separatorProps}
        className={`panel-resize-handle project-rail-resize-handle${railResizer.isResizing ? " is-resizing" : ""}`}
        data-resize-handle="project-rail"
        title={`${t("layout.resizeProjectRail")}: ${t("layout.resizeHint")}`}
      />
      <div
        ref={filesResizer.panelRef}
        style={{
          display: "flex",
          flexDirection: "column",
          flex: 1,
          minWidth: 0,
          overflow: "hidden",
          "--sidebar-files-height": `${filesResizer.width}px`,
        } as CSSProperties}
      >
      {/* Workspace module */}
      <div ref={workspaceSectionRef} className="sidebar-workspace-section">
        <div className="sidebar-brand-row">
          <PiWebTitle projectName={selectedProject ? projectDisplayName(selectedProject.root, projectAliases[selectedProject.key]) : null} />
          <span className="sidebar-module-kicker">{t("sidebar.workspace")}</span>
          {onOpenTodos && selectedProject && (
            <button
              type="button"
              className="sidebar-todos-btn"
              onClick={() => onOpenTodos({ key: selectedProject.key, name: projectDisplayName(selectedProject.root, projectAliases[selectedProject.key]), root: selectedProject.root })}
              title={t("todos.projectTodos", { name: projectDisplayName(selectedProject.root, projectAliases[selectedProject.key]) })}
              aria-label={t("todos.projectTodos", { name: projectDisplayName(selectedProject.root, projectAliases[selectedProject.key]) })}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h15A1.5 1.5 0 0 1 21 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" /><path d="m8 12 2.5 2.5L16 9" /></svg>
            </button>
          )}
        </div>

        {/* CWD picker */}
        <div ref={dropdownRef} style={{ position: "relative" }}>
          <button
            onClick={() => setDropdownOpen((v) => !v)}
            title={selectedProject?.root ?? selectedCwd ?? ""}
            onMouseEnter={(e) => {
              e.currentTarget.style.borderColor = "var(--text-dim)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.borderColor = selectedCwd ? "var(--border)" : "rgba(37,99,235,0.4)";
            }}
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              padding: "6px 10px",
              background: selectedCwd ? "var(--bg-hover)" : "rgba(37,99,235,0.06)",
              border: selectedCwd ? "1px solid var(--border)" : "1px solid rgba(37,99,235,0.4)",
              borderRadius: 7,
              cursor: "pointer",
              fontSize: 12,
              color: "var(--text)",
              textAlign: "left",
              transition: "border-color 0.15s, background 0.15s",
            }}
          >
            {selectedCwd ? (
              <PathLabel
                text={displayCwd(selectedProject?.root ?? selectedCwd, homeDir)}
                style={{
                  flex: 1,
                  fontFamily: "var(--font-mono)",
                  fontSize: 11,
                  color: "var(--text)",
                }}
              />
            ) : (
              <span
                style={{
                  flex: 1,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  fontFamily: "var(--font-mono)",
                  fontSize: 11,
                  color: "var(--text-dim)",
                }}
              >
                 {initialSessionId && !restoredRef.current ? "" : t("sidebar.selectProject")}
              </span>
            )}
            {hasOtherWorkspaceActivity && (
              <span
                title={t("sidebar.newActivity")}
                aria-label={t("sidebar.newActivity")}
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  flexShrink: 0,
                  marginLeft: 6,
                  background: "var(--accent)",
                }}
              />
            )}
          </button>

          <AnimatedDropdown
            open={dropdownOpen}
            style={{
              position: "absolute",
              top: "calc(100% + 4px)",
              left: 0,
              right: 0,
              zIndex: 100,
              background: "var(--bg)",
              border: "1px solid var(--border)",
              borderRadius: 8,
              boxShadow: "0 6px 20px rgba(0,0,0,0.10)",
              overflow: "hidden",
            }}
          >
              {showProjectFilter && (
                <div style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)" }}>
                  <input
                    value={projectFilter}
                    onChange={(e) => setProjectFilter(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        setProjectFilter("");
                        setDropdownOpen(false);
                      }
                    }}
                     placeholder={t("sidebar.filterProjects")}
                    autoFocus
                    style={{
                      width: "100%",
                      fontSize: 11,
                      fontFamily: "var(--font-mono)",
                      padding: "5px 8px",
                      border: "1px solid var(--border)",
                      borderRadius: 5,
                      outline: "none",
                      background: "var(--bg)",
                      color: "var(--text)",
                      boxSizing: "border-box",
                    }}
                  />
                </div>
              )}
              <div style={{ maxHeight: "min(50vh, 380px)", overflowY: "auto" }}>
                {visibleProjects.map((project) => (
                  <button
                    key={project.key}
                    onClick={() => {
                      selectProject(project);
                    }}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 7,
                      width: "100%",
                      padding: "8px 10px",
                      background: "var(--bg)",
                      border: "none",
                      borderBottom: "1px solid var(--border)",
                      color: project.key === selectedProject?.key ? "var(--text)" : "var(--text-muted)",
                      cursor: "pointer",
                      textAlign: "left",
                      fontSize: 11,
                      fontFamily: "var(--font-mono)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    title={project.root}
                  >
                    {project.key === selectedProject?.key && (
                      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                        <polyline points="1.5 5 4 7.5 8.5 2.5" />
                      </svg>
                    )}
                    {project.key !== selectedProject?.key && <span style={{ width: 10, flexShrink: 0 }} />}
                    {/* Renamed projects show their alias in place of the path;
                    unchanged projects keep the full display path. */}
                    <PathLabel
                      text={projectAliases[project.key]?.trim() || displayCwd(project.root, homeDir)}
                      style={{ flex: 1, fontWeight: projectAliases[project.key]?.trim() ? 600 : undefined }}
                    />
                    {showProjectActivity(projectActivity.get(project.key), t)}
                  </button>
                ))}
                {visibleProjects.length === 0 && projectFilter.trim() && (
                   <div style={{ padding: "8px 10px", fontSize: 11, color: "var(--text-dim)" }}>{t("sidebar.noMatchingProjects")}</div>
                )}
              </div>

              {/* Default cwd shortcut */}
              {!customPathOpen && (
                <button
                  onClick={(e) => { e.stopPropagation(); handleDefaultCwd(); }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 7,
                    width: "100%",
                    padding: "8px 10px",
                    background: "none",
                    border: "none",
                    borderTop: visibleProjects.length > 0 ? "1px solid var(--border)" : "none",
                    color: "var(--text-muted)",
                    cursor: "pointer",
                    textAlign: "left",
                    fontSize: 11,
                  }}
                >
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                    <path d="M1 3A1 1 0 0 1 2 2H4L5 3.5H8.5a.5.5 0 0 1 .5.5v4a.5.5 0 0 1-.5.5h-7A.5.5 0 0 1 1 8V3Z" />
                  </svg>
                   <span>{t("sidebar.useDefaultDirectory")}</span>
                </button>
              )}

              {/* Custom path directory picker */}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  handleCustomPathClick();
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 7,
                  width: "100%",
                  padding: "8px 10px",
                  background: "none",
                  border: "none",
                  color: "var(--text-muted)",
                  cursor: "pointer",
                  textAlign: "left",
                  fontSize: 11,
                }}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" style={{ flexShrink: 0 }}>
                  <line x1="5" y1="1" x2="5" y2="9" />
                  <line x1="1" y1="5" x2="9" y2="5" />
                </svg>
                <span>{t("sidebar.customPath")}</span>
              </button>
          </AnimatedDropdown>
        </div>

        {sessionSearchOpen && (
          <input
            id="session-search-input"
            type="search"
            autoFocus
            value={sessionSearchQuery}
            maxLength={200}
            aria-label={t("sidebar.searchSessions")}
            placeholder={t("sidebar.searchSessions")}
            onChange={(event) => setSessionSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setSessionSearchQuery("");
              }
            }}
            className="mt-[6px] block h-[29px] w-full min-w-0 rounded-[7px] border border-border bg-bg px-[10px] text-xs text-text focus:outline-2 focus:outline-accent"
          />
        )}

        {/* Worktree switcher — shown only for git projects at a checkout top
            level (repo subdirs keep their own project identity, so switching
            from them would jump projects). Rendered whenever the selected cwd
            belongs to the loaded project (not just when forCwd matches), so
            switching between worktrees of one project keeps the row mounted
            instead of flickering while data refetches: all worktrees of a
            project share the same list anyway. */}
        {!sessionSearchOpen && showWorktreeSwitcher && worktreeState && (
          <WorktreeSwitcher
            worktreeState={worktreeState}
            currentWorktreePath={currentWorktreePath}
            homeDir={homeDir}
            onWorktreeChange={handleWorktreeSwitch}
            style={{ marginTop: 6 }}
          />
        )}
        {!sessionSearchOpen && inactiveWorktreeSelector && (
          <button
            type="button"
            aria-disabled="true"
            tabIndex={-1}
            title={inactiveWorktreeSelector.title}
            style={{
              width: "100%",
              height: 29,
              boxSizing: "border-box",
              marginTop: 6,
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "0 10px",
              border: "1px solid var(--border)",
              borderRadius: 7,
              background: "var(--bg-hover)",
              color: "var(--text-dim)",
              fontSize: 11,
              lineHeight: 1.35,
              whiteSpace: "nowrap",
              textAlign: "left",
              cursor: "default",
              opacity: 0.82,
            }}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
              <line x1="6" y1="3" x2="6" y2="15" />
              <circle cx="18" cy="6" r="3" />
              <circle cx="6" cy="18" r="3" />
              <path d="M18 9a9 9 0 0 1-9 9" />
            </svg>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{inactiveWorktreeSelector.label}</span>
          </button>
        )}
      </div>

      {/* Conversations module */}
      <div
        ref={conversationsSectionRef}
        className="sidebar-conversations-section"
        style={{
          flex: explorerResizable ? "1 1 0" : "1 1 auto",
          minHeight: SESSION_PANE_MIN_HEIGHT,
        }}
      >
      <div className="sidebar-section-heading">
        <ConversationsTabs
          tab={conversationsTab}
          onChange={setConversationsTab}
          activeCount={filteredSessions.filter((session) => !session.archived).length}
          favoriteCount={filteredSessions.filter((session) => session.favorited && !session.archived).length}
          archivedCount={filteredSessions.filter((session) => session.archived).length}
          t={t}
        />
        <div className="sidebar-section-actions">
          <button
            className="sidebar-new-session"
            onClick={handleNewSession}
            disabled={newSessionDisabled || conversationsTab === "archived"}
            title={canCreateSession ? t("sidebar.newSessionTitle", { path: selectedCwd ?? "" }) : t("sidebar.selectProject")}
            aria-label={t("sidebar.new")}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><line x1="6" y1="1" x2="6" y2="11" /><line x1="1" y1="6" x2="11" y2="6" /></svg>
          </button>
          <ToolbarIconButton
            onClick={toggleAllDayGroups}
            disabled={sessionDayGroups.length === 0}
            color="var(--text-dim)"
            title={t(anyDayGroupCollapsed ? "sidebar.expandAllGroups" : "sidebar.collapseAllGroups")}
          >
            {anyDayGroupCollapsed ? (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m7 6 5 5 5-5" /><path d="m7 13 5 5 5-5" /></svg>
            ) : (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m17 11-5-5-5 5" /><path d="m17 18-5-5-5 5" /></svg>
            )}
          </ToolbarIconButton>
          <ToolbarIconButton
            onClick={() => loadSessions(false, true)}
            title={t("sidebar.refresh")}
            skipHover={sessionRefreshDone}
            color={sessionRefreshDone ? "var(--success)" : "var(--text-dim)"}
            background={sessionRefreshDone ? "rgba(74,222,128,0.15)" : "none"}
          >
            {sessionRefreshDone ? <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--success)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg> : <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /></svg>}
          </ToolbarIconButton>
          <ToolbarIconButton
            onClick={() => sessionImportInputRef.current?.click()}
            disabled={importingSession}
            color="var(--text-dim)"
            title={t("sidebar.importSession")}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v11" /><path d="m7 9 5 5 5-5" /><path d="M4 20h16" /></svg>
          </ToolbarIconButton>
          <input
            ref={sessionImportInputRef}
            type="file"
            accept=".jsonl,application/octet-stream"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void handleImportSessionFile(file);
            }}
          />
          <ToolbarIconButton
            onClick={() => setSessionSearchOpen((open) => !open)}
            color={sessionSearchOpen ? "var(--accent)" : "var(--text-dim)"}
            background={sessionSearchOpen ? "rgba(37,99,235,0.12)" : "none"}
            title={t("sidebar.toggleSessionSearch")}
            ariaPressed={sessionSearchOpen}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
            </svg>
          </ToolbarIconButton>
        </div>
      </div>
      <div ref={conversationsListRef} className="sidebar-conversations-list" style={{ flex: "1 1 auto", overflowY: "auto", padding: "0", minHeight: 0 }}>
      <SessionSearch
        open={sessionSearchOpen}
        query={sessionSearchQuery}
        selectedSessionId={selectedSessionId}
        onSelectSession={handleSelectSessionFromList}
        onSelectSideChat={onSelectSideChat ?? ((session) => handleSelectSessionFromList(session))}
        sessions={allSessions}
        projectNames={projectAliases}
      >
        {loading && (
          <div style={{ padding: "16px 14px", color: "var(--text-muted)", fontSize: 12 }}>
            {t("sidebar.loading")}
          </div>
        )}
        {error && (
          <div style={{ padding: "12px 14px", color: "var(--danger)", fontSize: 12 }}>
            {error}
          </div>
        )}
        {!loading && !error && sessionFamilies.length === 0 && (
          <div style={{ padding: "16px 14px", color: "var(--text-muted)", fontSize: 12 }}>
            {conversationsTab === "archived"
              ? t("sidebar.noArchivedSessions")
              : conversationsTab === "favorites" ? t("sidebar.noFavoriteSessions") : t("sidebar.noSessions")}
          </div>
        )}
        {sessionDayGroups.map((group) => {
          const collapsed = collapsedDayGroups.has(group.dateKey);
          const labels = {
            today: t("sidebar.today"),
            daysAgo: (n: number) => t("sidebar.daysAgo", { count: n }),
          };
          const groupLabel = formatDayLabel(group.latestModified, locale, new Date(), labels);
          return (
            <SessionDayGroupSection
              key={group.dateKey}
              group={group}
              collapsed={collapsed}
              label={groupLabel}
              selectedSessionId={selectedSessionId}
              runningSessionIds={runningSessionIds}
              unreadSessionIds={unreadSessionIds}
              archivedView={conversationsTab === "archived"}
              allowBulkArchive={conversationsTab === "active"}
              onSelectSession={handleSelectSessionFromList}
              onRenamed={loadSessions}
              onArchivedChange={loadSessions}
              onSessionDeleted={(id) => {
                onSessionDeleted?.(id);
                loadSessions();
              }}
              onToggleCollapse={() => {
                setCollapsedDayGroups((prev) => {
                  const next = new Set(prev);
                  if (next.has(group.dateKey)) next.delete(group.dateKey);
                  else next.add(group.dateKey);
                  return next;
                });
              }}
              t={t}
            />
          );
        })}
      </SessionSearch>
      </div>
      </div>

      {/* Between the sessions and the files: drag, arrows, Home/End, Enter or
          a double-click to reset (useResizablePanel). */}
      {explorerResizable && (
        <div
          {...filesResizer.separatorProps}
          aria-controls="sidebar-explorer-section"
          className={`panel-resize-handle sidebar-files-resize-handle sidebar-explorer-resize-handle${filesResizer.isResizing ? " is-resizing" : ""}`}
          data-resize-handle="sidebar-files"
          title={`${t("sidebar.resizeFiles")}: ${t("sidebar.resizeFilesHint")}`}
        />
      )}

      {/* File Explorer section */}
      {(selectedCwdProp || selectedCwd) && (
        <div
          ref={explorerSectionRef}
          id="sidebar-explorer-section"
          className="sidebar-explorer-section"
          style={{
            display: "flex",
            flexDirection: "column",
            flex: explorerOpen ? "0 1 auto" : "0 0 auto",
            height: explorerOpen ? "var(--sidebar-files-height, 320px)" : undefined,
            minHeight: explorerOpen ? EXPLORER_PANE_MIN_HEIGHT : 0,
            overflow: "hidden",
          }}
        >
          <div className="sidebar-explorer-heading">
            <button
              className="sidebar-explorer-toggle"
              onClick={() => setExplorerOpen((open) => {
                const next = !open;
                saveExplorerOpen(next);
                return next;
              })}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                flex: 1,
                padding: "8px 10px",
                background: "none",
                border: "none",
                color: "var(--text-muted)",
                cursor: "pointer",
                fontSize: 11,
                fontWeight: 600,
                letterSpacing: "0.05em",
                textTransform: "uppercase",
                textAlign: "left",
              }}
            >
              <svg
                width="9" height="9" viewBox="0 0 10 10" fill="none"
                stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
                style={{ transform: explorerOpen ? "rotate(90deg)" : "none", transition: "transform 0.15s", flexShrink: 0 }}
              >
                <polyline points="3 2 7 5 3 8" />
              </svg>
              {t("files.explorer")}
            </button>
            <ToolbarIconButton
              onClick={() => { void openInFileManager(); }}
              disabled={fileManagerUnavailable}
              title={fileManagerUnavailable
                ? t(fileManager?.reason === "remote" ? "sidebar.openInExplorerRemoteOnly" : "sidebar.openInExplorerUnsupported")
                : fileManagerLabel}
              color="var(--text-dim)"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 8a2 2 0 0 1 2-2h3.4l1.9 1.9H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
              </svg>
            </ToolbarIconButton>
            {onOpenTerminal && (
              <ToolbarIconButton
                onClick={() => onOpenTerminal(selectedCwd ?? selectedCwdProp!)}
                title={t("terminal.openWorkspace")}
                color="var(--text-dim)"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" />
                </svg>
              </ToolbarIconButton>
            )}
            {explorerOpen && changesCount > 0 && (
              <ToolbarIconButton
                onClick={() => setChangesCollapsed((v) => !v)}
                title={t("sidebar.changedFiles", { count: changesCount })}
                ariaPressed={!changesCollapsed}
                color={changesCollapsed ? "var(--text-dim)" : "var(--accent)"}
                background={changesCollapsed ? "none" : "var(--bg-selected)"}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M3 12h6" />
                  <path d="M15 12h6" />
                </svg>
              </ToolbarIconButton>
            )}
            {explorerOpen && (
              <ToolbarIconButton
                onClick={() => {
                  setFileSearchOpen((open) => !open);
                }}
                title={t("sidebar.searchFiles")}
                ariaPressed={fileSearchOpen}
                color={fileSearchOpen ? "var(--accent)" : "var(--text-dim)"}
                background={fileSearchOpen ? "var(--bg-selected)" : "none"}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
                </svg>
              </ToolbarIconButton>
            )}
            {explorerOpen && (
              <ToolbarIconButton
                onClick={() => fileExplorerRef.current?.openUploadPicker()}
                disabled={explorerUploadBusy}
                title={t("sidebar.uploadFilesTitle")}
                color="var(--text-dim)"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <path d="m17 8-5-5-5 5" />
                  <path d="M12 3v12" />
                </svg>
              </ToolbarIconButton>
            )}
            {explorerOpen && (
              <ToolbarIconButton
                onClick={() => void handleOpenInFileBrowser()}
                disabled={fileBrowserOpening}
                title={t("sidebar.openNativeFileBrowser")}
                color="var(--text-dim)"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                </svg>
              </ToolbarIconButton>
            )}
            <ToolbarIconButton
              onClick={() => {
                if (onExplorerRefresh) onExplorerRefresh();
                else setExplorerKey((k) => k + 1);
                setExplorerRefreshDone(true);
                if (explorerRefreshTimerRef.current) clearTimeout(explorerRefreshTimerRef.current);
                explorerRefreshTimerRef.current = setTimeout(() => setExplorerRefreshDone(false), 2000);
              }}
              title={t("sidebar.refreshExplorer")}
              skipHover={explorerRefreshDone}
              color={explorerRefreshDone ? "var(--success)" : "var(--text-dim)"}
              background={explorerRefreshDone ? "rgba(74,222,128,0.18)" : "none"}
              marginRight={6}
            >
              {explorerRefreshDone ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--success)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                </svg>
              )}
            </ToolbarIconButton>
          </div>
          {fileManagerErrorMessage && (
            <div role="alert" style={{ display: "flex", alignItems: "flex-start", gap: 6, padding: "0 10px 6px", fontSize: 10, lineHeight: 1.35, color: "var(--danger)" }}>
              <span style={{ minWidth: 0, flex: 1, overflowWrap: "anywhere" }}>{fileManagerErrorMessage}</span>
              <DismissButton onClick={() => setFileManagerError(null)} title={t("files.dismissError")} />
            </div>
          )}
          {explorerOpen && (
            <div ref={explorerScrollRef} className="scrollbar-subtle" style={{ flex: 1, overflowY: "auto", overflowX: "hidden" }}>
              <FileExplorer
                ref={fileExplorerRef}
                cwd={selectedCwd ?? selectedCwdProp!}
                onOpenFile={onOpenFile ?? (() => {})}
                onFileMutation={onFileMutation}
                refreshKey={explorerKey}
                onAtMention={onAtMention}
                onAtMentions={onAtMentions}
                onUploadBusyChange={setExplorerUploadBusy}
                changesCollapsed={changesCollapsed}
                onChangesCountChange={setChangesCount}
                fileSearchOpen={fileSearchOpen}
                onFileSearchOpenChange={setFileSearchOpen}
              />
            </div>
          )}
        </div>
      )}
      </div>
      <SidebarToast toast={toast} onDismiss={() => setToast(null)} dismissLabel={t("sidebar.dismiss")} />
    </div>
  );
}

function ConversationsTabButton({
  isActive,
  onClick,
  label,
  count,
}: {
  isActive: boolean;
  onClick: () => void;
  label: string;
  count: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        padding: "2px 6px",
        border: "none",
        background: isActive ? "var(--bg-selected)" : "none",
        color: isActive ? "var(--text)" : "var(--text-dim)",
        cursor: "pointer",
        fontSize: 11,
        fontWeight: 600,
        fontFamily: "var(--font-mono)",
        borderRadius: 6,
        transition: "background 0.12s, color 0.12s",
        whiteSpace: "nowrap",
      }}
      onMouseEnter={(e) => {
        if (isActive) return;
        e.currentTarget.style.background = "var(--bg-hover)";
        e.currentTarget.style.color = "var(--text-muted)";
      }}
      onMouseLeave={(e) => {
        if (isActive) return;
        e.currentTarget.style.background = "none";
        e.currentTarget.style.color = "var(--text-dim)";
      }}
    >
      <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
        <span>{label}</span>
      </span>
      {count > 0 && (
        <span
          className="sidebar-section-count"
          style={{ minWidth: 15, height: 15, padding: "0 4px", fontSize: 9 }}
        >
          {count}
        </span>
      )}
    </button>
  );
}

/** Three-tab switcher (Conversations | Favorites | Archive) that replaces the
 *  single sidebar-section-title inside the conversations heading. */
function ConversationsTabs({
  tab,
  onChange,
  activeCount,
  favoriteCount,
  archivedCount,
  t,
}: {
  tab: "active" | "favorites" | "archived";
  onChange: (tab: "active" | "favorites" | "archived") => void;
  activeCount: number;
  favoriteCount: number;
  archivedCount: number;
  t: Translate;
}) {
  return (
    <div style={{
      display: "flex",
      alignItems: "center",
      gap: 2,
      minWidth: 0,
      padding: "2px",
      background: "var(--bg)",
      borderRadius: 8,
      border: "1px solid var(--border)",
      flexShrink: 1,
      overflow: "hidden",
    }}>
      <ConversationsTabButton
        isActive={tab === "active"}
        onClick={() => onChange("active")}
        label={t("sidebar.tabConversations")}
        count={activeCount}
      />
      <ConversationsTabButton
        isActive={tab === "favorites"}
        onClick={() => onChange("favorites")}
        label={t("sidebar.tabFavorites")}
        count={favoriteCount}
      />
      <ConversationsTabButton
        isActive={tab === "archived"}
        onClick={() => onChange("archived")}
        label={t("sidebar.tabArchive")}
        count={archivedCount}
      />
    </div>
  );
}

/** A persistent, compact workspace rail. It mirrors the dropdown's project
 * selection state while making cross-project activity visible at a glance.
 * Hovering a project tile surfaces a right-side floating card with the
 * project's running sessions, their git branch, and current model. */
/** Outcome reported back to the rail card after a project delete attempt. */
type ProjectDeleteOutcome =
  | { ok: true }
  | { ok: false; reason: "blocked-running" | "failed" };

function ProjectRail({
  projects,
  selectedProjectKey,
  selectedSessionId,
  activity,
  allSessions,
  runningSessionIds,
  runningSessionDetails,
  unreadSessionIds,
  onSelect,
  onSelectSession,
  onAddProject,
  onAddDroppedFolders,
  folderDropNotice,
  onDismissFolderDropNotice,
  onReorder,
  onDeleteProject,
  projectAliases,
  onRenameProject,
  onOpenAllTodos,
  onOpenTodos,
}: {
  projects: readonly ProjectSelection[];
  selectedProjectKey: string | null;
  /** Highlights the currently open session's card in the tooltip list. */
  selectedSessionId: string | null;
  activity: ReadonlyMap<string, { running: number; unread: number }>;
  allSessions: readonly SessionInfo[];
  runningSessionIds: ReadonlySet<string>;
  runningSessionDetails: readonly RunningRpcSessionDetail[];
  unreadSessionIds: ReadonlySet<string>;
  onSelect: (project: ProjectSelection) => void;
  /** Jump straight to a session from the tooltip card. */
  onSelectSession: (s: SessionInfo) => void;
  onAddProject: () => void;
  /** Handles OS folder drops on the rail; see handleDroppedProjectFolders. */
  onAddDroppedFolders: (dropped: DroppedFolderPaths) => void;
  /** True after a browser drop that recognized folders but could not resolve
   *  their absolute paths; renders an inline explanation beside the rail. */
  folderDropNotice: boolean;
  onDismissFolderDropNotice: () => void;
  onReorder: (keys: string[]) => void;
  onDeleteProject?: (project: ProjectSelection) => Promise<ProjectDeleteOutcome>;
  projectAliases: ProjectAliasMap;
  onRenameProject: (project: ProjectSelection, name: string) => void;
  /** The rail's global todo button below the tiles; absent when the shell cannot open todos. */
  onOpenAllTodos?: () => void;
  /** A tooltip's per-project todo button. */
  onOpenTodos?: (project: ProjectSelection) => void;
}) {
  const { t } = useI18n();
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ key: string; after: boolean } | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  // OS folder drags highlight the whole rail; a depth counter keeps the
  // highlight stable while the pointer crosses tile boundaries.
  const [folderDragActive, setFolderDragActive] = useState(false);
  // "More above / more below" overflow cues: the rail list hides its scrollbar,
  // so when projects exceed the visible height the clipped tiles are invisible.
  // These flags track whether content is scrolled out at either end.
  const listRef = useRef<HTMLDivElement | null>(null);
  const [railOverflow, setRailOverflow] = useState<{ up: boolean; down: boolean }>({ up: false, down: false });
  const measureRailOverflow = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    setRailOverflow({
      up: el.scrollTop > 1,
      down: el.scrollTop + el.clientHeight < el.scrollHeight - 1,
    });
  }, []);
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    measureRailOverflow();
    el.addEventListener("scroll", measureRailOverflow, { passive: true });
    // Re-measure when the rail's height or the tile count changes.
    const observer = new ResizeObserver(measureRailOverflow);
    observer.observe(el);
    const mutation = new MutationObserver(measureRailOverflow);
    mutation.observe(el, { childList: true });
    return () => {
      el.removeEventListener("scroll", measureRailOverflow);
      observer.disconnect();
      mutation.disconnect();
    };
  }, [measureRailOverflow, projects.length]);
  /** Clicking an overflow arrow nudges the hidden-scrollbar list by a few
   *  tiles; direction is -1 (up) or 1 (down). */
  const scrollRail = useCallback((direction: -1 | 1) => {
    listRef.current?.scrollBy({ top: direction * 129, behavior: "smooth" });
  }, []);
  const folderDragDepthRef = useRef(0);
  const resetFolderDrag = useCallback(() => {
    folderDragDepthRef.current = 0;
    setFolderDragActive(false);
  }, []);
  const handleFolderDragEnter = useCallback((event: React.DragEvent) => {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    folderDragDepthRef.current += 1;
    setFolderDragActive(true);
  }, []);
  const handleFolderDragOver = useCallback((event: React.DragEvent) => {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }, []);
  const handleFolderDragLeave = useCallback((event: React.DragEvent) => {
    if (!isFileDrag(event.dataTransfer)) return;
    folderDragDepthRef.current -= 1;
    if (folderDragDepthRef.current <= 0) resetFolderDrag();
  }, [resetFolderDrag]);
  const handleFolderDrop = useCallback((event: React.DragEvent) => {
    if (!isFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    resetFolderDrag();
    onAddDroppedFolders(collectDroppedFolders(event.dataTransfer));
  }, [onAddDroppedFolders, resetFolderDrag]);
  // The hovered tile element, captured in onMouseEnter so the tooltip has a
  // stable anchor regardless of ref-callback timing.
  const [hoveredEl, setHoveredEl] = useState<HTMLElement | null>(null);
  // The card stays open while the pointer is over the tile OR the card
  // itself. Leaving either schedules a short-delay close so the pointer can
  // cross the tile→card gap without the card blinking (each remount replays
  // the entrance slide, which reads as jitter).
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelScheduledClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);
  const openTooltip = useCallback((key: string, el: HTMLElement) => {
    cancelScheduledClose();
    setHoveredKey(key);
    setHoveredEl(el);
  }, [cancelScheduledClose]);
  const closeTooltip = useCallback(() => {
    cancelScheduledClose();
    setHoveredKey(null);
    setHoveredEl(null);
  }, [cancelScheduledClose]);
  const scheduleTooltipClose = useCallback(() => {
    cancelScheduledClose();
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setHoveredKey(null);
      setHoveredEl(null);
    }, PROJECT_RAIL_TOOLTIP_HIDE_DELAY_MS);
  }, [cancelScheduledClose]);
  useEffect(() => cancelScheduledClose, [cancelScheduledClose]);

  // Index running-session model/state snapshots by id for O(1) lookup.
  const detailById = useMemo(() => {
    const map = new Map<string, RunningRpcSessionDetail>();
    for (const detail of runningSessionDetails) map.set(detail.id, detail);
    return map;
  }, [runningSessionDetails]);

  return (
    <nav
      className={`project-rail${folderDragActive ? " is-folder-drag" : ""}`}
      aria-label={t("sidebar.selectProject")}
      title={folderDragActive ? t("sidebar.dropToAddProject") : undefined}
      onDragEnter={handleFolderDragEnter}
      onDragOver={handleFolderDragOver}
      onDragLeave={handleFolderDragLeave}
      onDrop={handleFolderDrop}
    >
      <div className="project-rail-mark" aria-hidden="true">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h4l1.7 2H18.5A1.5 1.5 0 0 1 20 7.5v11a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5z" />
        </svg>
      </div>
      <div className={`project-rail-list${railOverflow.up ? " is-overflow-top" : ""}${railOverflow.down ? " is-overflow-bottom" : ""}`} ref={listRef}>
        {projects.map((project) => {
          const active = project.key === selectedProjectKey;
          const state = activity.get(project.key);
          const name = projectDisplayName(project.root, projectAliases[project.key]);
          const isDragging = draggingKey === project.key;
          const showTooltip = hoveredKey === project.key && !isDragging && !dropTarget;
          return (
            <div
              key={project.key}
              className="project-rail-tile"
              onMouseEnter={(event) => openTooltip(project.key, event.currentTarget as HTMLElement)}
              onMouseLeave={scheduleTooltipClose}
            >
              <button
                type="button"
                className={`project-rail-item${active ? " is-active" : ""}${isDragging ? " is-dragging" : ""}${dropTarget?.key === project.key ? (dropTarget.after ? " is-drop-after" : " is-drop-before") : ""}`}
                draggable
                onDragStart={(event) => {
                  setDraggingKey(project.key);
                  setDropTarget(null);
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", project.key);
                }}
                onDragEnd={() => {
                  setDraggingKey(null);
                  setDropTarget(null);
                }}
                onDragOver={(event) => {
                  // External OS drags (folder drop to add) must fall through
                  // to the rail-level handlers instead of showing reorder
                  // insertion markers.
                  if (isFileDrag(event.dataTransfer)) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  const rect = event.currentTarget.getBoundingClientRect();
                  setDropTarget({ key: project.key, after: event.clientY > rect.top + rect.height / 2 });
                }}
                onDrop={(event) => {
                  if (isFileDrag(event.dataTransfer)) return;
                  event.preventDefault();
                  const sourceKey = event.dataTransfer.getData("text/plain") || draggingKey;
                  const after = dropTarget?.key === project.key ? dropTarget.after : false;
                  setDraggingKey(null);
                  setDropTarget(null);
                  if (!sourceKey || sourceKey === project.key) return;
                  const keys = projects.map((item) => item.key);
                  const sourceIndex = keys.indexOf(sourceKey);
                  const targetIndex = keys.indexOf(project.key);
                  if (sourceIndex < 0 || targetIndex < 0) return;
                  keys.splice(sourceIndex, 1);
                  const insertionIndex = (sourceIndex < targetIndex ? targetIndex - 1 : targetIndex) + (after ? 1 : 0);
                  keys.splice(insertionIndex, 0, sourceKey);
                  onReorder(keys);
                }}
                onClick={() => onSelect(project)}
                aria-label={project.root}
                aria-current={active ? "page" : undefined}
              >
                <span className="project-rail-monogram" aria-hidden="true">{name.slice(0, 2).toUpperCase()}</span>
                {state?.running ? <span className="project-rail-running" /> : null}
                {!state?.running && state?.unread ? <span className="project-rail-unread" /> : null}
              </button>
              {showTooltip ? (
                <ProjectRailTooltip
                  project={project}
                  allSessions={allSessions}
                  selectedSessionId={selectedSessionId}
                  runningSessionIds={runningSessionIds}
                  detailById={detailById}
                  unreadSessionIds={unreadSessionIds}
                  anchorEl={hoveredEl}
                  onSelectSession={onSelectSession}
                  onClose={closeTooltip}
                  onDeleteProject={onDeleteProject}
                  displayName={name}
                  onRenameProject={onRenameProject}
                  onOpenTodos={onOpenTodos}
                  onMouseEnter={cancelScheduledClose}
                  onMouseLeave={scheduleTooltipClose}
                />
              ) : null}
            </div>
          );
        })}
      </div>
      {railOverflow.up ? (
        <button
          type="button"
          className="project-rail-overflow is-top"
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => scrollRail(-1)}
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 15 12 9 18 15" /></svg>
        </button>
      ) : null}
      {railOverflow.down ? (
        <button
          type="button"
          className="project-rail-overflow is-bottom"
          tabIndex={-1}
          aria-hidden="true"
          onClick={() => scrollRail(1)}
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9" /></svg>
        </button>
      ) : null}
      <button type="button" className="project-rail-todos" onClick={() => onOpenAllTodos?.()} title={t("todos.openTodos")} aria-label={t("todos.openTodos")}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h15A1.5 1.5 0 0 1 21 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" />
          <path d="m8 12 2.5 2.5L16 9" />
        </svg>
      </button>
      <button type="button" className="project-rail-add" onClick={onAddProject} title={t("sidebar.selectProject")} aria-label={t("sidebar.selectProject")}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
      </button>
      {folderDragActive ? (
        // Prominent "ready to receive" state covering the whole rail. The
        // tiles dim behind it; pointer-events stay off so drag events keep
        // flowing to the nav handlers above.
        <div className="project-rail-drop-overlay" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h4l1.7 2H18.5A1.5 1.5 0 0 1 20 7.5v11a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5z" />
            <line x1="12" y1="10.5" x2="12" y2="15.5" />
            <line x1="9.5" y1="13" x2="14.5" y2="13" />
          </svg>
          <span className="project-rail-drop-text">{t("sidebar.dropToAddProject")}</span>
        </div>
      ) : null}
      {folderDropNotice ? (
        // Browser limitation notice: the drop carried folders but the browser
        // cannot turn them into absolute paths. Offer the manual picker
        // instead of having opened it automatically.
        <div className="project-rail-drop-notice" role="status">
          <span>{t("sidebar.dropPathUnavailable")}</span>
          <button
            type="button"
            className="project-rail-drop-notice-action"
            onClick={() => {
              onDismissFolderDropNotice();
              onAddProject();
            }}
          >
            {t("sidebar.selectProject")}
          </button>
        </div>
      ) : null}
    </nav>
  );
}

/** Right-side floating card for a project tile. Lists the project's running
 *  sessions (title + branch + model) and any sessions that finished in the
 *  background and are waiting for the user to check them (unread). Rendered
 *  through a portal at the document root with position:fixed so it escapes
 *  the rail's overflow:hidden ancestors and always stacks on top. `anchorEl`
 *  is the hovered tile element; the card measures it via useLayoutEffect and
 *  tracks it on scroll/resize. */
function ProjectRailTooltip({
  project,
  allSessions,
  selectedSessionId,
  runningSessionIds,
  detailById,
  unreadSessionIds,
  anchorEl,
  onSelectSession,
  onClose,
  onDeleteProject,
  displayName,
  onRenameProject,
  onOpenTodos,
  onMouseEnter,
  onMouseLeave,
}: {
  project: ProjectSelection;
  allSessions: readonly SessionInfo[];
  selectedSessionId: string | null;
  runningSessionIds: ReadonlySet<string>;
  detailById: Map<string, RunningRpcSessionDetail>;
  unreadSessionIds: ReadonlySet<string>;
  anchorEl: HTMLElement | null | undefined;
  /** Opens the clicked session (same as clicking its row in the tree). */
  onSelectSession: (s: SessionInfo) => void;
  /** Closes the tooltip immediately (after a card click). */
  onClose: () => void;
  onDeleteProject?: (project: ProjectSelection) => Promise<ProjectDeleteOutcome>;
  /** Alias-aware project name (matches the rail tile's monogram). */
  displayName: string;
  onRenameProject?: (project: ProjectSelection, name: string) => void;
  /** The tooltip's per-project todo button. */
  onOpenTodos?: (project: ProjectSelection) => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}) {
  const { t } = useI18n();
  const name = displayName;

  // Sessions that belong to this project (by stable workspace key) and are
  // currently running. allSessions already carries branch + cwd from the
  // server; detailById supplies the live in-memory model.
  const running = useMemo(() => {
    const list: Array<{ session: SessionInfo; detail: RunningRpcSessionDetail | undefined }> = [];
    for (const session of allSessions) {
      if (workspaceKeyOf(session) !== project.key) continue;
      if (!runningSessionIds.has(session.id)) continue;
      list.push({ session, detail: detailById.get(session.id) });
    }
    // Most recently active first.
    list.sort((a, b) => b.session.modified.localeCompare(a.session.modified));
    return list;
  }, [allSessions, project.key, runningSessionIds, detailById]);

  // Sessions that finished in the background and haven't been viewed yet
  // ("waiting for check"). allSessions carries branch + cwd; the model is no
  // longer in memory once idle, so we show a completed badge instead.
  const unread = useMemo(() => {
    const list: SessionInfo[] = [];
    for (const session of allSessions) {
      if (workspaceKeyOf(session) !== project.key) continue;
      if (!unreadSessionIds.has(session.id)) continue;
      list.push(session);
    }
    list.sort((a, b) => b.modified.localeCompare(a.modified));
    return list;
  }, [allSessions, project.key, unreadSessionIds]);

  // Two-step destructive delete of the whole project. `armed` swaps the footer
  // ``btn into an inline confirm; `busy` throttles the in-flight call; the
  // parent reports blocked-running/failed back so the card can surface it.
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<"blocked-running" | "failed" | null>(null);

  // Inline rename of the project's display name. `cancelledRef` guards the
  // blur handler so Escape (cancel) never commits a half-typed name; blur and
  // Enter both commit. Committing the folder's own name clears the alias so
  // the storage never holds a redundant entry.
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const renameCancelledRef = useRef(false);
  const startRename = useCallback(() => {
    renameCancelledRef.current = false;
    setRenameValue(name);
    setRenaming(true);
  }, [name]);
  const commitRename = useCallback(() => {
    if (!onRenameProject) return;
    const trimmed = renameValue.trim();
    onRenameProject(project, trimmed === projectFolderName(project.root) ? "" : trimmed);
    setRenaming(false);
  }, [onRenameProject, project, renameValue]);
  // Focus + select the whole name once the input mounts, matching the
  // session-row rename behavior.
  const focusRenameInput = useCallback((el: HTMLInputElement | null) => {
    el?.focus();
    el?.select();
  }, []);
  const busyCount = running.length;

  // Copy-to-clipboard feedback for the project path in the card head. `copied`
  // flips the copy button icon to a checkmark for a short window.
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (copyTimerRef.current) clearTimeout(copyTimerRef.current); }, []);
  const handleCopyPath = useCallback(() => {
    void copyText(project.root).then(() => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      setCopied(true);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1400);
    });
  }, [project.root]);
  const projectSessionsCount = useMemo(() => {
    let count = 0;
    for (const session of allSessions) {
      if (workspaceKeyOf(session) === project.key) count += 1;
    }
    return count;
  }, [allSessions, project.key]);

  // Measure the anchor tile and keep the fixed card aligned on scroll/resize.
  // useLayoutEffect so the rect is current before paint (no flicker).
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [cardSize, setCardSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  useLayoutEffect(() => {
    if (!anchorEl) return;
    const measure = () => {
      setAnchorRect(anchorEl.getBoundingClientRect());
      const el = cardRef.current;
      if (el) setCardSize({ w: el.offsetWidth, h: el.offsetHeight });
    };
    measure();
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [anchorEl]);

  // Position the fixed card to the right of the tile, vertically centered,
  // clamped on all four sides so it never overflows the viewport.
  const style: CSSProperties = useMemo(() => {
    if (!anchorRect) return { visibility: "hidden" as const };
    const gap = 10;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cardW = cardSize.w || 300;
    const cardH = cardSize.h || 0;
    // Horizontal: prefer to the right of the tile; if it would overflow the
    // right edge, fall back to the left of the tile; clamp the fallback too.
    let left = anchorRect.right + gap;
    if (left + cardW > vw - 8) {
      const leftSide = anchorRect.left - gap - cardW;
      left = leftSide >= 8 ? leftSide : Math.max(8, Math.min(left, vw - cardW - 8));
    }
    // Vertical: center on the tile, then clamp within the viewport.
    let top = anchorRect.top + anchorRect.height / 2 - cardH / 2;
    top = Math.max(8, Math.min(top, vh - cardH - 8));
    return { left, top };
  }, [anchorRect, cardSize]);

  return createPortal(
    <div
      className="project-rail-tooltip"
      role="tooltip"
      style={style}
      ref={cardRef}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="project-rail-tooltip-head">
        <div className="project-rail-tooltip-name-row">
          {renaming ? (
            <input
              ref={focusRenameInput}
              className="project-rail-tooltip-rename-input"
              value={renameValue}
              maxLength={80}
              spellCheck={false}
              autoComplete="off"
              aria-label={t("sidebar.renameProject")}
              onChange={(event) => setRenameValue(event.target.value)}
              onBlur={() => {
                if (renameCancelledRef.current) return;
                commitRename();
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitRename();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  renameCancelledRef.current = true;
                  setRenaming(false);
                }
              }}
            />
          ) : (
            <>
              <span className="project-rail-tooltip-name" title={name}>{name}</span>
              {onOpenTodos ? (
                <button
                  type="button"
                  className="project-rail-tooltip-rename-btn"
                  title={t("todos.projectTodos", { name })}
                  aria-label={t("todos.projectTodos", { name })}
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenTodos(project);
                    onClose();
                  }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h15A1.5 1.5 0 0 1 21 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" /><path d="m8 12 2.5 2.5L16 9" /></svg>
                </button>
              ) : null}
              {onRenameProject ? (
                <button
                  type="button"
                  className="project-rail-tooltip-rename-btn"
                  title={t("sidebar.renameProject")}
                  aria-label={t("sidebar.renameProject")}
                  onClick={(event) => {
                    event.stopPropagation();
                    startRename();
                  }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /></svg>
                </button>
              ) : null}
            </>
          )}
        </div>
        <div className="project-rail-tooltip-path-row">
          <span className="project-rail-tooltip-path">{displayCwd(project.root)}</span>
          <button
            type="button"
            className={`project-rail-tooltip-copy-btn${copied ? " is-copied" : ""}`}
            title={t("sidebar.copyProjectPath")}
            aria-label={t("sidebar.copyProjectPath")}
            onClick={(event) => {
              event.stopPropagation();
              handleCopyPath();
            }}
          >
            {copied ? (
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
            ) : (
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
            )}
          </button>
        </div>
      </div>
      {running.length > 0 ? (
        <div className="project-rail-tooltip-section">
          <div className="project-rail-tooltip-label">
            {t("sidebar.projectRunningCount", { count: running.length })}
          </div>
          <ul className="project-rail-tooltip-list">
            {running.map(({ session, detail }) => {
              const modelText = detail?.model ? `${detail.model.provider}/${detail.model.id}` : t("sidebar.modelUnknown");
              const sessionTitle = sessionDisplayName(session);
              return (
              <li
                key={session.id}
                className={`project-rail-tooltip-card is-clickable${session.id === selectedSessionId ? " is-selected" : ""}`}
                role="button"
                tabIndex={0}
                title={sessionTitle}
                onClick={() => {
                  onSelectSession(session);
                  onClose();
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelectSession(session);
                    onClose();
                  }
                }}
              >
                <span className={`project-rail-tooltip-dot${detail?.streaming ? " is-streaming" : detail?.compacting ? " is-compacting" : detail?.bashRunning ? " is-bash" : ""}`} aria-hidden="true" />
                <span className="project-rail-tooltip-card-body">
                  <span className="project-rail-tooltip-card-title" title={sessionTitle}>{sessionTitle}</span>
                  <span className="project-rail-tooltip-card-row">
                    <svg className="project-rail-tooltip-branch-icon" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="6" y1="3" x2="6" y2="15" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 9a9 9 0 0 1-9 9" /></svg>
                    <span className="project-rail-tooltip-branch-text" title={session.branch ?? ""}>{session.branch ?? t("sidebar.noBranch")}</span>
                  </span>
                  <span className="project-rail-tooltip-card-row project-rail-tooltip-card-meta">
                    {detail?.model ? modelText : <span className="project-rail-tooltip-muted">{modelText}</span>}
                  </span>
                </span>
              </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {unread.length > 0 ? (
        <div className="project-rail-tooltip-section">
          <div className="project-rail-tooltip-label">
            {t("sidebar.projectUnreadCount", { count: unread.length })}
          </div>
          <ul className="project-rail-tooltip-list">
            {unread.map((session) => {
              const sessionTitle = sessionDisplayName(session);
              return (
              <li
                key={session.id}
                className={`project-rail-tooltip-card is-clickable${session.id === selectedSessionId ? " is-selected" : ""}`}
                role="button"
                tabIndex={0}
                title={sessionTitle}
                onClick={() => {
                  onSelectSession(session);
                  onClose();
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelectSession(session);
                    onClose();
                  }
                }}
              >
                <span className="project-rail-tooltip-dot is-done" aria-hidden="true" />
                <span className="project-rail-tooltip-card-body">
                  <span className="project-rail-tooltip-card-title" title={sessionTitle}>{sessionTitle}</span>
                  <span className="project-rail-tooltip-card-row">
                    <svg className="project-rail-tooltip-branch-icon" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="6" y1="3" x2="6" y2="15" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 9a9 9 0 0 1-9 9" /></svg>
                    <span className="project-rail-tooltip-branch-text" title={session.branch ?? ""}>{session.branch ?? t("sidebar.noBranch")}</span>
                  </span>
                  <span className="project-rail-tooltip-card-row project-rail-tooltip-card-meta">
                    <span className="project-rail-tooltip-done">{t("sidebar.sessionCompleted")}</span>
                  </span>
                </span>
              </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {running.length === 0 && unread.length === 0 ? (
        <div className="project-rail-tooltip-section">
          <div className="project-rail-tooltip-empty">{t("sidebar.projectNotRunning")}</div>
        </div>
      ) : null}
      {onDeleteProject ? (
        <div className="project-rail-tooltip-delete">
          {!armed && !busy ? (
            busyCount > 0 ? (
              <button
                type="button"
                className="project-rail-tooltip-delete-btn is-disabled"
                disabled
                title={t("sidebar.deleteProjectRunningBlocked")}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
                {t("sidebar.deleteProject")}
              </button>
            ) : (
              <button
                type="button"
                className="project-rail-tooltip-delete-btn"
                onClick={() => {
                  setArmed(true);
                  setDeleteError(null);
                }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
                {t("sidebar.deleteProject")}
              </button>
            )
          ) : busy ? (
            <button type="button" className="project-rail-tooltip-delete-btn is-busy" disabled>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
              {t("sidebar.deleteProjectProgress")}
            </button>
          ) : (
            <div className="project-rail-tooltip-delete-confirm">
              <div className="project-rail-tooltip-delete-count">
                {t("sidebar.deleteProjectCount")}{" "}
                <span className="project-rail-tooltip-delete-count-num">
                  {t("sidebar.deleteProjectConfirm", { count: String(projectSessionsCount) })}
                </span>
              </div>
              {deleteError ? (
                <div className="project-rail-tooltip-delete-error">
                  {deleteError === "blocked-running"
                    ? t("sidebar.deleteProjectRunningBlocked")
                    : t("sidebar.deleteProjectError")}
                </div>
              ) : null}
              <div className="project-rail-tooltip-delete-actions">
                <button
                  type="button"
                  className="project-rail-tooltip-delete-btn is-danger"
                  onClick={async () => {
                    setBusy(true);
                    setDeleteError(null);
                    try {
                      const outcome = await onDeleteProject(project);
                      if (!outcome.ok) {
                        setDeleteError(outcome.reason);
                      }
                      setArmed(false);
                      setBusy(false);
                    } catch {
                      setDeleteError("failed");
                      setArmed(false);
                      setBusy(false);
                    }
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
                  {t("sidebar.deleteProjectConfirm", { count: String(projectSessionsCount) })}
                </button>
                <button
                  type="button"
                  className="project-rail-tooltip-delete-btn"
                  onClick={() => {
                    setArmed(false);
                    setDeleteError(null);
                  }}
                >
                  {t("sidebar.cancelRemove")}
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>,
    document.body,
  );
}


function SessionDayGroupSection({
  group,
  collapsed,
  label,
  selectedSessionId,
  runningSessionIds,
  unreadSessionIds,
  archivedView,
  allowBulkArchive = true,
  onSelectSession,
  onRenamed,
  onArchivedChange,
  onSessionDeleted,
  onToggleCollapse,
  t,
}: {
  group: SessionDayGroup;
  collapsed: boolean;
  label: string;
  selectedSessionId: string | null;
  runningSessionIds: Set<string>;
  unreadSessionIds: Set<string>;
  archivedView: boolean;
  /** False on the Favorites tab: bulk-archiving a starred set from there is
   *  a surprise; archiving is the Archive tab's job. */
  allowBulkArchive?: boolean;
  onSelectSession: (s: SessionInfo) => void;
  onRenamed?: () => void;
  onArchivedChange?: () => void;
  onSessionDeleted?: (id: string) => void;
  onToggleCollapse: () => void;
  t: Translate;
}) {
  const [bulkBusy, setBulkBusy] = useState(false);
  const [headerHovered, setHeaderHovered] = useState(false);
  // Root session ids of every family in this day group. Archiving the root is
  // enough — subagents are derived rows that follow their parent.
  const bulkIds = useMemo(
    () => group.families.map((family) => family.root.id),
    [group.families],
  );
  const handleBulkArchive = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (bulkBusy || bulkIds.length === 0) return;
    setBulkBusy(true);
    try {
      await Promise.all(
        bulkIds.map((id) =>
          fetch(`/api/sessions/${encodeURIComponent(id)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ archived: true }),
          }).catch(() => {}),
        ),
      );
      onArchivedChange?.();
    } finally {
      setBulkBusy(false);
    }
  }, [bulkBusy, bulkIds, onArchivedChange]);
  return (
    <div className="sidebar-session-day-group">
      <div
        className={`sidebar-session-day-header${collapsed ? " is-collapsed" : ""}`}
        onMouseEnter={() => setHeaderHovered(true)}
        onMouseLeave={() => setHeaderHovered(false)}
      >
        <button
          className="sidebar-session-day-header-toggle"
          onClick={onToggleCollapse}
          title={t(collapsed ? "sidebar.expandGroup" : "sidebar.collapseGroup")}
        >
          <svg
            className="sidebar-day-caret"
            width="9"
            height="9"
            viewBox="0 0 10 10"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ flexShrink: 0 }}
          >
            <polyline points="2 3.5 5 6.5 8 3.5" />
          </svg>
          <span className="sidebar-session-day-header-label">{label}</span>
          <span className="sidebar-session-day-count">{group.families.length}</span>
        </button>
        {/* Bulk archive for the whole day group. Shown only on the active
            Conversations tab, revealed on header hover (collapsed or expanded)
            so the label stays uncluttered otherwise. Kept visible mid-flight. */}
        {allowBulkArchive && !archivedView && (headerHovered || bulkBusy) && (
          <button
            onClick={handleBulkArchive}
            disabled={bulkBusy}
            title={t("sidebar.archiveAllTitle")}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: 22, height: 22, padding: 0, flexShrink: 0,
              background: "none", border: "1px solid var(--border)",
              borderRadius: 5, color: "var(--text-dim)",
              cursor: bulkBusy ? "default" : "pointer",
              fontSize: 10, opacity: bulkBusy ? 0.5 : 1,
              transition: "background 0.12s, color 0.12s, border-color 0.12s",
            }}
            onMouseEnter={(e) => {
              if (bulkBusy) return;
              e.currentTarget.style.background = "var(--bg-hover)";
              e.currentTarget.style.color = "var(--accent)";
              e.currentTarget.style.borderColor = "rgba(37,99,235,0.35)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = "none";
              e.currentTarget.style.color = "var(--text-dim)";
              e.currentTarget.style.borderColor = "var(--border)";
            }}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="21 8 21 21 3 21 3 8" />
              <rect x="1" y="3" width="22" height="5" rx="1" />
              <line x1="10" y1="12" x2="14" y2="12" />
            </svg>
          </button>
        )}
      </div>
      {!collapsed && group.families.map((family) => {
        const familySessions = [family.root, ...family.subagents];
        const displaySession = family.latestModified === family.root.modified
          ? family.root
          : { ...family.root, modified: family.latestModified };
        return (
          <SessionItem
            key={family.root.id}
            session={displaySession}
            isSelected={familySessions.some((session) => session.id === selectedSessionId)}
            isRunning={familySessions.some((session) => runningSessionIds.has(session.id))}
            isUnread={familySessions.some((session) => unreadSessionIds.has(session.id))}
            archivedView={archivedView}
            onClick={() => onSelectSession(family.root)}
            onRenamed={onRenamed}
            onArchivedChange={onArchivedChange}
            onDeleted={(id) => onSessionDeleted?.(id)}
          />
        );
      })}
    </div>
  );
}

function RunningSessionIndicator() {
  const { t } = useI18n();
  return (
    <span
      title={t("sidebar.agentRunning")}
      aria-label={t("sidebar.agentRunning")}
      style={{
        width: 14,
        height: 14,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        color: "var(--accent)",
      }}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ display: "block" }}>
        <g>
          <path
            d="M21 12a9 9 0 1 1-3.8-7.4"
            stroke="currentColor"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
          <animateTransform
            attributeName="transform"
            type="rotate"
            from="0 12 12"
            to="360 12 12"
            dur="0.9s"
            repeatCount="indefinite"
          />
        </g>
      </svg>
    </span>
  );
}

function UnreadSessionIndicator() {
  const { t } = useI18n();
  return (
    <span
      title={t("sidebar.newActivity")}
      aria-label={t("sidebar.newSessionActivity")}
      style={{
        width: 14,
        height: 14,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        color: "#0891b2",
      }}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true" style={{ display: "block" }}>
        <circle cx="7" cy="7" r="2.5" fill="currentColor" />
        <circle cx="7" cy="7" r="3" stroke="currentColor" strokeWidth="1.4" opacity="0.32">
          <animate attributeName="r" values="3;6;3" dur="1.6s" repeatCount="indefinite" />
          <animate attributeName="opacity" values="0.32;0;0.32" dur="1.6s" repeatCount="indefinite" />
        </circle>
      </svg>
    </span>
  );
}

/**
 * Compact per-project activity badges for the workspace selector dropdown items:
 * a spinning running icon + count and an unread dot + count. Renders nothing
 * when the project has no activity. Counts share the accent / unread colors of
 * the per-session indicators so the two stay visually consistent.
 */
function showProjectActivity(
  activity: { running: number; unread: number } | undefined,
  t: Translate,
): ReactNode {
  if (!activity || (activity.running === 0 && activity.unread === 0)) return null;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 5, flexShrink: 0, marginLeft: 6 }}>
      {activity.running > 0 && (
        <span
          title={t("sidebar.agentRunning")}
          aria-label={`${t("sidebar.agentRunning")} (${activity.running})`}
          style={{ display: "inline-flex", alignItems: "center", gap: 3, color: "var(--accent)", fontSize: 10, fontFamily: "var(--font-mono)" }}
        >
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ display: "block" }}>
            <g>
              <path d="M21 12a9 9 0 1 1-3.8-7.4" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" />
              <animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.9s" repeatCount="indefinite" />
            </g>
          </svg>
          {activity.running}
        </span>
      )}
      {activity.unread > 0 && (
        <span
          title={t("sidebar.newSessionActivity")}
          aria-label={`${t("sidebar.newSessionActivity")} (${activity.unread})`}
          style={{ display: "inline-flex", alignItems: "center", gap: 3, color: "#0891b2", fontSize: 10, fontFamily: "var(--font-mono)" }}
        >
          <span style={{ width: 6, height: 6, borderRadius: "50%", background: "currentColor", display: "inline-block" }} />
          {activity.unread}
        </span>
      )}
    </span>
  );
}

function SessionItem({
  session,
  isSelected,
  isRunning,
  isUnread,
  archivedView = false,
  onClick,
  onRenamed,
  onArchivedChange,
  onDeleted,
  depth = 0,
  hasChildren = false,
  collapsed = false,
  onToggleCollapse,
}: {
  session: SessionInfo;
  isSelected: boolean;
  isRunning?: boolean;
  isUnread?: boolean;
  archivedView?: boolean;
  onClick: () => void;
  onRenamed?: () => void;
  onArchivedChange?: () => void;
  onDeleted?: (id: string) => void;
  depth?: number;
  hasChildren?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const { locale, t } = useI18n();
  const [hovered, setHovered] = useState(false);
  const [hoveredEl, setHoveredEl] = useState<HTMLElement | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // Select the whole name once the rename input is mounted (startRename's
  // immediate setTimeout can fire before the input exists).
  useEffect(() => {
    if (renaming) {
      const id = requestAnimationFrame(() => inputRef.current?.select());
      return () => cancelAnimationFrame(id);
    }
  }, [renaming]);

  // A stored first message may be an SDK-expanded <skill> block; collapse it
  // back to the compact /skill:name args command the user typed before using
  // it as the auto-name fallback, mirroring MessageView's rendering.
  const displayFirstMessage = skillExpansionToCommand(session.firstMessage) ?? session.firstMessage;
  const title = sessionDisplayName(session);

  const startRename = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (session.transient) return;
    setRenameValue(session.name || displayFirstMessage.slice(0, 50) || session.id.slice(0, 12));
    setRenaming(true);
  }, [session.name, session.transient, displayFirstMessage, session.id]);

  const commitRename = useCallback(async () => {
    const name = renameValue.trim();
    setRenaming(false);
    // No-op when unchanged: the fallback title (first message / id) isn't a
    // real stored name, so don't persist it as one. (The rename input seeds
    // from the same collapsed displayFirstMessage, so an untouched rename of
    // a skill-invoked session stays a no-op instead of persisting raw XML.)
    if (renameValue === title || name === (session.name ?? "")) return;
    try {
      await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      onRenamed?.();
    } catch {
      // ignore
    }
  }, [renameValue, session.id, session.name, onRenamed, title]);

  const performDelete = useCallback(async () => {
    if (session.transient) return;
    setConfirmDelete(false);
    setDeleting(true);
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, { method: "DELETE" });
      // Drafts are kept in this browser's storage: they go with their sessions.
      if (res.ok) clearDraft(session.id);
      onDeleted?.(session.id);
    } catch {
      setDeleting(false);
    }
  }, [session.id, session.transient, onDeleted]);

  const handleDeleteClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.shiftKey) {
      void performDelete();
    } else {
      setConfirmDelete(true);
    }
  }, [performDelete]);

  const handleDeleteConfirm = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    void performDelete();
  }, [performDelete]);

  const handleDeleteCancel = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setConfirmDelete(false);
  }, []);

  const [archiving, setArchiving] = useState(false);
  const toggleArchive = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (session.transient) return;
    setArchiving(true);
    try {
      await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: !session.archived }),
      });
      onArchivedChange?.();
    } catch {
      // ignore
    } finally {
      setArchiving(false);
    }
  }, [session.id, session.transient, session.archived, onArchivedChange]);

  // 收藏 star: same sidecar PATCH as the archive toggle; onArchivedChange is
  // the shared "the session list changed, reload it" callback.
  const [favoriting, setFavoriting] = useState(false);
  const toggleFavorite = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (session.transient) return;
    setFavoriting(true);
    try {
      await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ favorited: !session.favorited }),
      });
      onArchivedChange?.();
    } catch {
      // ignore
    } finally {
      setFavoriting(false);
    }
  }, [session.id, session.transient, session.favorited, onArchivedChange]);

  const handleContextMenu = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const handled = dispatchSessionRowContextMenu({
      id: session.id,
      path: session.path,
      cwd: session.cwd,
      name: session.name,
      clientX: e.clientX,
      clientY: e.clientY,
      refresh: () => { onRenamed?.(); },
    });
    if (!handled) return;
    e.preventDefault();
    e.stopPropagation();
  }, [onRenamed, session.cwd, session.id, session.name, session.path]);

  // Fixed-height outer wrapper — content swaps in place so the list never reflows
  return (
    <div
      className="sidebar-session-record"
      onClick={confirmDelete || renaming ? undefined : onClick}
      onContextMenu={confirmDelete || renaming ? undefined : handleContextMenu}
      onMouseEnter={(e) => { setHovered(true); setHoveredEl(e.currentTarget); }}
      onMouseLeave={() => { setHovered(false); setHoveredEl(null); }}
      style={{
        height: SESSION_LIST_ITEM_HEIGHT,
        display: "flex",
        alignItems: "center",
        paddingLeft: depth > 0 ? depth * 12 + 18 : 18,
        paddingRight: 8,
        cursor: confirmDelete || renaming ? "default" : "pointer",
        background: confirmDelete
          ? "rgba(239,68,68,0.06)"
          : isSelected ? "color-mix(in srgb, var(--accent) 7%, transparent)" : hovered ? "var(--bg-hover)" : "transparent",
        transition: "background 0.1s",
        opacity: deleting ? 0.5 : 1,
        gap: 6,
        overflow: "hidden",
      }}
      data-selected={isSelected || undefined}
      data-session-id={session.id}
      data-confirming={confirmDelete || undefined}
    >
      {confirmDelete ? (
        /* ── Delete confirmation: same height, two flat buttons ── */
        <>
          <div style={{ flex: 1, minWidth: 0, fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {t("sidebar.deleteSession", { title: title.slice(0, 22) + (title.length > 22 ? "…" : "") })}
          </div>
          <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
            <button
              onClick={handleDeleteConfirm}
              style={{
                display: "flex", alignItems: "center", justifyContent: "center", gap: 4,
                height: 30, padding: "0 11px",
                background: "#ef4444", border: "none",
                borderRadius: 6, color: "#fff",
                cursor: "pointer", fontSize: 12, fontWeight: 600,
                whiteSpace: "nowrap",
              }}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                <path d="M10 11v6M14 11v6" />
                <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
              </svg>
              {t("sidebar.delete")}
            </button>
            <button
              onClick={handleDeleteCancel}
              style={{
                display: "flex", alignItems: "center", justifyContent: "center",
                height: 30, padding: "0 11px",
                background: "var(--bg)", border: "1px solid var(--border)",
                borderRadius: 6, color: "var(--text-muted)",
                cursor: "pointer", fontSize: 12, fontWeight: 500,
                whiteSpace: "nowrap",
              }}
            >
              {t("sidebar.cancel")}
            </button>
          </div>
        </>
      ) : renaming ? (
        /* ── Rename: input fills the same row ── */
        <input
          ref={inputRef}
          value={renameValue}
          onChange={(e) => setRenameValue(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitRename();
            if (e.key === "Escape") setRenaming(false);
          }}
          autoFocus
          style={{
            flex: 1,
            fontSize: 12,
            padding: "5px 8px",
            border: "1px solid var(--accent)",
            borderRadius: 5,
            outline: "none",
            background: "var(--bg)",
            color: "var(--text)",
            height: 30,
          }}
        />
      ) : (
        /* ── Normal view ── */
        <>
          {/* Subagent indicator for child sessions */}
          {depth > 0 && (
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
              <rect x="5" y="7" width="14" height="11" rx="2" />
              <path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" />
            </svg>
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 5,
                minWidth: 0,
                fontSize: 12.5,
                fontWeight: isSelected ? 600 : 400,
                lineHeight: 1.35,
                color: isSelected ? "var(--text)" : isUnread ? "var(--text)" : "var(--text-muted)",
                transition: "color 0.1s",
              }}
            >
              {/* Favorited star: persistent, so a starred session is findable
                  in the active list without opening the Favorites tab. */}
              {session.favorited && (
                <span title={t("sidebar.favorited")} style={{ display: "flex", flexShrink: 0 }}>
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="var(--warning)" stroke="var(--warning)" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
                    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                  </svg>
                </span>
              )}
              {session.transient ? (
                // No file yet: a link would open a session no other tab can load.
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
                  {title}
                </span>
              ) : (
                // A real link, so middle-click, Ctrl/Cmd-click and the browser's
                // own gestures open the session in another tab. A plain click (or
                // Enter) stays here and selects it as before; never `target`,
                // which would send plain clicks away too.
                <a
                  className="session-tree-main"
                  href={sessionDeepLink(session.id)}
                  style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0, color: "inherit", textDecoration: "none" }}
                  onClick={(e) => {
                    // The row's handler must not select it again, nor on a modified click.
                    e.stopPropagation();
                    if (!isPlainActivation(e)) return;
                    e.preventDefault();
                    onClick();
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.stopPropagation();
                    if (!isPlainActivation({ button: 0, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey, defaultPrevented: e.defaultPrevented })) return;
                    e.preventDefault();
                    onClick();
                  }}
                >
                  {title}
                </a>
              )}
            </div>
            <div style={{ marginTop: 3, display: "flex", alignItems: "center", gap: 0, color: "var(--text-dim)", fontSize: 10.5, fontFamily: "var(--font-mono)", minWidth: 0, letterSpacing: "0.01em" }}>
              {isRunning ? (
                <RunningSessionIndicator />
              ) : isUnread ? (
                <UnreadSessionIndicator />
              ) : (
                <span title={session.modified} style={{ flexShrink: 0 }}>{formatSessionTimestamp(session.modified, locale)}</span>
              )}
              <span style={{ margin: "0 6px", color: "var(--border)", flexShrink: 0 }} aria-hidden="true">·</span>
              <span style={{ flexShrink: 0 }}>{session.detailsPending ? "…" : t("sidebar.messagesCount", { count: session.messageCount })}</span>
              {session.isWorktree && session.branch && (
                <>
                  <span style={{ margin: "0 6px", color: "var(--border)", flexShrink: 0 }} aria-hidden="true">·</span>
                  <span
                    title={`Worktree: ${session.cwd}`}
                    style={{ display: "flex", alignItems: "center", gap: 3, color: "var(--accent)", minWidth: 0, overflow: "hidden", flexShrink: 1 }}
                  >
                    <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                      <line x1="6" y1="3" x2="6" y2="15" />
                      <circle cx="18" cy="6" r="3" />
                      <circle cx="6" cy="18" r="3" />
                      <path d="M18 9a9 9 0 0 1-9 9" />
                    </svg>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{session.branch}</span>
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Collapse toggle — always visible when has children */}
          {hasChildren && (
            <button
              onClick={(e) => { e.stopPropagation(); onToggleCollapse?.(); }}
              title={t(collapsed ? "sidebar.expandSubagents" : "sidebar.collapseSubagents")}
              style={{
                display: "flex", alignItems: "center", justifyContent: "center",
                width: 20, height: 20, padding: 0, flexShrink: 0,
                background: "none", border: "none",
                color: "var(--text-dim)", cursor: "pointer",
                transform: collapsed ? "rotate(-90deg)" : "none",
                transition: "transform 0.15s",
              }}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="2 3.5 5 6.5 8 3.5" />
              </svg>
            </button>
          )}

          {/* Action buttons — shown on hover */}
          {hovered && !session.transient && (
            <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
              {/* Favorite (收藏) star: filled amber while starred. */}
              <button
                onClick={toggleFavorite}
                title={t(session.favorited ? "sidebar.unfavoriteTitle" : "sidebar.favoriteTitle")}
                style={{
                  display: "flex", alignItems: "center", justifyContent: "center",
                  width: 32, height: 32, padding: 0,
                  background: "var(--bg-hover)", border: "1px solid var(--border)",
                  borderRadius: 7,
                  color: session.favorited ? "var(--warning)" : "var(--text-muted)",
                  cursor: "pointer", flexShrink: 0,
                  transition: "background 0.12s, color 0.12s, border-color 0.12s",
                  opacity: favoriting ? 0.5 : 1,
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = "var(--bg-selected)";
                  e.currentTarget.style.color = "var(--warning)";
                  e.currentTarget.style.borderColor = "rgba(251,191,36,0.4)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = "var(--bg-hover)";
                  e.currentTarget.style.color = session.favorited ? "var(--warning)" : "var(--text-muted)";
                  e.currentTarget.style.borderColor = "var(--border)";
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill={session.favorited ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                </svg>
              </button>
              <button
                onClick={startRename}
                title={t("sidebar.rename")}
                style={{
                  display: "flex", alignItems: "center", justifyContent: "center",
                  width: 32, height: 32, padding: 0,
                  background: "var(--bg-hover)", border: "1px solid var(--border)",
                  borderRadius: 7, color: "var(--text-muted)",
                  cursor: "pointer", flexShrink: 0,
                  transition: "background 0.12s, color 0.12s, border-color 0.12s",
                  opacity: archiving ? 0.5 : 1,
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = "var(--bg-selected)";
                  e.currentTarget.style.color = "var(--accent)";
                  e.currentTarget.style.borderColor = "rgba(37,99,235,0.35)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = "var(--bg-hover)";
                  e.currentTarget.style.color = "var(--text-muted)";
                  e.currentTarget.style.borderColor = "var(--border)";
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
                </svg>
              </button>
              {/* Archive (active tab) / Unarchive (archive tab) button */}
              <button
                onClick={toggleArchive}
                title={t(archivedView ? "sidebar.unarchiveTitle" : "sidebar.archiveTitle")}
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 32, height: 32, padding: 0,
                    background: "var(--bg-hover)", border: "1px solid var(--border)",
                    borderRadius: 7, color: "var(--text-muted)",
                    cursor: "pointer", flexShrink: 0,
                    transition: "background 0.12s, color 0.12s, border-color 0.12s",
                    opacity: archiving ? 0.5 : 1,
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = "var(--bg-selected)";
                    e.currentTarget.style.color = "var(--accent)";
                    e.currentTarget.style.borderColor = "rgba(37,99,235,0.35)";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = "var(--bg-hover)";
                    e.currentTarget.style.color = "var(--text-muted)";
                    e.currentTarget.style.borderColor = "var(--border)";
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    {archivedView ? (
                      <>
                        <polyline points="1 4 1 10 7 10" />
                        <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
                      </>
                    ) : (
                      <>
                        <polyline points="21 8 21 21 3 21 3 8" />
                        <rect x="1" y="3" width="22" height="5" rx="1" />
                        <line x1="10" y1="12" x2="14" y2="12" />
                      </>
                    )}
                  </svg>
                </button>
              <button
                onClick={handleDeleteClick}
                title={t("sidebar.deleteWithShiftClick")}
                style={{
                  display: "flex", alignItems: "center", justifyContent: "center",
                  width: 32, height: 32, padding: 0,
                  background: "var(--bg-hover)", border: "1px solid var(--border)",
                  borderRadius: 7, color: "var(--text-muted)",
                  cursor: "pointer", flexShrink: 0,
                  transition: "background 0.12s, color 0.12s, border-color 0.12s",
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = "rgba(239,68,68,0.08)";
                  e.currentTarget.style.color = "var(--danger)";
                  e.currentTarget.style.borderColor = "rgba(239,68,68,0.35)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = "var(--bg-hover)";
                  e.currentTarget.style.color = "var(--text-muted)";
                  e.currentTarget.style.borderColor = "var(--border)";
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="3 6 5 6 21 6" />
                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                  <path d="M10 11v6M14 11v6" />
                  <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                </svg>
              </button>
            </div>
          )}
        </>
      )}
      {!confirmDelete && !renaming && (
        <SessionTitleTooltip
          anchorEl={hoveredEl}
          open={hovered}
          title={title}
          messageCount={session.messageCount}
          timestamp={formatSessionTimestamp(session.modified, locale)}
          t={t}
        />
      )}
    </div>
  );
}
