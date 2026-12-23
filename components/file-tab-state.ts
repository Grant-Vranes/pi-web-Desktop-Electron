import type { FileLineRange } from "@/lib/file-links";
import type { FileViewerState } from "@/lib/file-viewer-state";
import { getFileName, normalizeFilePathSlashes, sameFilePath } from "../lib/file-paths";
import type { Tab } from "./TabBar";

export type FileTabMutation =
  | { kind: "rename" | "move"; sourcePath: string; destinationPath: string }
  | { kind: "delete"; sourcePath: string };

export interface FileWorkspaceState {
  tabs: Tab[];
  activeTabId: string | null;
  open: boolean;
}

// A parked workspace keeps the generation its tabs were live in: the viewer
// that unmounts after the switch reports under it, so its state lands in these
// tabs even when the workspace switched to has the same file open.
export interface ParkedFileWorkspace extends FileWorkspaceState {
  generation: number;
}

export function switchFileWorkspace(
  states: Map<string, ParkedFileWorkspace>,
  currentKey: string | null,
  nextKey: string,
  current: FileWorkspaceState,
  generation: number,
): FileWorkspaceState {
  if (currentKey === nextKey) return current;
  if (currentKey) states.set(currentKey, { ...current, generation });
  const parked = states.get(nextKey);
  if (!parked) return { tabs: [], activeTabId: null, open: false };
  // Live tabs are never parked: the map holds only the workspaces left.
  states.delete(nextKey);
  return { tabs: parked.tabs, activeTabId: parked.activeTabId, open: parked.open };
}

interface OpenFileTabInput {
  fileName: string;
  filePath: string;
  modeHint?: "diff";
  page?: number;
  lines?: FileLineRange;
  sourceSessionId?: string | null;
  tabId: string;
}

// A link to lines shows them in the source, whatever mode the tab was in.
function lineLinkViewerState(previous?: FileViewerState): FileViewerState {
  return {
    displayMode: "source",
    // An explicit wrap choice carries over; an unmade one stays unmade.
    wrapLines: previous?.wrapLines,
    scrollTop: 0,
    scrollLeft: 0,
  };
}

export function openFileTab(tabs: Tab[], input: OpenFileTabInput): Tab[] {
  const existing = tabs.find((tab) => tab.id === input.tabId);
  if (!existing) {
    return [...tabs, {
      id: input.tabId,
      label: input.fileName,
      filePath: input.filePath,
      sourceSessionId: input.sourceSessionId,
      initialDisplayMode: input.modeHint,
      page: input.page,
      lines: input.lines,
      viewerState: input.lines ? lineLinkViewerState() : input.modeHint ? {
        displayMode: input.modeHint,
        scrollTop: 0,
        scrollLeft: 0,
      } : undefined,
      viewerRevision: 0,
    }];
  }

  const sourceChanged = Boolean(
    input.sourceSessionId && existing.sourceSessionId !== input.sourceSessionId,
  );
  const sourceUnchanged = !sourceChanged;
  const pageChanged = existing.page !== input.page;
  // Every click on a line link goes to its lines again, even the same ones.
  if (sourceUnchanged && !input.modeHint && !pageChanged && !input.lines) return tabs;

  return tabs.map((tab) => {
    if (tab.id !== input.tabId) return tab;
    const next: Tab = { ...tab };
    let bumpRevision = false;
    if (sourceChanged) {
      next.sourceSessionId = input.sourceSessionId;
      bumpRevision = true;
    }
    if (pageChanged) {
      next.page = input.page;
      bumpRevision = true;
    }
    if (input.modeHint) {
      const previousState = tab.viewerState;
      const nextViewerState: FileViewerState = {
        ...(previousState ?? {}),
        displayMode: input.modeHint,
        // An explicit wrap choice carries over; an unmade one stays unmade so
        // the file's own kind still decides in the diff view too.
        wrapLines: previousState?.wrapLines,
        scrollTop: 0,
        scrollLeft: 0,
      };
      next.initialDisplayMode = input.modeHint;
      next.viewerState = nextViewerState;
      bumpRevision = true;
    }
    if (input.lines) {
      next.lines = input.lines;
      next.viewerState = lineLinkViewerState(tab.viewerState);
      bumpRevision = true;
    }
    if (input.lines) {
      next.lines = input.lines;
      next.viewerState = lineLinkViewerState(tab.viewerState);
      bumpRevision = true;
    }
    if (bumpRevision) next.viewerRevision = (tab.viewerRevision ?? 0) + 1;
    return next;
  });
}

function isWindowsFilePath(filePath: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(filePath) || /^[/\\]{2}[^/\\]/.test(filePath);
}

function trimTrailingSeparators(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath);
  if (normalized === "/" || /^[a-zA-Z]:\/$/.test(normalized)) return normalized;
  return normalized.replace(/\/+$/, "");
}

function getMutationSuffix(filePath: string, sourcePath: string): string | null {
  const normalizedPath = trimTrailingSeparators(filePath);
  const normalizedSource = trimTrailingSeparators(sourcePath);
  if (sameFilePath(normalizedPath, normalizedSource)) return "";

  const useWindowsRules = isWindowsFilePath(normalizedPath) || isWindowsFilePath(normalizedSource);
  const comparablePath = useWindowsRules ? normalizedPath.toLowerCase() : normalizedPath;
  const comparableSource = useWindowsRules ? normalizedSource.toLowerCase() : normalizedSource;
  const sourcePrefix = comparableSource.endsWith("/") ? comparableSource : `${comparableSource}/`;
  if (!comparablePath.startsWith(sourcePrefix)) return null;

  return normalizedPath.slice(normalizedSource.length).replace(/^\/+/, "");
}

function replaceMutationPrefix(filePath: string, sourcePath: string, destinationPath: string): string | null {
  const suffix = getMutationSuffix(filePath, sourcePath);
  if (suffix === null) return null;
  const destination = trimTrailingSeparators(destinationPath);
  return suffix ? `${destination}/${suffix}` : destinationPath;
}

export function applyFileTabMutation(tabs: Tab[], mutation: FileTabMutation): Tab[] {
  let changed = false;
  if (mutation.kind === "delete") {
    const next = tabs.filter((tab) => {
      const affected = getMutationSuffix(tab.filePath, mutation.sourcePath) !== null;
      changed ||= affected;
      return !affected;
    });
    return changed ? next : tabs;
  }

  const next = tabs.map((tab) => {
    const destination = replaceMutationPrefix(tab.filePath, mutation.sourcePath, mutation.destinationPath);
    if (destination === null) return tab;
    changed = true;
    return {
      ...tab,
      id: `file:${destination}`,
      filePath: destination,
      label: getFileName(destination),
    };
  });
  return changed ? next : tabs;
}

export function getNextActiveFileTabId(
  tabsBefore: Tab[],
  activeTabId: string | null,
  mutation: FileTabMutation,
): string | null {
  const nextTabs = applyFileTabMutation(tabsBefore, mutation);
  if (activeTabId === null) return null;

  const activeTab = tabsBefore.find((tab) => tab.id === activeTabId);
  if (activeTab && getMutationSuffix(activeTab.filePath, mutation.sourcePath) !== null) {
    if (mutation.kind !== "delete") {
      const destination = replaceMutationPrefix(
        activeTab.filePath,
        mutation.sourcePath,
        mutation.destinationPath,
      );
      return destination === null ? activeTabId : `file:${destination}`;
    }
    return nextTabs.at(-1)?.id ?? null;
  }

  return nextTabs.some((tab) => tab.id === activeTabId) ? activeTabId : nextTabs.at(-1)?.id ?? null;
}

export function saveParkedFileViewerState(
  states: Map<string, ParkedFileWorkspace>,
  generation: number,
  tabId: string,
  viewerRevision: number,
  viewerState: FileViewerState,
): void {
  for (const [key, workspace] of states) {
    if (workspace.generation !== generation) continue;
    states.set(key, { ...workspace, tabs: saveFileViewerState(workspace.tabs, tabId, viewerRevision, viewerState) });
    return;
  }
}

export const MAX_KEPT_FILE_TABS = 3;

export function updateKeptFileTabIds(
  currentIds: readonly string[],
  openTabs: readonly Tab[],
  activeTabId: string | null,
  maxKept = MAX_KEPT_FILE_TABS,
): string[] {
  const openIds = new Set(openTabs.map((tab) => tab.id));
  const next: string[] = [];
  if (activeTabId && openIds.has(activeTabId) && maxKept > 0) {
    next.push(activeTabId);
  }
  for (const id of currentIds) {
    if (next.length >= maxKept) break;
    if (openIds.has(id) && !next.includes(id)) {
      next.push(id);
    }
  }
  if (
    next.length === currentIds.length
    && next.every((id, index) => id === currentIds[index])
  ) {
    return currentIds as string[];
  }
  return next;
}

export function saveFileViewerState(
  tabs: Tab[],
  tabId: string,
  viewerRevision: number,
  viewerState: FileViewerState,
): Tab[] {
  const index = tabs.findIndex((tab) => tab.id === tabId);
  if (index === -1 || (tabs[index].viewerRevision ?? 0) !== viewerRevision) return tabs;

  const next = [...tabs];
  // The viewer went to the link's lines on mount; from here on its own scroll
  // is the place to come back to.
  const tab: Tab = { ...next[index], viewerState };
  delete tab.lines;
  next[index] = tab;
  return next;
}

/** Where `filePath` is after `from` moved to `to`: the entry itself, or anything below a moved folder. */
export function movedFilePath(filePath: string, from: string, to: string): string | null {
  if (filePath === from) return to;
  for (const separator of ["/", "\\"]) {
    const prefix = from.endsWith(separator) ? from : from + separator;
    if (filePath.startsWith(prefix)) return to + filePath.slice(from.length);
  }
  return null;
}

/** The explorer moved or renamed `from`: its open tabs follow, keeping their viewer state. */
export function retargetFileTabs(tabs: Tab[], from: string, to: string): Tab[] {
  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.kind) return tab;
    const filePath = movedFilePath(tab.filePath, from, to);
    if (filePath === null) return tab;
    changed = true;
    const label = filePath.split(/[\\/]/).at(-1) || tab.label;
    return { ...tab, id: `file:${filePath}`, filePath, label };
  });
  return changed ? next : tabs;
}

/** The explorer deleted `deleted`: tabs of it, or of anything below it, close. */
export function dropDeletedFileTabs(tabs: Tab[], deleted: string): Tab[] {
  const next = tabs.filter((tab) => tab.kind || movedFilePath(tab.filePath, deleted, deleted) === null);
  return next.length === tabs.length ? tabs : next;
}

/** A tab id after `from` moved to `to`, or the id unchanged. */
export function retargetFileTabId(tabId: string, from: string, to: string): string {
  if (!tabId.startsWith("file:")) return tabId;
  const filePath = movedFilePath(tabId.slice("file:".length), from, to);
  return filePath === null ? tabId : `file:${filePath}`;
}

// --- Per-project file tab persistence ---------------------------------------

const PROJECT_FILE_TABS_PREFIX = "pi-file-tabs:";

function sanitizeTabForStorage(tab: Tab): Tab {
  // Unsaved editor drafts can be large and are already persisted per session
  // draft; drop them from the per-project snapshot to keep storage light.
  const viewerState = tab.viewerState
    ? { ...tab.viewerState, draft: null }
    : undefined;
  return { ...tab, closing: false, viewerState };
}

export function saveProjectFileTabs(
  projectKey: string,
  tabs: Tab[],
  activeTabId: string | null,
): void {
  try {
    if (tabs.length === 0) {
      window.localStorage.removeItem(PROJECT_FILE_TABS_PREFIX + projectKey);
      return;
    }
    const payload = { tabs: tabs.map(sanitizeTabForStorage), activeTabId };
    window.localStorage.setItem(
      PROJECT_FILE_TABS_PREFIX + projectKey,
      JSON.stringify(payload),
    );
  } catch { /* storage is optional */ }
}

export function loadProjectFileTabs(
  projectKey: string,
): { tabs: Tab[]; activeTabId: string | null } | null {
  try {
    const raw = window.localStorage.getItem(PROJECT_FILE_TABS_PREFIX + projectKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { tabs?: Tab[]; activeTabId?: unknown };
    if (!Array.isArray(parsed.tabs)) return null;
    const tabs = parsed.tabs
      .filter((tab): tab is Tab =>
        Boolean(tab) && typeof tab.id === "string" && typeof tab.filePath === "string")
      .map((tab) => ({ ...tab, closing: false, viewerRevision: 0 }));
    const activeTabId = typeof parsed.activeTabId === "string"
      && tabs.some((tab) => tab.id === parsed.activeTabId)
      ? parsed.activeTabId
      : tabs[0]?.id ?? null;
    return { tabs, activeTabId };
  } catch {
    return null;
  }
}
