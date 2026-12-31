"use client";

import { forwardRef, useState, useCallback, useContext, useEffect, useLayoutEffect, useImperativeHandle, useMemo, useRef, createContext } from "react";
import { getFileIcon, FolderIcon } from "./FileIcons";
import { DismissButton } from "./DismissButton";
import { CopyIcon, DownloadIcon, FolderOpenIcon, FolderPlusIcon, MentionIcon, MentionPathIcon, MoreIcon, PencilIcon, TrashIcon } from "./SidebarIcons";
import { SidebarMenu, SidebarMenuQuestion, type SidebarMenuAnchor, type SidebarMenuItem, type SidebarMenuSelectEvent } from "./SidebarMenu";
import {
  encodeFilePathForApi,
  getFileDirectory,
  getFileName,
  getRelativeFilePath,
  joinFilePath,
  normalizeFilePathSlashes,
} from "@/lib/file-paths";
import type { GitFileStatus, GitFileStatusKind, GitStatusResponse } from "@/lib/git-types";
import type { FileIndexEntry } from "@/lib/file-fuzzy";
import {
  collectDroppedItems,
  type CollectedUpload,
  type DroppedItem,
  type UploadConflictStrategy,
  type UploadError,
  type UploadResponse,
} from "@/lib/file-upload-client";
import { buildSearchTree, firstShownFile, type SearchTreeNode } from "@/lib/search-tree";
import type { FileTreeHiddenReason } from "@/lib/file-tree-visibility";
import { createExpandedPathsMemory } from "@/lib/file-tree-expansion";
import { loadChangesViewMode, saveChangesViewMode, type ChangesViewMode } from "@/lib/sidebar-prefs";
import { useI18n } from "@/hooks/useI18n";
import { collectDroppedUploadEntries, type DroppedUploadEntry } from "@/lib/drop-collect";
import { openInFileBrowser } from "@/lib/file-browser";
import { canOpenInSoloMD, openInSoloMD } from "@/lib/solomd";
import type { FileTabMutation } from "./file-tab-state";
import type { Translate } from "@/lib/i18n/types";
import { errorMessage } from "@/lib/errors";
import { copyText } from "@/lib/clipboard";
import { buildAtMentionText } from "@/lib/file-fuzzy";
import { createFolder, deleteFileEntry, FILE_ENTRY_DRAG_MIME, fileEntryDragData, moveFileEntry } from "@/lib/file-manage-client";
import { droppedItems } from "@/hooks/useDragDrop";
/** Why a listed entry is normally left out; only listings with `hidden=1` report it. */
type HiddenReason = Exclude<FileTreeHiddenReason, "always">;

interface FileEntry {
  name: string;
  isDir: boolean;
  size: number;
  modified: string;
  /** Where a directory link leads when that is outside the browsable roots. */
  outsideLinkTarget?: string;
  /** That target contains the project or the home folder. */
  outsideLinkEncloses?: boolean;
  hidden?: HiddenReason;
}

interface FileNode {
  name: string;
  fullPath: string;
  isDir: boolean;
  size: number;
  children?: FileNode[];
  loaded?: boolean;
  outsideLinkTarget?: string;
  outsideLinkEncloses?: boolean;
  hidden?: HiddenReason;
}

interface Props {
  cwd: string;
  onOpenFile: (filePath: string, fileName: string, options?: OpenFileOptions) => void;
  refreshKey?: number;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onAtMentions?: (entries: Array<{ path: string; isDir: boolean }>) => void;
  onUploadBusyChange?: (busy: boolean) => void;
  changesCollapsed: boolean;
  onChangesCountChange?: (count: number) => void;
  fileSearchOpen?: boolean;
  onFileSearchOpenChange?: (open: boolean) => void;
  onFileMutation?: (mutation: FileTabMutation) => void;
  onEntryMoved?: (from: string, to: string) => void;
  onEntryDeleted?: (path: string) => void;
  /** Also list what Git ignores, dimmed (the explorer bar's switch). */
  showHidden?: boolean;
  /** Phone layout (the sidebar's `isMobile`): the menu a bottom sheet. */
  mobile?: boolean;
  /** Shows a notice in the sidebar's toast (the one session archive uses). */
  onToast?: (toast: FileExplorerToast) => void;
  /**
   * "Show in Finder" (Explorer, file manager) in a row's menu. Absent where
   * the server cannot raise a window for this browser. `reveal` resolves the
   * message of a failure, or null.
   */
  fileManager?: { label: string; reveal: (path: string) => Promise<string | null> } | null;
}

/** A notice for the sidebar's toast. */
export interface FileExplorerToast {
  message: string;
  actions?: { id: string; label: string; onClick: () => void }[];
  /** Stays until dismissed (failed uploads). */
  sticky?: boolean;
  /** Waits for an answer (an upload conflict's Replace or Skip): stays, and later notices wait behind it. */
  question?: boolean;
}

export interface FileExplorerHandle {
  /** Files, or one folder with its subfolders. */
  openUploadPicker: (kind?: "files" | "folder") => void;
  /** Starts naming a new folder at the top of the tree. */
  createFolder: () => void;
}

/** The explorer's create / rename / move / delete, shared with every row. */
interface FileManageApi {
  /** The row whose menu is open. */
  menuPath: string | null;
  /**
   * A row's ⋯ (beside the button) or right-click (at the pointer); the shared
   * sidebar menu. `change`: the row is a changed file's.
   */
  openMenu: (node: FileNode, anchor: SidebarMenuAnchor, opener: HTMLElement | null, change?: GitFileStatus) => void;
  /** Phone layout: ⋯ always shown and bigger, the menu a bottom sheet, no quick Mention. */
  mobile: boolean;
  renamingPath: string | null;
  creatingIn: string | null;
  startRename: (path: string) => void;
  startCreateFolder: (directory: string) => void;
  cancelEdit: () => void;
  submitRename: (node: FileNode, name: string) => void;
  submitCreateFolder: (directory: string, name: string) => void;
  draggingPath: string | null;
  startDrag: (path: string) => void;
  endDrag: () => void;
  /** Whether the dragged row may land in `directory` (not its own folder, not inside itself). */
  canDropInto: (directory: string) => boolean;
  moveInto: (directory: string) => void;
}

const FileManageContext = createContext<FileManageApi | null>(null);

export interface BuildFileMenuItemsOptions {
  node: Pick<FileNode, "name" | "fullPath" | "isDir">;
  cwd: string;
  t: Translate;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onCopyPath: (fullPath: string) => void;
  /** This and the ones below: left out, the item is too. */
  onDownload?: (node: Pick<FileNode, "name" | "fullPath">) => void;
  fileManager?: { label: string; reveal: (path: string) => Promise<string | null> } | null;
  onRevealFailure: (failure: string) => void;
  onRename?: (fullPath: string) => void;
  onNewFolder?: (fullPath: string) => void;
  onDelete?: (event: SidebarMenuSelectEvent) => void;
}

// The session rows' menu, with a file's actions: what is done to the entry
// first, then where it is and what it is called, Delete last in red.
export function buildFileMenuItems({
  node,
  cwd,
  t,
  onAtMention,
  onCopyPath,
  onDownload,
  fileManager,
  onRevealFailure,
  onRename,
  onNewFolder,
  onDelete,
}: BuildFileMenuItemsOptions): SidebarMenuItem[] {
  const items: SidebarMenuItem[] = [];
  if (onAtMention) {
    items.push({
      type: "item",
      id: "mention",
      label: t("files.insertPath"),
      icon: <MentionIcon size={14} />,
      onSelect: () => onAtMention(getRelativeFilePath(node.fullPath, cwd), node.isDir),
    });
  }
  items.push({
    type: "item",
    id: "copy-path",
    label: t("files.copyPath"),
    icon: <CopyIcon />,
    shortcut: "C",
    onSelect: () => onCopyPath(node.fullPath),
  });
  if (!node.isDir && onDownload) {
    items.push({
      type: "item",
      id: "download",
      label: t("files.downloadItem"),
      icon: <DownloadIcon />,
      onSelect: () => onDownload(node),
    });
  }
  if (fileManager) {
    items.push({
      type: "item",
      id: "reveal",
      label: fileManager.label,
      icon: <FolderOpenIcon />,
      onSelect: () => {
        void fileManager.reveal(node.fullPath).then((failure) => {
          if (failure) onRevealFailure(failure);
        });
      },
    });
  }
  const onNewFolderHere = node.isDir ? onNewFolder : undefined;
  if (onRename || onNewFolderHere) items.push({ type: "separator", id: "separator-edit" });
  if (onRename) {
    items.push({
      type: "item",
      id: "rename",
      label: t("files.rename"),
      icon: <PencilIcon />,
      shortcut: "R",
      onSelect: () => onRename(node.fullPath),
    });
  }
  if (onNewFolderHere) {
    items.push({
      type: "item",
      id: "new-folder",
      label: t("files.newFolder"),
      icon: <FolderPlusIcon />,
      shortcut: "N",
      onSelect: () => onNewFolderHere(node.fullPath),
    });
  }
  if (onDelete) {
    items.push({ type: "separator", id: "separator-delete" });
    items.push({
      type: "item",
      id: "delete",
      label: `${t("files.delete")}…`,
      icon: <TrashIcon />,
      shortcut: "D",
      danger: true,
      onSelect: onDelete,
    });
  }
  return items;
}

// A folder hovered this long during a drag opens, so a deep target is reachable.
const DRAG_EXPAND_DELAY_MS = 600;

function elementAnchor(element: HTMLElement): SidebarMenuAnchor {
  const rect = element.getBoundingClientRect();
  return { kind: "rect", rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }, align: "end" };
}

/** Where a right-click on a row opens its menu. */
function contextMenuAnchor(event: React.MouseEvent<HTMLElement>): SidebarMenuAnchor {
  // The keyboard's context-menu key reports no pointer position.
  return event.clientX === 0 && event.clientY === 0
    ? elementAnchor(event.currentTarget)
    : { kind: "point", x: event.clientX, y: event.clientY };
}

function isSameOrInside(target: string, ancestor: string): boolean {
  const a = normalizeFilePathSlashes(target);
  const b = normalizeFilePathSlashes(ancestor).replace(/\/$/, "");
  return a === b || a.startsWith(`${b}/`);
}

function InlineNameInput({
  initial,
  isDir,
  onSubmit,
  onCancel,
}: {
  initial: string;
  isDir: boolean;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef(false);
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    // The name without its extension, as Finder and VS Code select it.
    const dot = isDir ? -1 : initial.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial, isDir]);
  const finish = (submit: boolean) => {
    if (doneRef.current) return;
    doneRef.current = true;
    const name = inputRef.current?.value.trim() ?? "";
    if (submit && name && name !== initial) onSubmit(name);
    else onCancel();
  };
  return (
    <input
      ref={inputRef}
      defaultValue={initial}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") { event.preventDefault(); finish(true); }
        if (event.key === "Escape") { event.preventDefault(); finish(false); }
      }}
      onBlur={() => finish(true)}
      spellCheck={false}
      className="file-tree-rename"
    />
  );
}

/** The row a new folder is named in, at the top of its parent's entries. */
function NewFolderRow({ directory, depth }: { directory: string; depth: number }) {
  const manage = useContext(FileManageContext);
  if (!manage || manage.creatingIn !== directory) return null;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4, paddingLeft: 8 + depth * 14, paddingRight: 8, height: "var(--row-height-compact)" }}>
      <span style={{ width: 10, flexShrink: 0 }} />
      <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}><FolderIcon size={14} open={false} /></span>
      <InlineNameInput
        initial=""
        isDir
        onSubmit={(name) => manage.submitCreateFolder(directory, name)}
        onCancel={manage.cancelEdit}
      />
    </div>
  );
}

type UploadPhase = "idle" | "checking" | "uploading";

// Each folder's open directories for the page's life, so moving to another
// project and back (a session picked in another group) does not fold the tree.
const expandedPathsByCwd = createExpandedPathsMemory();

interface UploadSummary {
  uploaded: string[];
  skipped: string[];
  errors: UploadError[];
}

interface PendingConflict {
  entries: DroppedUploadEntry[];
  conflicts: string[];
  nonReplaceable: string[];
  targetDir: string;
}

const MAX_UPLOAD_FILE_BYTES = 25 * 1024 * 1024;
const MAX_UPLOAD_TOTAL_BYTES = 100 * 1024 * 1024;
const INTERNAL_FILE_DRAG_TYPE = "application/x-pi-web-file-path";
const INTERNAL_DIRECTORY_DRAG_TYPE = "application/x-pi-web-file-is-directory";

type ExplorerMutation = {
  type: "create-file" | "create-directory" | "rename" | "move" | "copy" | "delete";
  target: FileNode;
};
type ExplorerMutationType = ExplorerMutation["type"];
type MutationResponse = { sourcePath: string; destinationPath?: string; deleted: boolean };

class FileMutationServerError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}
class FileMutationRequestError extends Error {}

function sameFilePath(left: string, right: string): boolean {
  return normalizeFilePathSlashes(left).replace(/\/+$/, "") === normalizeFilePathSlashes(right).replace(/\/+$/, "");
}

function isPathWithin(candidate: string, parent: string): boolean {
  const normalizedCandidate = normalizeFilePathSlashes(candidate).replace(/\/+$/, "");
  const normalizedParent = normalizeFilePathSlashes(parent).replace(/\/+$/, "");
  return normalizedCandidate === normalizedParent || normalizedCandidate.startsWith(`${normalizedParent}/`);
}

async function requestFileMutation(
  targetPath: string,
  type: ExplorerMutationType,
  body: Record<string, string> = {},
): Promise<MutationResponse> {
  let response: Response;
  try {
    response = await fetch(`/api/files/${encodeFilePathForApi(targetPath)}?type=${type}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new FileMutationRequestError();
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new FileMutationRequestError();
  }
  if (!response.ok) {
    if (
      data
      && typeof data === "object"
      && "error" in data
      && typeof data.error === "string"
      && data.error.trim()
    ) {
      throw new FileMutationServerError(data.error, response.status);
    }
    throw new FileMutationRequestError();
  }
  if (
    !data
    || typeof data !== "object"
    || !("sourcePath" in data)
    || typeof data.sourcePath !== "string"
    || data.sourcePath.trim().length === 0
    || !("deleted" in data)
    || typeof data.deleted !== "boolean"
    || ((type === "rename" || type === "move" || type === "copy")
      && (!("destinationPath" in data)
        || typeof data.destinationPath !== "string"
        || data.destinationPath.trim().length === 0))
  ) {
    throw new FileMutationRequestError();
  }
  return data as MutationResponse;
}

async function responseError(res: Response, fallback: string): Promise<Error> {
  let message = `${fallback} (HTTP ${res.status})`;
  try {
    const data = await res.json() as { error?: string };
    if (data.error) message = data.error;
  } catch {
    // ignore non-JSON error bodies
  }
  return new Error(message);
}

async function fetchEntries(dirPath: string, showHidden = false): Promise<FileNode[]> {
  const encoded = encodeFilePathForApi(dirPath);
  const res = await fetch(`/api/files/${encoded}?type=list${showHidden ? "&hidden=1" : ""}`);
  if (!res.ok) throw await responseError(res, "Failed to load files");
  const data = await res.json() as { entries?: FileEntry[] };
  return (data.entries ?? []).map((e) => ({
    name: e.name,
    fullPath: joinFilePath(dirPath, e.name),
    isDir: e.isDir,
    size: e.size,
    children: e.isDir ? [] : undefined,
    loaded: !e.isDir,
    outsideLinkTarget: e.outsideLinkTarget,
    outsideLinkEncloses: e.outsideLinkEncloses,
    hidden: e.hidden,
  }));
}

/**
 * What a tree refresh does to a folder's listing: an open folder lists again,
 * a collapsed one forgets it and lists when next opened (a file dropped onto
 * its row). An open folder whose listing failed asks again too, as the network
 * may be back; one never listed has nothing to refresh.
 */
export function listingOnRefresh(folder: { open: boolean; loaded: boolean; loading: boolean; failed: boolean }): "list" | "forget" | null {
  if (folder.loaded) return folder.open ? "list" : "forget";
  return folder.open && folder.failed && !folder.loading ? "list" : null;
}

// Sends the target the operator was shown, so a link pointed elsewhere since
// the listing is refused instead of granting a directory nobody looked at.
async function allowOutsideLink(linkPath: string, target: string): Promise<void> {
  const res = await fetch(`/api/files/${encodeFilePathForApi(linkPath)}?type=allow-link`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target }),
  });
  if (!res.ok) throw await responseError(res, "Failed to allow the linked folder");
}

async function fetchGitStatus(cwd: string, signal: AbortSignal): Promise<GitStatusResponse> {
  const params = new URLSearchParams({ cwd });
  const res = await fetch(`/api/git/status?${params.toString()}`, { signal });
  if (!res.ok) throw new Error(`Failed to load Git status (HTTP ${res.status})`);
  return res.json() as Promise<GitStatusResponse>;
}

const GIT_STATUS_KEYS = {
  modified: "files.modified",
  added: "files.added",
  deleted: "files.deleted",
  renamed: "files.renamed",
  untracked: "files.untracked",
  conflict: "files.conflict",
} as const;

const GIT_STATUS_COLORS: Record<GitFileStatusKind, string> = {
  modified: "#d6a84b",
  added: "#4ade80",
  deleted: "#f87171",
  renamed: "#60a5fa",
  untracked: "#4ade80",
  conflict: "#f87171",
};

function GitStatusBadge({ status, t }: { status: GitFileStatus; t: Translate }) {
  return (
    <span
      title={t(GIT_STATUS_KEYS[status.status])}
      aria-label={t(GIT_STATUS_KEYS[status.status])}
      style={{
        width: 14,
        height: 14,
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: GIT_STATUS_COLORS[status.status],
        fontFamily: "var(--font-mono)",
        fontSize: 11,
        fontWeight: 600,
      }}
    >
      {status.code}
    </span>
  );
}

function uploadEntries(
  targetDirectory: string,
  entries: DroppedUploadEntry[],
  strategy: UploadConflictStrategy,
  onProgress: (progress: number) => void,
): Promise<{ status: number; data: UploadResponse }> {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    for (const entry of entries) {
      formData.append("files", entry.file, entry.file.name);
    }
    for (const entry of entries) {
      formData.append("paths", entry.relativePath);
    }

    const xhr = new XMLHttpRequest();
    xhr.open(
      "POST",
      `/api/files/${encodeFilePathForApi(targetDirectory)}?type=upload&conflict=${strategy}`,
    );
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onerror = () => reject(new Error("Network error while uploading files"));
    xhr.onabort = () => reject(new Error("Upload cancelled"));
    xhr.onload = () => {
      let data: UploadResponse = {};
      try {
        data = JSON.parse(xhr.responseText) as UploadResponse;
      } catch {
        if (xhr.responseText) data.error = xhr.responseText;
      }
      resolve({ status: xhr.status, data });
    };
    xhr.send(formData);
  });
}

function MenuIcon({ children }: { children: React.ReactNode }) {
  return (
    <svg
      width="13" height="13" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

function OutsideLinkIcon({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </svg>
  );
}

function MenuIconFilePlus() {
  return (
    <MenuIcon>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M9 15h6" />
      <path d="M12 12v6" />
    </MenuIcon>
  );
}

function MenuIconFolderPlus() {
  return (
    <MenuIcon>
      <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
      <path d="M12 10v6" />
      <path d="M9 13h6" />
    </MenuIcon>
  );
}

function MenuIconCopy() {
  return (
    <MenuIcon>
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </MenuIcon>
  );
}

function MenuIconScissors() {
  return (
    <MenuIcon>
      <circle cx="6" cy="6" r="3" />
      <path d="M8.12 8.12 12 12" />
      <path d="M20 4 8.12 15.88" />
      <circle cx="6" cy="18" r="3" />
      <path d="M14.8 14.8 20 20" />
    </MenuIcon>
  );
}

function MenuIconPencil() {
  return (
    <MenuIcon>
      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
      <path d="m15 5 4 4" />
    </MenuIcon>
  );
}

function MenuIconPaste() {
  return (
    <MenuIcon>
      <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
      <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
    </MenuIcon>
  );
}

function MenuIconTrash() {
  return (
    <MenuIcon>
      <path d="M3 6h18" />
      <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
      <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
    </MenuIcon>
  );
}

function MenuSeparator() {
  return <div role="separator" style={{ height: 1, margin: "4px 2px", background: "var(--border)" }} />;
}

function MenuItemButton({ icon, label, danger = false, disabled = false, onClick }: {
  icon: React.ReactNode;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        width: "100%",
        padding: "6px 8px",
        border: 0,
        background: "none",
        color: danger ? "var(--danger)" : "var(--text)",
        textAlign: "left",
        cursor: disabled ? "default" : "pointer",
        fontSize: 12,
      }}
    >
      <span aria-hidden="true" style={{ flexShrink: 0, display: "flex", alignItems: "center", color: danger ? "var(--danger)" : "var(--text-muted)" }}>{icon}</span>
      <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
    </button>
  );
}

// Listed only while the explorer shows ignored files: dimmed like VS Code's
// ignored entries, the reason in the name's tooltip.
const HIDDEN_ENTRY_OPACITY = 0.55;
const HIDDEN_REASON_KEYS = {
  ignored: "files.hiddenIgnored",
  excluded: "files.hiddenExcluded",
} as const satisfies Record<HiddenReason, string>;

export function TreeNode({
  node,
  depth,
  cwd,
  onOpenFile,
  onAtMention,
  expandedPaths,
  onToggleExpanded,
  refreshToken,
  highlightedPaths,
  gitStatusByPath,
  changedDirectoryPaths,
  showHidden = false,
  parentHidden,
  t,
  onFolderDrop,
  onContextMenu,
  onInternalFolderDrop,
  cutPath,
  selectedPath,
  onSelect,
  manage: manageProp,
  renaming = false,
  onDropTargetChange,
  onDropFiles,
}: {
  node: FileNode;
  depth: number;
  cwd: string;
  onOpenFile: (filePath: string, fileName: string, options?: OpenFileOptions) => void;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  expandedPaths: Set<string>;
  onToggleExpanded: (fullPath: string, open: boolean) => void;
  refreshToken?: string;
  highlightedPaths: Set<string>;
  gitStatusByPath: Map<string, GitFileStatus>;
  changedDirectoryPaths: Set<string>;
  showHidden?: boolean;
  /** Set inside a hidden directory: Git has no answer there, so its entries inherit the reason. */
  parentHidden?: HiddenReason;
  t: Translate;
  onFolderDrop?: (dirPath: string, event: React.DragEvent) => void;
  onContextMenu?: (node: FileNode, event: React.MouseEvent) => void;
  onInternalFolderDrop?: (target: FileNode, sourcePath: string, sourceIsDir: boolean) => void;
  cutPath?: string | null;
  selectedPath?: string | null;
  onSelect?: (path: string) => void;
  /** The explorer's create / rename / move / delete (FileManageContext). */
  manage?: FileManageApi | null;
  /** A row is being renamed inline: drag and the menu are off. */
  renaming?: boolean;
  onDropTargetChange?: (path: string | null) => void;
  onDropFiles?: (directory: string, items: DroppedItem[]) => void;
}) {
  const manageFromContext = useContext(FileManageContext);
  const manage = manageProp ?? manageFromContext;
  const moveTargetDirectory = node.isDir ? node.fullPath : getFileDirectory(node.fullPath);
  const open = expandedPaths.has(node.fullPath);
  const hidden = node.hidden ?? parentHidden;
  const highlighted = highlightedPaths.has(node.fullPath);
  const selected = selectedPath != null && sameFilePath(selectedPath, node.fullPath);
  const isCut = cutPath !== null && cutPath !== undefined && sameFilePath(cutPath, node.fullPath);
  const normalizedPath = normalizeFilePathSlashes(node.fullPath);
  const gitStatus = gitStatusByPath.get(normalizedPath);
  const containsGitChanges = node.isDir && (
    gitStatus !== undefined || changedDirectoryPaths.has(normalizedPath)
  );
  const [children, setChildren] = useState<FileNode[]>(node.children ?? []);
  const [loaded, setLoaded] = useState(node.loaded ?? false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const [isDropOver, setIsDropOver] = useState(false);
  const folderDropCounterRef = useRef(0);
  const [allowedLinkTarget, setAllowedLinkTarget] = useState<string | null>(null);
  const [allowingLink, setAllowingLink] = useState(false);
  const [allowLinkError, setAllowLinkError] = useState<string | null>(null);
  // A link leading outside the project is refused until the operator allows
  // its target, so it asks for that instead of listing (#748).
  const pendingLinkTarget = node.outsideLinkTarget && node.outsideLinkTarget !== allowedLinkTarget
    ? node.outsideLinkTarget
    : null;

  // A listing that reports the link again (a server restart forgets allowed
  // targets, or the link was pointed elsewhere) needs a new decision.
  useEffect(() => {
    setAllowedLinkTarget(null);
    setAllowLinkError(null);
  }, [node.outsideLinkTarget]);

  const loadChildren = useCallback(async (force = false) => {
    if (loaded && !force) return;
    setLoading(true);
    try {
      const entries = await fetchEntries(node.fullPath, showHidden);
      setChildren(entries);
      setLoaded(true);
      // Cleared only now, so a retry that fails again keeps its line in place.
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [loaded, node.fullPath, showHidden]);

  // The switch changes what every listing holds: reload an open directory now
  // and a collapsed one when it next opens.
  const listedShowHiddenRef = useRef(showHidden);
  useEffect(() => {
    if (listedShowHiddenRef.current === showHidden) return;
    listedShowHiddenRef.current = showHidden;
    if (!loaded) return;
    if (open && !pendingLinkTarget) loadChildren(true);
    else setLoaded(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showHidden]);

  // A hidden directory left expanded mounts open again when the switch comes
  // back on, before anything listed it.
  useEffect(() => {
    if (node.isDir && open && !loaded && !pendingLinkTarget) loadChildren();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-fetch children when the tree refreshes (see listingOnRefresh).
  useEffect(() => {
    if (refreshToken === undefined || pendingLinkTarget) return;
    const action = listingOnRefresh({ open, loaded, loading, failed: loadError !== null });
    if (action === "list") loadChildren(true);
    else if (action === "forget") setLoaded(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  // Load children when the directory is open but not yet loaded — e.g. right
  // after the expansion state was restored from a previous session.
  useEffect(() => {
    if (open && !loaded) loadChildren();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleClick = useCallback(() => {
    onSelect?.(node.fullPath);
    if (node.isDir) {
      const next = !open;
      onToggleExpanded(node.fullPath, next);
      if (next && !loaded && !pendingLinkTarget) loadChildren();
    } else {
      onOpenFile(node.fullPath, node.name);
    }
  }, [node.isDir, node.fullPath, node.name, loaded, open, pendingLinkTarget, loadChildren, onOpenFile, onToggleExpanded, onSelect]);

  const handleAllowLink = useCallback(async (event: React.MouseEvent) => {
    event.stopPropagation();
    if (!pendingLinkTarget) return;
    // A link to `/`, `~` or a parent of the project opens far more than a
    // sibling folder, and a cloned repository can contain one.
    if (node.outsideLinkEncloses && !window.confirm(t("files.allowEnclosingLinkConfirm", { target: pendingLinkTarget }))) {
      return;
    }
    setAllowingLink(true);
    setAllowLinkError(null);
    try {
      await allowOutsideLink(node.fullPath, pendingLinkTarget);
      setAllowedLinkTarget(pendingLinkTarget);
      await loadChildren(true);
    } catch (error) {
      setAllowLinkError(error instanceof Error ? error.message : String(error));
    } finally {
      setAllowingLink(false);
    }
  }, [node.fullPath, node.outsideLinkEncloses, pendingLinkTarget, loadChildren, t]);

  return (
    <div>
      <div
        onClick={handleClick}
        onContextMenu={manage && !renaming ? (event) => {
          event.preventDefault();
          event.stopPropagation();
          manage.openMenu(node, contextMenuAnchor(event), null);
        } : (event) => onContextMenu?.(node, event)}
        draggable={!renaming}
        onDragStart={(event) => {
          event.dataTransfer.setData("application/x-pi-web-file-path", node.fullPath);
          event.dataTransfer.setData(INTERNAL_DIRECTORY_DRAG_TYPE, String(node.isDir));
          // Dropped onto the composer, it becomes a mention (useDragDrop).
          const mention = buildAtMentionText(getRelativeFilePath(node.fullPath, cwd), node.isDir);
          event.dataTransfer.setData(FILE_ENTRY_DRAG_MIME, fileEntryDragData(node.fullPath, mention));
          event.dataTransfer.setData("text/plain", mention);
          event.dataTransfer.effectAllowed = "copyMove";
          manage?.startDrag(node.fullPath);
        }}
        onDragEnd={manage ? () => manage.endDrag() : undefined}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onDragEnter={node.isDir && (onFolderDrop || onInternalFolderDrop) ? (event) => {
          const isInternal = event.dataTransfer.types.includes(INTERNAL_FILE_DRAG_TYPE);
          const isUpload = !isInternal && Array.from(event.dataTransfer.items ?? []).some((item) => item.kind === "file");
          if (!isInternal && !isUpload) return;
          event.preventDefault(); event.stopPropagation();
          folderDropCounterRef.current += 1; setIsDropOver(true);
        } : undefined}
        onDragOver={(event) => {
          if (manage?.draggingPath && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) {
            event.stopPropagation();
            if (!manage.canDropInto(moveTargetDirectory)) {
              event.dataTransfer.dropEffect = "none";
              onDropTargetChange?.(null);
              return;
            }
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            onDropTargetChange?.(moveTargetDirectory);
            return;
          }
          if (node.isDir && (onFolderDrop || onInternalFolderDrop)) {
            const isInternal = event.dataTransfer.types.includes(INTERNAL_FILE_DRAG_TYPE);
            const isUpload = !isInternal && Array.from(event.dataTransfer.items ?? []).some((item) => item.kind === "file");
            if (!isInternal && !isUpload) return;
            event.preventDefault(); event.stopPropagation();
            event.dataTransfer.dropEffect = isInternal ? "move" : "copy";
            return;
          }
          if (!node.isDir || !event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "copy";
          onDropTargetChange?.(node.fullPath);
        }}
        onDrop={(event) => {
          if (manage?.draggingPath && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) {
            event.preventDefault();
            event.stopPropagation();
            onDropTargetChange?.(null);
            if (manage.canDropInto(moveTargetDirectory)) manage.moveInto(moveTargetDirectory);
            else manage.endDrag();
            return;
          }
          if (node.isDir && (onFolderDrop || onInternalFolderDrop)) {
            const sourcePath = event.dataTransfer.getData(INTERNAL_FILE_DRAG_TYPE);
            if (sourcePath) { event.preventDefault(); event.stopPropagation(); setIsDropOver(false); folderDropCounterRef.current = 0; onInternalFolderDrop?.(node, sourcePath, event.dataTransfer.getData(INTERNAL_DIRECTORY_DRAG_TYPE) === "true"); return; }
            if (!Array.from(event.dataTransfer.items ?? []).some((item) => item.kind === "file")) return;
            setIsDropOver(false); folderDropCounterRef.current = 0; onFolderDrop?.(node.fullPath, event);
            return;
          }
          if (!node.isDir || !event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.stopPropagation();
          onDropTargetChange?.(null);
          onDropFiles?.(node.fullPath, droppedItems(event.dataTransfer));
        }}
        onDragLeave={node.isDir && (onFolderDrop || onInternalFolderDrop) ? () => {
          folderDropCounterRef.current -= 1;
          if (folderDropCounterRef.current <= 0) { folderDropCounterRef.current = 0; setIsDropOver(false); }
        } : undefined}
        style={{
          position: "relative",
          display: "flex",
          alignItems: "center",
          gap: 4,
          paddingLeft: 8 + depth * 14,
          paddingRight: 8,
          height: "var(--file-row-height)",
          cursor: "pointer",
          background: isDropOver
            ? "color-mix(in srgb, var(--accent) 14%, var(--bg-hover))"
            : selected
              ? "var(--bg-selected)"
              : hovered
                ? "var(--bg-hover)"
                : "transparent",
          outline: isDropOver ? "1px solid var(--accent)" : "none",
          outlineOffset: -1,
          borderRadius: 4,
          userSelect: "none",
          opacity: isCut ? 0.5 : 1,
        }}
      >
        {node.isDir && (
          <svg
            width="10" height="10" viewBox="0 0 10 10" fill="none"
            stroke="var(--text-dim)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
            style={{ flexShrink: 0, transform: open ? "rotate(90deg)" : "none", transition: "transform 0.1s" }}
          >
            <polyline points="3 2 7 5 3 8" />
          </svg>
        )}
        {!node.isDir && <span style={{ width: 10, flexShrink: 0 }} />}
        <span style={{ flexShrink: 0, display: "flex", alignItems: "center", opacity: hidden ? HIDDEN_ENTRY_OPACITY : 1 }}>
          {node.isDir ? <FolderIcon size={14} open={open} /> : getFileIcon(node.name, 14)}
        </span>
        <span
          data-hidden-reason={hidden}
          style={{
            fontSize: 12,
            color: hidden ? "var(--text-muted)" : "var(--text)",
            opacity: hidden ? HIDDEN_ENTRY_OPACITY : 1,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            flex: 1,
          }}
          title={hidden ? `${node.fullPath}\n${t(HIDDEN_REASON_KEYS[hidden])}` : node.fullPath}
        >
          {node.name}
        </span>
        {!hovered && pendingLinkTarget && (
          <span
            title={t("files.outsideLink", { target: pendingLinkTarget })}
            aria-label={t("files.outsideLink", { target: pendingLinkTarget })}
            style={{ width: 14, height: 14, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-dim)" }}
          >
            <OutsideLinkIcon />
          </span>
        )}
        {highlighted && (
          <span
            title={t("files.newlyUploaded")}
            aria-label={t("files.newlyUploaded")}
            style={{ width: 14, height: 14, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center" }}
          >
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#3b82f6" }} />
          </span>
        )}
        {!hovered && !node.isDir && gitStatus && (
          <GitStatusBadge status={gitStatus} t={t} />
        )}
        {!hovered && containsGitChanges && (
          <span
            title={t("files.containsChangedFiles")}
            aria-label={t("files.containsChangedFiles")}
            style={{
              width: 14,
              height: 14,
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#d6a84b" }} />
          </span>
        )}
        {loading && (
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth="2" strokeLinecap="round">
            <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4" />
          </svg>
        )}
        {hovered && (
          <div
            style={{
              position: "absolute",
              right: 4,
              top: "50%",
              transform: "translateY(-50%)",
              display: "flex",
              alignItems: "center",
              gap: 3,
            }}
          >
            {onAtMention && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onAtMention(getRelativeFilePath(node.fullPath, cwd), node.isDir);
                }}
                title={t("files.insertPath")}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 4,
                  padding: "0 8px",
                  height: 20,
                  background: "var(--bg-panel)",
                  border: "1px solid var(--border)",
                  borderRadius: 4,
                  color: "var(--accent)",
                  cursor: "pointer",
                  fontSize: 11,
                  fontWeight: 600,
                  whiteSpace: "nowrap",
                }}
              >
                <MentionIcon />
                {t("files.mention")}
              </button>
            )}
            {canOpenInSoloMD(node.name, node.isDir) && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void openInSoloMD(node.fullPath).then((result) => {
                    if (!result.ok) {
                      window.alert(`${t("files.openInHorseMDFailed")}: ${result.error ?? ""}`);
                    }
                  });
                }}
                title={t("files.openInHorseMD")}
                aria-label={t("files.openInHorseMD")}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  padding: 0,
                  width: 20,
                  height: 20,
                  background: "var(--bg-panel)",
                  border: "1px solid var(--border)",
                  borderRadius: 4,
                  color: "var(--text-muted)",
                  cursor: "pointer",
                }}
                onMouseEnter={(e) => { e.currentTarget.style.color = "var(--accent)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-muted)"; }}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="2" y="5" width="20" height="14" rx="2" />
                  <path d="M7 15V9l3 3 3-3v6" />
                  <path d="M17.5 9v6M15 12.5h5" />
                </svg>
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void openInFileBrowser(node.fullPath).then((result) => {
                  if (!result.ok) {
                    window.alert(`${t("files.openInFileBrowserFailed")}: ${result.error ?? ""}`);
                  }
                });
              }}
              title={t("files.openInFileBrowser")}
              aria-label={t("files.openInFileBrowser")}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 0,
                width: 20,
                height: 20,
                background: "var(--bg-panel)",
                border: "1px solid var(--border)",
                borderRadius: 4,
                color: "var(--text-muted)",
                cursor: "pointer",
              }}
              onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-muted)"; }}
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                <polyline points="15 3 21 3 21 9" />
                <line x1="10" y1="14" x2="21" y2="3" />
              </svg>
            </button>
            {!node.isDir && (
              <a
                href={`/api/files/${encodeFilePathForApi(node.fullPath)}?type=download`}
                download
                onClick={(e) => e.stopPropagation()}
                title={t("files.download")}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 4,
                  padding: "0 5px",
                  height: 20,
                  background: "var(--bg-panel)",
                  border: "1px solid var(--border)",
                  borderRadius: 4,
                  color: "var(--text-muted)",
                  cursor: "pointer",
                  fontSize: 11,
                  fontWeight: 600,
                  whiteSpace: "nowrap",
                  textDecoration: "none",
                }}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              </a>
            )}
          </div>
        )}
      </div>
      {node.isDir && open && pendingLinkTarget && (
        <div
          style={{
            paddingLeft: 8 + (depth + 1) * 14,
            paddingRight: 8,
            paddingTop: 3,
            paddingBottom: 5,
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-start",
            gap: 4,
            fontSize: 11,
            color: "var(--text-dim)",
          }}
        >
          <span style={{ wordBreak: "break-all" }}>{t("files.outsideLink", { target: pendingLinkTarget })}</span>
          {node.outsideLinkEncloses && (
            <span style={{ color: "var(--warning)" }}>{t("files.outsideLinkEncloses")}</span>
          )}
          <button
            type="button"
            onClick={handleAllowLink}
            disabled={allowingLink}
            title={t("files.allowOutsideLinkTitle", { target: pendingLinkTarget })}
            style={{
              height: "calc(var(--file-row-height) - 4px)",
              padding: "0 8px",
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 4,
              color: "var(--accent)",
              cursor: allowingLink ? "default" : "pointer",
              opacity: allowingLink ? 0.6 : 1,
              fontSize: 11,
              fontWeight: 600,
              whiteSpace: "nowrap",
            }}
          >
            {t("files.allowOutsideLink")}
          </button>
          {allowLinkError && (
            <span role="alert" style={{ color: "var(--danger)", wordBreak: "break-word" }}>{allowLinkError}</span>
          )}
        </div>
      )}
      {node.isDir && open && !pendingLinkTarget && (
        <div>
          {children.map((child) => (
            <TreeNode
              key={child.fullPath}
              node={child}
              depth={depth + 1}
              cwd={cwd}
              onOpenFile={onOpenFile}
              onAtMention={onAtMention}
              expandedPaths={expandedPaths}
              onToggleExpanded={onToggleExpanded}
              refreshToken={refreshToken}
              highlightedPaths={highlightedPaths}
              gitStatusByPath={gitStatusByPath}
              changedDirectoryPaths={changedDirectoryPaths}
              showHidden={showHidden}
              parentHidden={hidden}
              t={t}
              onFolderDrop={onFolderDrop}
              onContextMenu={onContextMenu}
              onInternalFolderDrop={onInternalFolderDrop}
              cutPath={cutPath}
              selectedPath={selectedPath}
              onSelect={onSelect}
              manage={manage}
              renaming={renaming}
              onDropTargetChange={onDropTargetChange}
              onDropFiles={onDropFiles}
            />
          ))}
          {children.length === 0 && loaded && !loadError && (
            <div style={{ paddingLeft: 8 + (depth + 1) * 14, fontSize: 11, color: "var(--text-dim)", height: 22, display: "flex", alignItems: "center" }}>
              empty
            </div>
          )}
          {loadError && (
            <div role="alert" style={{ paddingLeft: 8 + (depth + 1) * 14, paddingRight: 8, paddingTop: 3, paddingBottom: 3, fontSize: 11, color: "var(--danger)", wordBreak: "break-word" }}>
              {loadError}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type OpenFileOptions = { sourceSessionId?: string | null; modeHint?: "diff" };

type OpenFileHandler = (filePath: string, fileName: string, options?: OpenFileOptions) => void;

/**
 * A changed file as its row's menu acts on it, named as the tree names it: Git's
 * answer has a Windows path's backslashes, and a delete finds the file's open
 * tab and draft by this path.
 */
export function changedFileNode(status: Pick<GitFileStatus, "filePath">): FileNode {
  return { name: getFileName(status.filePath), fullPath: normalizeFilePathSlashes(status.filePath), isDir: false, size: 0 };
}

function ChangeRow({
  status,
  cwd,
  onOpenFile,
  onAtMention,
  t,
  depth = 0,
  treeMode = false,
}: {
  status: GitFileStatus;
  cwd: string;
  onOpenFile: OpenFileHandler;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  t: Translate;
  depth?: number;
  treeMode?: boolean;
}) {
  const manage = useContext(FileManageContext);
  const node = changedFileNode(status);
  const name = node.name;
  const [hovered, setHovered] = useState(false);
  const rel = getRelativeFilePath(status.filePath, cwd);
  // Split the path so the directory part ellipsizes while the file name stays fully visible
  const lastSlash = rel.lastIndexOf("/");
  const dirPart = !treeMode && lastSlash >= 0 ? rel.slice(0, lastSlash + 1) : "";
  const baseName = treeMode ? name : (lastSlash >= 0 ? rel.slice(lastSlash + 1) : rel);
  return (
    <div
      className={`file-tree-row${manage?.menuPath === node.fullPath ? " is-menu-open" : ""}`}
      onClick={() => onOpenFile(status.filePath, name, { modeHint: "diff" })}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onContextMenu={manage ? (event) => {
        event.preventDefault();
        event.stopPropagation();
        manage.openMenu(node, contextMenuAnchor(event), null, status);
      } : undefined}
      title={status.filePath}
      style={{
        display: "flex",
        alignItems: "center",
        gap: treeMode ? 4 : 6,
        paddingLeft: treeMode ? 8 + depth * 14 : 10,
        paddingRight: 8,
        height: "var(--file-row-height)",
        cursor: "pointer",
        background: hovered ? "var(--bg-hover)" : "transparent",
        borderRadius: 4,
        userSelect: "none",
        position: "relative",
      }}
    >
      <GitStatusBadge status={status} t={t} />
      {treeMode && <span style={{ width: 10, flexShrink: 0 }} />}
      <span style={{ flexShrink: 0, display: "flex", alignItems: "center", opacity: 0.85 }}>
        {getFileIcon(name, 13)}
      </span>
      <span
        title={status.filePath}
        style={{
          fontSize: 12,
          color: "var(--text)",
          display: "flex",
          alignItems: "center",
          minWidth: 0,
          flex: 1,
        }}
      >
        {dirPart && (
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              flex: "0 1 auto",
              minWidth: 0,
              color: "var(--text-dim)",
            }}
          >
            {dirPart}
          </span>
        )}
        <span
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            flexShrink: treeMode ? 1 : 0,
            maxWidth: "100%",
          }}
        >
          {baseName}
        </span>
      </span>
      {onAtMention && hovered && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onAtMention(rel, false);
          }}
          title={t("files.insertPath")}
          style={{
            position: "absolute",
            right: 4,
            top: "50%",
            transform: "translateY(-50%)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 4,
            padding: "0 8px",
            height: "calc(var(--file-row-height) - 4px)",
            background: "var(--bg-panel)",
            border: "1px solid var(--border)",
            borderRadius: 4,
            color: "var(--accent)",
            cursor: "pointer",
            fontSize: 11,
            fontWeight: 600,
            whiteSpace: "nowrap",
          }}
        >
          <MentionIcon />
          {t("files.mention")}
        </button>
      )}
    </div>
  );
}

const EXPANDED_PATHS_STORAGE_PREFIX = "pi-file-explorer-expanded:";

function readStoredExpandedPaths(cwd: string): Set<string> | null {
  try {
    const raw = window.localStorage.getItem(EXPANDED_PATHS_STORAGE_PREFIX + cwd);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return new Set(parsed.filter((entry): entry is string => typeof entry === "string"));
  } catch {
    return null;
  }
}

function writeStoredExpandedPaths(cwd: string, paths: Set<string>): void {
  try {
    if (paths.size === 0) {
      window.localStorage.removeItem(EXPANDED_PATHS_STORAGE_PREFIX + cwd);
    } else {
      window.localStorage.setItem(EXPANDED_PATHS_STORAGE_PREFIX + cwd, JSON.stringify([...paths]));
    }
  } catch {
    // Storage unavailable or full — collapse state simply won't persist.
  }
}

function ChangesFolderRow({
  node,
  depth,
  open,
  onToggle,
}: {
  node: SearchTreeNode;
  depth: number;
  open: boolean;
  onToggle: (path: string, open: boolean) => void;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <div
      onClick={() => onToggle(node.path, !open)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      title={node.path}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 4,
        paddingLeft: 8 + depth * 14,
        paddingRight: 8,
        height: "var(--file-row-height)",
        cursor: "pointer",
        background: hovered ? "var(--bg-hover)" : "transparent",
        borderRadius: 4,
        userSelect: "none",
      }}
    >
      <svg
        width="10" height="10" viewBox="0 0 10 10" fill="none"
        stroke="var(--text-dim)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
        style={{ flexShrink: 0, transform: open ? "rotate(90deg)" : "none", transition: "transform 0.1s" }}
        aria-hidden="true"
      >
        <polyline points="3 2 7 5 3 8" />
      </svg>
      <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
        <FolderIcon size={14} open={open} />
      </span>
      <span
        style={{
          fontSize: 12,
          color: "var(--text)",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          flex: 1,
        }}
      >
        {node.name}
      </span>
    </div>
  );
}

function ChangesTreeRows({
  nodes,
  depth,
  cwd,
  statusByPath,
  collapsedPaths,
  onToggleExpanded,
  onOpenFile,
  onAtMention,
  t,
}: {
  nodes: SearchTreeNode[];
  depth: number;
  cwd: string;
  statusByPath: Map<string, GitFileStatus>;
  collapsedPaths: Set<string>;
  onToggleExpanded: (path: string, open: boolean) => void;
  onOpenFile: OpenFileHandler;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  t: Translate;
}) {
  return (
    <>
      {nodes.map((node) => {
        if (node.isDir) {
          const open = !collapsedPaths.has(node.path);
          return (
            <div key={`dir:${node.path}`}>
              <ChangesFolderRow
                node={node}
                depth={depth}
                open={open}
                onToggle={onToggleExpanded}
              />
              {open && (
                <ChangesTreeRows
                  nodes={node.children}
                  depth={depth + 1}
                  cwd={cwd}
                  statusByPath={statusByPath}
                  collapsedPaths={collapsedPaths}
                  onToggleExpanded={onToggleExpanded}
                  onOpenFile={onOpenFile}
                  onAtMention={onAtMention}
                  t={t}
                />
              )}
            </div>
          );
        }
        const status = statusByPath.get(node.path);
        if (!status) return null;
        return (
          <ChangeRow
            key={status.filePath}
            status={status}
            cwd={cwd}
            onOpenFile={onOpenFile}
            onAtMention={onAtMention}
            t={t}
            depth={depth}
            treeMode
          />
        );
      })}
    </>
  );
}

function ChangesViewToggleIcon({ mode }: { mode: ChangesViewMode }) {
  if (mode === "tree") {
    // List icon: switching back to the flat list
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8 6h13" /><path d="M8 12h13" /><path d="M8 18h13" />
        <path d="M3 6h.01" /><path d="M3 12h.01" /><path d="M3 18h.01" />
      </svg>
    );
  }
  // Tree icon: switching to the folder tree
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 3v12" /><path d="M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
      <path d="M6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
      <path d="M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
      <path d="M9 12h6" /><path d="M12 12v3" />
    </svg>
  );
}

export const FileExplorer = forwardRef<FileExplorerHandle, Props>(function FileExplorer({
  cwd,
  onOpenFile,
  refreshKey,
  onAtMention,
  onAtMentions,
  onUploadBusyChange,
  changesCollapsed,
  onChangesCountChange,
  fileSearchOpen = false,
  onFileSearchOpenChange,
  onFileMutation,
  onEntryMoved,
  onEntryDeleted,
  showHidden = false,
  mobile = false,
  onToast,
  fileManager = null,
}, ref) {
  const { t } = useI18n();
  const [roots, setRoots] = useState<FileNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [treeRefreshKey, setTreeRefreshKey] = useState(0);
  const [highlightedPaths, setHighlightedPaths] = useState<Set<string>>(new Set());
  const [gitFiles, setGitFiles] = useState<GitFileStatus[]>([]);
  const [gitLineStats, setGitLineStats] = useState({ additions: 0, deletions: 0 });
  const [changesViewMode, setChangesViewMode] = useState<ChangesViewMode>("list");
  // Folders stay open unless collapsed here, so a refresh or a newly changed folder never folds them.
  const [collapsedChangeDirs, setCollapsedChangeDirs] = useState<Set<string>>(() => new Set());
  const [uploadPhase, setUploadPhase] = useState<UploadPhase>("idle");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSummary, setUploadSummary] = useState<UploadSummary | null>(null);
  const [pendingConflict, setPendingConflict] = useState<PendingConflict | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchPaths, setSearchPaths] = useState<string[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [searchExpanded, setSearchExpanded] = useState<Set<string>>(new Set());
  // The query `searchPaths` answers, and one whose Enter waits for its results.
  const searchPathsQueryRef = useRef<string | null>(null);
  const [searchEnterQuery, setSearchEnterQuery] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [fileDragActive, setFileDragActive] = useState(false);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const fileDragDepthRef = useRef(0);
  // The row whose menu is open; `askDelete` swaps its items for the question.
  const [menu, setMenu] = useState<{ node: FileNode; anchor: SidebarMenuAnchor; opener: HTMLElement | null; change?: GitFileStatus; askDelete?: boolean } | null>(null);
  const menuPath = menu?.node.fullPath ?? null;
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [creatingIn, setCreatingIn] = useState<string | null>(null);
  const [draggingPath, setDraggingPath] = useState<string | null>(null);
  const toastRef = useRef(onToast);
  toastRef.current = onToast;
  const notify = useCallback((toast: FileExplorerToast) => toastRef.current?.(toast), []);
  const prevCwdRef = useRef<string | null>(null);
  const expandedPathsRef = useRef(expandedPaths);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const uploadFolderInputRef = useRef<HTMLInputElement>(null);
  const [isDropTarget, setIsDropTarget] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ target: FileNode; x: number; y: number; isRoot: boolean } | null>(null);
  const [pendingMutation, setPendingMutation] = useState<ExplorerMutation | null>(null);
  const [mutationName, setMutationName] = useState("");
  const [mutationBusy, setMutationBusy] = useState(false);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [clipboard, setClipboard] = useState<{ path: string; mode: "copy" | "cut" } | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [lastContextEntry, setLastContextEntry] = useState<{ path: string; isDir: boolean } | null>(null);
  const [pasteConflict, setPasteConflict] = useState<{ type: "copy" | "move"; sourcePath: string; destinationDirectory: string; name: string } | null>(null);
  const mutationRequestRef = useRef(0);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const dropCounterRef = useRef(0);
  const pasteDestinationDirectory = useMemo(() => {
    if (lastContextEntry) {
      return lastContextEntry.isDir ? lastContextEntry.path : getFileDirectory(lastContextEntry.path);
    }
    return roots[0]?.fullPath ?? null;
  }, [lastContextEntry, roots]);
  const refreshToken = `${refreshKey ?? 0}:${treeRefreshKey}`;
  const uploadBusy = uploadPhase !== "idle";
  const hasSearchQuery = searchQuery.trim().length > 0;

  // Reuse the cached, bounded file index used by @ mentions.
  useEffect(() => {
    if (!fileSearchOpen) return;
    const query = searchQuery.trim();
    if (!query) {
      setSearchPaths([]);
      setSearchLoading(false);
      setSearchError(false);
      return;
    }
    const controller = new AbortController();
    setSearchLoading(true);
    setSearchError(false);
    const timer = setTimeout(() => {
      fetch(`/api/file-index?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(query)}`, { signal: controller.signal })
        .then((response) => response.ok ? response.json() as Promise<{ matches?: FileIndexEntry[] }> : Promise.reject(new Error("Search failed")))
        .then((data) => {
          searchPathsQueryRef.current = query;
          setSearchPaths((data.matches ?? []).filter((entry) => !entry.isDir).map((entry) => entry.path));
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            searchPathsQueryRef.current = query;
            setSearchPaths([]);
            setSearchError(true);
          }
        })
        .finally(() => { if (!controller.signal.aborted) setSearchLoading(false); });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [cwd, fileSearchOpen, searchQuery, treeRefreshKey]);

  // Focus the search input whenever the search panel opens.
  useEffect(() => {
    if (fileSearchOpen) searchInputRef.current?.focus();
  }, [fileSearchOpen]);

  // Results render as a tree; keep every directory that contains a match
  // expanded, while preserving the user's manual collapses as they type.
  useEffect(() => {
    if (searchPaths.length === 0) return;
    const dirs = new Set<string>();
    for (const relative of searchPaths) {
      const parts = relative.split("/");
      let path = "";
      for (let i = 0; i < parts.length - 1; i++) {
        path = path ? `${path}/${parts[i]}` : parts[i];
        dirs.add(joinFilePath(cwd, path));
      }
    }
    setSearchExpanded((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const dir of dirs) {
        if (!next.has(dir)) { next.add(dir); changed = true; }
      }
      return changed ? next : prev;
    });
  }, [cwd, searchPaths]);

  const searchRoots = useMemo(() => {
    const toFileNode = (node: SearchTreeNode): FileNode => ({
      name: node.name,
      fullPath: joinFilePath(cwd, node.path),
      isDir: node.isDir,
      size: 0,
      children: node.children.map(toFileNode),
      loaded: true,
    });
    return buildSearchTree(searchPaths).map(toFileNode);
  }, [cwd, searchPaths]);

  // An Enter typed before its results landed opens the first one now, unless
  // the text changed or the search closed meanwhile. Landing results open
  // every folder holding a match, so the tree's first file is the one on top.
  useEffect(() => {
    if (searchEnterQuery === null) return;
    if (!fileSearchOpen || searchEnterQuery !== searchQuery.trim()) {
      setSearchEnterQuery(null);
      return;
    }
    if (searchLoading || searchPathsQueryRef.current !== searchEnterQuery) return;
    setSearchEnterQuery(null);
    const file = firstShownFile(searchRoots, () => true);
    if (file) onOpenFile(file.fullPath, file.name);
  }, [fileSearchOpen, onOpenFile, searchEnterQuery, searchLoading, searchQuery, searchRoots]);

  const gitStatusByPath = useMemo(() => new Map(
    gitFiles.map((status) => [normalizeFilePathSlashes(status.filePath), status]),
  ), [gitFiles]);

  const changedDirectoryPaths = useMemo(() => {
    const directories = new Set<string>();
    const normalizedCwd = normalizeFilePathSlashes(cwd).replace(/\/$/, "");
    for (const status of gitFiles) {
      let directory = getFileDirectory(normalizeFilePathSlashes(status.filePath));
      while (directory === normalizedCwd || directory.startsWith(`${normalizedCwd}/`)) {
        directories.add(directory);
        if (directory === normalizedCwd) break;
        const parent = getFileDirectory(directory);
        if (parent === directory) break;
        directory = parent;
      }
    }
    return directories;
  }, [cwd, gitFiles]);

  const changesByRelativePath = useMemo(() => new Map(gitFiles.map((status) => [
    normalizeFilePathSlashes(getRelativeFilePath(status.filePath, cwd)).replace(/^\/+/, ""),
    status,
  ])), [cwd, gitFiles]);
  const changesTree = useMemo(() => buildSearchTree([...changesByRelativePath.keys()]), [changesByRelativePath]);

  const handleToggleExpanded = useCallback((fullPath: string, open: boolean) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (open) next.add(fullPath); else next.delete(fullPath);
      // Persist per cwd so the expansion state survives project switches.
      writeStoredExpandedPaths(cwd, next);
      return next;
    });
  }, [cwd]);

  const openContextMenu = useCallback((target: FileNode, event: React.MouseEvent, isRoot = false) => {
    event.preventDefault();
    event.stopPropagation();
    setMutationError(null);
    setLastContextEntry({ path: target.fullPath, isDir: target.isDir });
    setContextMenu({ target, x: event.clientX, y: event.clientY, isRoot });
  }, []);

  const finishMutation = useCallback(() => {
    setTreeRefreshKey((key) => key + 1);
    setContextMenu(null); setPendingMutation(null); setMutationError(null);
  }, []);

  // Select and reveal a node after a mutation: expand its ancestor chain so
  // the row is visible, then highlight it.
  const revealAndSelect = useCallback((path: string | null) => {
    if (!path || sameFilePath(path, cwd)) {
      setSelectedPath(null);
      return;
    }
    setSelectedPath(path);
    // Expand the ancestor chain and persist it per cwd.
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      let dir = getFileDirectory(path);
      while (dir && !sameFilePath(dir, cwd)) {
        next.add(dir);
        const parent = getFileDirectory(dir);
        if (sameFilePath(parent, dir)) break;
        dir = parent;
      }
      if (next.size !== prev.size) writeStoredExpandedPaths(cwd, next);
      return next.size === prev.size ? prev : next;
    });
  }, [cwd]);

  const executeMutation = useCallback(async (type: ExplorerMutationType, target: FileNode, body: Record<string, string> = {}) => {
    const requestId = mutationRequestRef.current += 1;
    setMutationBusy(true); setMutationError(null);
    try {
      const result = await requestFileMutation(target.fullPath, type, body);
      if (type === "delete") {
        onFileMutation?.({ kind: "delete", sourcePath: target.fullPath });
        onEntryDeleted?.(target.fullPath);
      }
      if ((type === "rename" || type === "move") && result.destinationPath) {
        onFileMutation?.({ kind: type === "rename" ? "rename" : "move", sourcePath: target.fullPath, destinationPath: result.destinationPath });
        onEntryMoved?.(target.fullPath, result.destinationPath);
      }
      if (requestId === mutationRequestRef.current) {
        finishMutation();
        if (type === "delete") revealAndSelect(getFileDirectory(target.fullPath));
        else if (result.destinationPath) revealAndSelect(result.destinationPath);
      }
    }
    catch (cause) {
      if (requestId === mutationRequestRef.current) {
        setMutationError(
          cause instanceof FileMutationServerError
            ? cause.message
            : t("files.operationFailed"),
        );
      }
    }
    finally {
      if (requestId === mutationRequestRef.current) setMutationBusy(false);
    }
  }, [finishMutation, onEntryDeleted, onEntryMoved, onFileMutation, revealAndSelect, t]);

  const performPaste = useCallback(async (mode: "copy" | "cut", sourcePath: string, destinationDirectory: string, conflict: "error" | "overwrite" | "keep-both") => {
    const type = mode === "copy" ? "copy" : "move";
    const requestId = mutationRequestRef.current += 1;
    setMutationBusy(true); setMutationError(null);
    try {
      if (mode === "cut" && sameFilePath(getFileDirectory(sourcePath), destinationDirectory)) {
        setClipboard(null);
        return;
      }
      const result = await requestFileMutation(sourcePath, type, { destinationDirectory, conflict });
      setTreeRefreshKey((key) => key + 1);
      if (result.destinationPath) {
        setHighlightedPaths(new Set([result.destinationPath]));
        revealAndSelect(result.destinationPath);
      }
      if (mode === "cut") setClipboard(null);
      if (mode === "cut" && result.destinationPath) {
        onFileMutation?.({ kind: "move", sourcePath, destinationPath: result.destinationPath });
        onEntryMoved?.(sourcePath, result.destinationPath);
      }
    }
    catch (cause) {
      if (requestId === mutationRequestRef.current) {
        if (cause instanceof FileMutationServerError && cause.status === 409 && conflict === "error") {
          setPasteConflict({ type, sourcePath, destinationDirectory, name: getFileName(sourcePath) });
        } else {
          setMutationError(cause instanceof FileMutationServerError ? cause.message : t("files.operationFailed"));
        }
      }
    }
    finally {
      if (requestId === mutationRequestRef.current) setMutationBusy(false);
    }
  }, [onEntryMoved, onFileMutation, revealAndSelect, t]);

  const handleExplorerKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (key !== "c" && key !== "x" && key !== "v") return;
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    const selection = window.getSelection();
    if (selection && selection.toString().length > 0) return;
    if (mutationBusy) return;
    event.preventDefault();
    if (key === "c") {
      if (lastContextEntry) setClipboard({ path: lastContextEntry.path, mode: "copy" });
      return;
    }
    if (key === "x") {
      if (lastContextEntry) setClipboard({ path: lastContextEntry.path, mode: "cut" });
      return;
    }
    if (!clipboard || mutationBusy) return;
    const destinationDirectory = pasteDestinationDirectory;
    if (!destinationDirectory) return;
    void performPaste(clipboard.mode, clipboard.path, destinationDirectory, "error");
  }, [clipboard, lastContextEntry, mutationBusy, pasteDestinationDirectory, performPaste]);

  const handleInternalFolderDrop = useCallback((target: FileNode, sourcePath: string, sourceIsDir: boolean) => {
    if (sameFilePath(target.fullPath, sourcePath) || (sourceIsDir && isPathWithin(target.fullPath, sourcePath))) return;
    const source: FileNode = { name: getFileName(sourcePath), fullPath: sourcePath, isDir: sourceIsDir, size: 0 };
    void executeMutation("move", source, { destinationDirectory: target.fullPath });
  }, [executeMutation]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = (event: PointerEvent) => { if (!(event.target as Element).closest("[data-file-explorer-menu]")) setContextMenu(null); };
    const keydown = (event: KeyboardEvent) => { if (event.key === "Escape") setContextMenu(null); };
    document.addEventListener("pointerdown", close, true); document.addEventListener("keydown", keydown, true);
    return () => { document.removeEventListener("pointerdown", close, true); document.removeEventListener("keydown", keydown, true); };
  }, [contextMenu]);

  // Keep the context menu fully inside the viewport when it is opened near
  // the right or bottom edge; measure after the first paint and shift back.
  useLayoutEffect(() => {
    if (!contextMenu) return;
    const menu = contextMenuRef.current;
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    const margin = 8;
    const maxLeft = window.innerWidth - rect.width - margin;
    const maxTop = window.innerHeight - rect.height - margin;
    const left = Math.max(margin, Math.min(contextMenu.x, maxLeft));
    const top = Math.max(margin, Math.min(contextMenu.y, maxTop));
    if (left !== contextMenu.x || top !== contextMenu.y) {
      setContextMenu({ ...contextMenu, x: left, y: top });
    }
  }, [contextMenu]);

  const applyUploadResult = useCallback((data: UploadResponse, targetDir: string = cwd) => {
    const uploaded = data.uploaded ?? [];
    const skipped = data.skipped ?? [];
    const errors = data.errors ?? [];
    setUploadSummary({ uploaded, skipped, errors });

    if (uploaded.length > 0) {
      setHighlightedPaths(new Set(uploaded.map((name) => joinFilePath(targetDir, name))));
      setTreeRefreshKey((key) => key + 1);
    }
  }, [cwd]);

  const performUploadEntries = useCallback(async (
    entries: DroppedUploadEntry[],
    strategy: UploadConflictStrategy,
    targetDir: string = cwd,
  ) => {
    setPendingConflict(null);
    setUploadError(null);
    setUploadProgress(0);
    setUploadPhase("uploading");

    try {
      const { status, data } = await uploadEntries(targetDir, entries, strategy, setUploadProgress);
      if (status === 409 && data.conflicts?.length) {
        setPendingConflict({
          entries,
          conflicts: data.conflicts,
          nonReplaceable: data.nonReplaceable ?? [],
          targetDir,
        });
        return;
      }
      if (status < 200 || status >= 300) {
        throw new Error(data.error ?? `Upload failed (HTTP ${status})`);
      }
      setUploadProgress(100);
      applyUploadResult(data, targetDir);
    } catch (uploadFailure) {
      setUploadError(uploadFailure instanceof Error ? uploadFailure.message : String(uploadFailure));
    } finally {
      setUploadPhase("idle");
    }
  }, [applyUploadResult, cwd]);

  const prepareUploadEntries = useCallback(async (entries: DroppedUploadEntry[], targetDir: string = cwd) => {
    if (entries.length === 0 || uploadBusy) return;
    setUploadSummary(null);
    setHighlightedPaths(new Set());
    setPendingConflict(null);
    setUploadError(null);
    setUploadProgress(0);

    // Frontend size pre-check.
    const tooLarge: string[] = [];
    let total = 0;
    for (const entry of entries) {
      total += entry.file.size;
      if (entry.file.size > MAX_UPLOAD_FILE_BYTES) tooLarge.push(entry.relativePath);
    }
    if (tooLarge.length > 0 || total > MAX_UPLOAD_TOTAL_BYTES) {
      const offenders = tooLarge.length > 0 ? tooLarge : entries.map((e) => e.relativePath);
      setUploadError(t("files.tooLarge", { files: offenders.join(", ") }));
      return;
    }

    setUploadPhase("checking");

    try {
      const res = await fetch(
        `/api/files/${encodeFilePathForApi(targetDir)}?type=upload-check`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paths: entries.map((entry) => entry.relativePath) }),
        },
      );
      const data = await res.json().catch(() => ({})) as UploadResponse;
      if (!res.ok) throw new Error(data.error ?? `Upload check failed (HTTP ${res.status})`);

      if (data.conflicts?.length) {
        setPendingConflict({
          entries,
          conflicts: data.conflicts,
          nonReplaceable: data.nonReplaceable ?? [],
          targetDir,
        });
        return;
      }

      await performUploadEntries(entries, "error", targetDir);
    } catch (uploadFailure) {
      setUploadError(uploadFailure instanceof Error ? uploadFailure.message : String(uploadFailure));
    } finally {
      setUploadPhase("idle");
    }
  }, [cwd, performUploadEntries, uploadBusy, t]);

  const handleUploadInput = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    const isFolder = input === uploadFolderInputRef.current;
    input.value = "";
    const entries: DroppedUploadEntry[] = isFolder
      ? files
          .map((file) => ({ file, relativePath: file.webkitRelativePath || file.name }))
          .filter((entry) => !entry.relativePath.split("/").slice(1).some((segment) => segment.startsWith(".")))
      : files.map((file) => ({ file, relativePath: file.name }));
    void prepareUploadEntries(entries);
  }, [prepareUploadEntries]);

  useImperativeHandle(ref, () => ({
    openUploadPicker(kind: "files" | "folder" = "files") {
      if (uploadBusy) return;
      if (kind === "folder") uploadFolderInputRef.current?.click();
      else uploadInputRef.current?.click();
    },
    createFolder() {
      // The tree shows only without a search query; its row is at the top.
      setSearchQuery("");
      setRenamingPath(null);
      setCreatingIn(cwd);
    },
  }), [cwd, uploadBusy]);

  // A moved or renamed folder stays open under its new path.
  const remapExpanded = useCallback((from: string, to: string) => {
    setExpandedPaths((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const p of prev) {
        if (isSameOrInside(p, from)) {
          next.add(to + p.slice(from.length));
          changed = true;
        } else {
          next.add(p);
        }
      }
      return changed ? next : prev;
    });
  }, []);

  // Paths stay the explorer's own (lexical) ones: the server answers with real
  // paths, which differ under a linked cwd (`/tmp` → `/private/tmp`).
  const performMove = useCallback(async (from: string, directory: string, name: string, renamed: boolean, undo = false) => {
    const to = joinFilePath(directory, name);
    try {
      await moveFileEntry(from, directory, name);
      remapExpanded(from, to);
      onEntryMoved?.(from, to);
      setTreeRefreshKey((key) => key + 1);
      if (undo) return;
      notify({
        message: renamed
          ? t("files.renamedTo", { name })
          : t("files.movedTo", { name, directory: getRelativeFilePath(directory, cwd) || getFileName(cwd) || cwd }),
        actions: [{
          id: "undo",
          label: t("files.undo"),
          onClick: () => void performMoveRef.current(to, getFileDirectory(from), getFileName(from), renamed, true),
        }],
      });
    } catch (failure) {
      notify({ message: errorMessage(failure) });
    }
  }, [cwd, notify, onEntryMoved, remapExpanded, t]);
  const performMoveRef = useRef(performMove);
  performMoveRef.current = performMove;

  const manageApi = useMemo<FileManageApi>(() => ({
    menuPath,
    openMenu: (node, anchor, opener, change) => setMenu({ node, anchor, opener, change }),
    mobile,
    renamingPath,
    creatingIn,
    startRename: (path) => { setCreatingIn(null); setRenamingPath(path); },
    startCreateFolder: (directory) => { setRenamingPath(null); setCreatingIn(directory); },
    cancelEdit: () => { setRenamingPath(null); setCreatingIn(null); },
    submitRename: (node, name) => {
      setRenamingPath(null);
      void performMove(node.fullPath, getFileDirectory(node.fullPath), name, true);
    },
    submitCreateFolder: (directory, name) => {
      setCreatingIn(null);
      createFolder(directory, name)
        .then(() => {
          if (directory !== cwd) handleToggleExpanded(directory, true);
          setTreeRefreshKey((key) => key + 1);
        })
        .catch((failure) => notify({ message: errorMessage(failure) }));
    },
    draggingPath,
    startDrag: (path) => { setMenu(null); setDraggingPath(path); },
    endDrag: () => {
      setDraggingPath(null);
      fileDragDepthRef.current = 0;
      setFileDragActive(false);
      setDropTargetPath(null);
    },
    canDropInto: (directory) => draggingPath !== null
      && !isSameOrInside(directory, draggingPath)
      && normalizeFilePathSlashes(directory) !== normalizeFilePathSlashes(getFileDirectory(draggingPath)),
    moveInto: (directory) => {
      const from = draggingPath;
      setDraggingPath(null);
      fileDragDepthRef.current = 0;
      setFileDragActive(false);
      setDropTargetPath(null);
      if (from) void performMove(from, directory, getFileName(from), false);
    },
  }), [creatingIn, cwd, draggingPath, handleToggleExpanded, menuPath, mobile, notify, performMove, renamingPath]);

  const deleteNode = useCallback((node: FileNode) => {
    deleteFileEntry(node.fullPath, node.isDir)
      .then(() => {
        onEntryDeleted?.(node.fullPath);
        setTreeRefreshKey((key) => key + 1);
        notify({ message: t("files.deletedEntry", { name: node.name }) });
      })
      .catch((failure) => notify({ message: errorMessage(failure) }));
  }, [notify, onEntryDeleted, t]);

  const menuItems = useMemo<SidebarMenuItem[] | undefined>(() => {
    if (!menu) return undefined;
    const { node, change } = menu;
    // A changed file's row has no name field to rename in, and once deleted
    // there is only its path to give.
    const gone = change?.status === "deleted";
    return buildFileMenuItems({
      node,
      cwd,
      t,
      onAtMention,
      onCopyPath: (fullPath) => {
        void copyText(fullPath).then(
          () => notify({ message: t("files.copiedPath") }),
          (failure) => notify({ message: errorMessage(failure) }),
        );
      },
      onDownload: change ? undefined : (target) => {
        const link = document.createElement("a");
        link.href = `/api/files/${encodeFilePathForApi(target.fullPath)}?type=download`;
        link.download = target.name;
        link.click();
      },
      fileManager: gone ? null : fileManager,
      onRevealFailure: (failure) => notify({ message: failure }),
      onRename: change ? undefined : (fullPath) => {
        setCreatingIn(null);
        setRenamingPath(fullPath);
      },
      onNewFolder: (fullPath) => {
        handleToggleExpanded(fullPath, true);
        setRenamingPath(null);
        setCreatingIn(fullPath);
      },
      // As a session's Delete: Shift skips the question.
      onDelete: gone ? undefined : ({ shiftKey, keepOpen }) => {
        if (shiftKey) {
          deleteNode(node);
          return;
        }
        keepOpen();
        setMenu((current) => (current ? { ...current, askDelete: true } : current));
      },
    });
  }, [cwd, deleteNode, fileManager, handleToggleExpanded, menu, notify, onAtMention, t]);


  const resetFileDrag = useCallback(() => {
    fileDragDepthRef.current = 0;
    setFileDragActive(false);
    setDropTargetPath(null);
  }, []);

  const handleExplorerDragEnter = useCallback((event: React.DragEvent) => {
    if (draggingPath !== null && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) {
      event.preventDefault();
      fileDragDepthRef.current += 1;
      setFileDragActive(true);
      return;
    }
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    fileDragDepthRef.current += 1;
    setFileDragActive(true);
  }, [draggingPath]);

  const handleExplorerDragOver = useCallback((event: React.DragEvent) => {
    if (draggingPath !== null && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) {
      // Below the rows: the project folder.
      setDropTargetPath((prev) => (prev === null ? prev : null));
      if (!manageApi.canDropInto(cwd)) {
        event.dataTransfer.dropEffect = "none";
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      return;
    }
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    // Directory rows stop dragover propagation, so this handler only runs
    // while hovering the panel background: those uploads target the cwd.
    setDropTargetPath((prev) => (prev === null ? prev : null));
  }, [cwd, draggingPath, manageApi]);

  const handleExplorerDragLeave = useCallback(() => {
    if (fileDragDepthRef.current <= 0) return;
    fileDragDepthRef.current -= 1;
    if (fileDragDepthRef.current === 0) {
      fileDragDepthRef.current = 0;
      setFileDragActive(false);
      setDropTargetPath(null);
    }
  }, []);

  // Upstream-shaped drop entry point over the local upload pipeline: collect
  // the dropped items' files into upload entries, then run the usual check.
  const prepareUpload = useCallback((
    collect: () => Promise<CollectedUpload>,
    directory: string,
  ) => {
    void collect().then((collected) => {
      const entries: DroppedUploadEntry[] = collected.items.map(({ file, path }) => ({ file, relativePath: path }));
      if (entries.length === 0) return;
      void prepareUploadEntries(entries, directory);
    }).catch((failure) => {
      setUploadError(failure instanceof Error ? failure.message : String(failure));
    });
  }, [prepareUploadEntries]);

  // A dropped folder uploads with its subfolders; its entries were taken
  // during the drop event and are read now.
  const handleDropFiles = useCallback((directory: string, items: DroppedItem[]) => {
    resetFileDrag();
    if (items.length === 0) return;
    void prepareUpload(() => collectDroppedItems(items), directory);
  }, [prepareUpload, resetFileDrag]);

  const handleExplorerDrop = useCallback((event: React.DragEvent) => {
    if (draggingPath !== null && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) {
      event.preventDefault();
      const target = dropTargetPath ?? cwd;
      if (manageApi.canDropInto(target)) manageApi.moveInto(target);
      else manageApi.endDrag();
      return;
    }
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    handleDropFiles(dropTargetPath ?? cwd, droppedItems(event.dataTransfer));
  }, [cwd, draggingPath, dropTargetPath, handleDropFiles, manageApi]);

  const handleDropTargetChange = useCallback((path: string | null) => {
    setDropTargetPath((prev) => (prev === path ? prev : path));
  }, []);

  useEffect(() => {
    onUploadBusyChange?.(uploadBusy);
  }, [onUploadBusyChange, uploadBusy]);

  useEffect(() => () => onUploadBusyChange?.(false), [onUploadBusyChange]);

  // Declared before the cwd effect, so that one saves the set the user last saw.
  useEffect(() => {
    expandedPathsRef.current = expandedPaths;
  }, [expandedPaths]);

  // An explorer that unmounts (its cwd gone, then back) saves its folder's set too, so it comes back open.
  useEffect(() => () => {
    if (prevCwdRef.current !== null) expandedPathsByCwd.save(prevCwdRef.current, expandedPathsRef.current);
  }, []);

  useEffect(() => {
    const previousCwd = prevCwdRef.current;
    const cwdChanged = previousCwd !== cwd;
    prevCwdRef.current = cwd;

    // Swap the open directories only when cwd changes, not on refreshKey bumps.
    // The roots unmount while the new cwd loads, so each restored directory
    // mounts open and lists itself; one that is gone is never listed to look.
    // Expansion state is persisted per cwd in localStorage (survives reloads);
    // the in-memory map is the fallback for a cwd never written to storage.
    if (cwdChanged) {
      if (previousCwd !== null) expandedPathsByCwd.save(previousCwd, expandedPathsRef.current);
      const restored = readStoredExpandedPaths(cwd) ?? expandedPathsByCwd.restore(cwd);
      expandedPathsRef.current = restored;
      setExpandedPaths(restored);
      setHighlightedPaths(new Set());
      setUploadSummary(null);
      setPendingConflict(null);
      setUploadError(null);
      mutationRequestRef.current += 1;
      setContextMenu(null);
      setPendingMutation(null);
      setMutationName("");
      setMutationBusy(false);
      setMutationError(null);
      setClipboard(null);
      setLastContextEntry(null);
      setPasteConflict(null);
      setSelectedPath(null);
    }

    setLoading(cwdChanged);
    setError(null);
    let cancelled = false;
    fetchEntries(cwd, showHidden)
      .then((entries) => { if (!cancelled) setRoots(entries); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [cwd, refreshKey, treeRefreshKey, showHidden]);

  // Files changed outside pi-web (an editor, a terminal) show up once the
  // window is back in front (#1144), and a listing that failed offline once
  // the network is back.
  useEffect(() => {
    const refresh = () => setTreeRefreshKey((key) => key + 1);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Aborting a replaced request also stops its scan on the server (#1584).
    const controller = new AbortController();
    fetchGitStatus(cwd, controller.signal)
      .then((status) => {
        if (!cancelled) {
          setGitFiles(status.isGitRepository ? status.files : []);
          setGitLineStats(status.isGitRepository
            ? { additions: status.additions, deletions: status.deletions }
            : { additions: 0, deletions: 0 });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setGitFiles([]);
          setGitLineStats({ additions: 0, deletions: 0 });
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [cwd, refreshKey, treeRefreshKey]);

  useEffect(() => {
    onChangesCountChange?.(gitFiles.length);
  }, [gitFiles, onChangesCountChange]);

  useEffect(() => {
    setChangesViewMode(loadChangesViewMode());
  }, []);

  const handleToggleChangesExpanded = useCallback((path: string, open: boolean) => {
    setCollapsedChangeDirs((prev) => {
      const next = new Set(prev);
      if (open) next.delete(path); else next.add(path);
      return next;
    });
  }, []);

  const handleChangesViewModeToggle = useCallback(() => {
    setChangesViewMode((prev) => {
      const next: ChangesViewMode = prev === "list" ? "tree" : "list";
      saveChangesViewMode(next);
      return next;
    });
  }, []);

  // A load error shows in the tree below; a file operation's error has no row
  // of its own, so it rides this banner.
  const showUploadFeedback = uploadBusy || pendingConflict !== null || uploadError !== null || uploadSummary !== null
    || (mutationError !== null && !pendingMutation);

  const addUploadedFilesToChat = useCallback(() => {
    if (!uploadSummary || uploadSummary.uploaded.length === 0) return;
    onAtMentions?.(
      uploadSummary.uploaded.map((name) => ({ path: getRelativeFilePath(joinFilePath(cwd, name), cwd), isDir: false })),
    );
  }, [cwd, onAtMentions, uploadSummary]);

  const acceptsUploadDrop = useCallback((dataTransfer: DataTransfer | null) => {
    if (!dataTransfer || dataTransfer.types.includes(INTERNAL_FILE_DRAG_TYPE)) return false;
    const items = Array.from(dataTransfer.items ?? []);
    return items.some((item) => item.kind === "file");
  }, []);

  const handleDragEnter = useCallback((event: React.DragEvent) => {
    if (!acceptsUploadDrop(event.dataTransfer)) return;
    event.preventDefault();
    dropCounterRef.current += 1;
    setIsDropTarget(true);
  }, [acceptsUploadDrop]);

  const handleDragOver = useCallback((event: React.DragEvent) => {
    if (!acceptsUploadDrop(event.dataTransfer)) return;
    event.preventDefault();
  }, [acceptsUploadDrop]);

  const handleDragLeave = useCallback(() => {
    dropCounterRef.current -= 1;
    if (dropCounterRef.current <= 0) {
      dropCounterRef.current = 0;
      setIsDropTarget(false);
    }
  }, []);

  const handleDrop = useCallback(async (event: React.DragEvent) => {
    if (!acceptsUploadDrop(event.dataTransfer)) return;
    event.preventDefault();
    dropCounterRef.current = 0;
    setIsDropTarget(false);
    const { entries } = await collectDroppedUploadEntries(event.dataTransfer);
    void prepareUploadEntries(entries);
  }, [acceptsUploadDrop, prepareUploadEntries]);

  // Drop onto a specific folder node: upload into that folder instead of cwd.
  const handleFolderDrop = useCallback(async (dirPath: string, event: React.DragEvent) => {
    if (!acceptsUploadDrop(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dropCounterRef.current = 0;
    setIsDropTarget(false);
    const { entries } = await collectDroppedUploadEntries(event.dataTransfer);
    void prepareUploadEntries(entries, dirPath);
  }, [acceptsUploadDrop, prepareUploadEntries]);

  const cwdName = useMemo(() => {
    const parts = cwd.replace(/[/\\]+$/, "").split(/[/\\]/);
    return parts.filter(Boolean).pop() ?? cwd;
  }, [cwd]);

  return (
    <div
      tabIndex={0}
      onKeyDown={handleExplorerKeyDown}
      style={{ minHeight: "100%", position: "relative", outline: "none" }}
      onContextMenu={(event) => {
        if (event.target !== event.currentTarget) return;
        openContextMenu({ name: cwdName, fullPath: cwd, isDir: true, size: 0, loaded: true }, event, true);
      }}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDropTarget && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 10,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
            background: "color-mix(in srgb, var(--accent) 8%, transparent)",
            border: "2px dashed var(--border)",
            borderRadius: 6,
          }}
        >
          <span style={{ fontSize: 12, color: "var(--text-muted)", fontWeight: 600 }}>
            {t("files.dropToUpload", { name: cwdName })}
          </span>
        </div>
      )}
      <input ref={uploadInputRef} type="file" multiple hidden onChange={handleUploadInput} />
      <input ref={uploadFolderInputRef} type="file" hidden onChange={handleUploadInput} {...({ webkitdirectory: "" } as React.InputHTMLAttributes<HTMLInputElement>)} />
      {showUploadFeedback && (
        <div style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)", position: "sticky", top: 0, zIndex: 5, background: "var(--bg-panel)" }}>
        {error && (
          <div role="alert" style={{ display: "flex", alignItems: "flex-start", gap: 6, padding: "2px 0", fontSize: 11, lineHeight: 1.35, color: "var(--danger)" }}>
            <span style={{ minWidth: 0, flex: 1, overflowWrap: "anywhere" }}>{error}</span>
            <DismissButton onClick={() => setError(null)} title={t("files.dismissError")} />
          </div>
        )}
        {mutationError && !pendingMutation && (
          <div role="alert" style={{ display: "flex", alignItems: "flex-start", gap: 6, padding: "2px 0", fontSize: 11, lineHeight: 1.35, color: "var(--danger)" }}>
            <span style={{ minWidth: 0, flex: 1, overflowWrap: "anywhere" }}>{mutationError}</span>
            <DismissButton onClick={() => setMutationError(null)} title={t("files.dismissOperationError")} />
          </div>
        )}
        {uploadBusy && (
          <div role="status" aria-live="polite" aria-label={uploadPhase === "checking" ? t("files.checking") : t("files.uploading", { progress: uploadProgress })}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 14, color: "var(--text-muted)" }}>
              {uploadPhase === "checking" ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" style={{ animation: "spin 0.8s linear infinite" }} aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-5.7-8.4" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 16V4" />
                  <path d="m7 9 5-5 5 5" />
                  <path d="M5 20h14" />
                </svg>
              )}
              {uploadPhase === "uploading" && <span style={{ fontSize: 10 }}>{uploadProgress}%</span>}
            </div>
            {uploadPhase === "uploading" && (
              <div style={{ height: 3, marginTop: 4, overflow: "hidden", borderRadius: 2, background: "var(--border)" }}>
                <div style={{ width: `${uploadProgress}%`, height: "100%", background: "var(--text-muted)", transition: "width 120ms ease" }} />
              </div>
            )}
          </div>
        )}

        {pendingConflict && (
          <div role="alert" style={{ padding: 7, border: "1px solid color-mix(in srgb, #f59e0b 55%, var(--border))", borderRadius: 4, background: "color-mix(in srgb, #f59e0b 9%, var(--bg-panel))" }}>
            <div style={{ fontSize: 11, color: "var(--text)", lineHeight: 1.35, overflowWrap: "anywhere" }}>
              {t("files.conflictSummary", { count: pendingConflict.conflicts.length, countSuffix: pendingConflict.conflicts.length === 1 ? "" : "s", files: pendingConflict.conflicts.join(", ") })}
            </div>
            {pendingConflict.nonReplaceable.length > 0 && (
              <div style={{ marginTop: 3, fontSize: 10, color: "var(--warning)", lineHeight: 1.35, overflowWrap: "anywhere" }}>
                {t("files.cannotReplace", { files: pendingConflict.nonReplaceable.join(", ") })}
              </div>
            )}
            <div style={{ display: "flex", gap: 5, marginTop: 7 }}>
              <button type="button" onClick={() => void performUploadEntries(pendingConflict.entries, "overwrite", pendingConflict.targetDir)} style={{ height: 22, padding: "0 7px", border: "1px solid #ef4444", borderRadius: 4, background: "transparent", color: "#ef4444", cursor: "pointer", fontSize: 10 }}>
                {t("files.replace")}
              </button>
              <button type="button" onClick={() => void performUploadEntries(pendingConflict.entries, "skip", pendingConflict.targetDir)} style={{ height: 22, padding: "0 7px", border: "1px solid var(--border)", borderRadius: 4, background: "var(--bg-panel)", color: "var(--text)", cursor: "pointer", fontSize: 10 }}>
                {t("files.skipExisting")}
              </button>
              <button type="button" onClick={() => setPendingConflict(null)} style={{ height: 22, padding: "0 7px", border: "none", borderRadius: 4, background: "transparent", color: "var(--text-muted)", cursor: "pointer", fontSize: 10 }}>
                {t("files.cancel")}
              </button>
            </div>
          </div>
        )}

        {uploadError && (
          <div role="alert" style={{ display: "flex", alignItems: "flex-start", gap: 6, fontSize: 11, lineHeight: 1.35, color: "var(--danger)" }}>
            <span style={{ minWidth: 0, flex: 1, overflowWrap: "anywhere" }}>{uploadError}</span>
            <DismissButton onClick={() => setUploadError(null)} title={t("files.dismissError")} />
          </div>
        )}

        {uploadSummary && (
          <div aria-live="polite">
            <div style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 22, fontSize: 11 }}>
              <div style={{ minWidth: 0, flex: 1, display: "flex", alignItems: "center", gap: 8 }}>
                {uploadSummary.uploaded.length > 0 && (
                  <span title={t("files.uploadedCount", { count: uploadSummary.uploaded.length })} aria-label={t("files.uploadedCount", { count: uploadSummary.uploaded.length })} style={{ display: "flex", alignItems: "center", gap: 3, color: "var(--success)" }}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m5 12 4 4L19 6" />
                    </svg>
                    <span>{uploadSummary.uploaded.length}</span>
                  </span>
                )}
                {uploadSummary.skipped.length > 0 && (
                  <span title={t("files.skippedCount", { count: uploadSummary.skipped.length })} aria-label={t("files.skippedCount", { count: uploadSummary.skipped.length })} style={{ display: "flex", alignItems: "center", gap: 3, color: "var(--text-dim)" }}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <circle cx="12" cy="12" r="9" />
                      <path d="M8 12h8" />
                    </svg>
                    <span>{uploadSummary.skipped.length}</span>
                  </span>
                )}
                {uploadSummary.errors.length > 0 && (
                  <span title={t("files.failedCount", { count: uploadSummary.errors.length })} aria-label={t("files.failedCount", { count: uploadSummary.errors.length })} style={{ display: "flex", alignItems: "center", gap: 3, color: "var(--danger)" }}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 3 2.5 20h19L12 3Z" />
                      <path d="M12 9v4" />
                      <path d="M12 17h.01" />
                    </svg>
                    <span>{uploadSummary.errors.length}</span>
                  </span>
                )}
              </div>
              {uploadSummary.uploaded.length > 0 && onAtMentions && (
                <button
                  type="button"
                  onClick={addUploadedFilesToChat}
                  title={uploadSummary.uploaded.length === 1 ? t("files.addUploadedFile") : t("files.addAllUploadedFiles")}
                  aria-label={uploadSummary.uploaded.length === 1 ? t("files.addUploadedFile") : t("files.addAllUploadedFiles")}
                  style={{ height: 22, padding: "0 7px", display: "flex", alignItems: "center", justifyContent: "center", gap: 4, flexShrink: 0, border: "1px solid var(--border)", borderRadius: 4, background: "var(--bg-panel)", color: "var(--accent)", cursor: "pointer", fontSize: 11, fontWeight: 600, whiteSpace: "nowrap" }}
                >
                  <MentionIcon />
                  {t("files.mention")}
                </button>
              )}
              <DismissButton onClick={() => setUploadSummary(null)} title={t("files.dismissUploadResults")} />
            </div>
            {uploadSummary.errors.map((item) => (
              <div key={item.name} title={item.error} style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 3, minWidth: 0, fontSize: 10, color: "var(--danger)" }}>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }} aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 8v5" />
                  <path d="M12 17h.01" />
                </svg>
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.name}</span>
              </div>
            ))}
          </div>
        )}
        </div>
      )}

      {fileSearchOpen && (
      <div style={{ padding: "2px 8px 6px" }}>
        <div style={{ position: "relative" }}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ position: "absolute", left: 8, top: "50%", transform: "translateY(-50%)", color: "var(--text-dim)", pointerEvents: "none" }}>
            <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
          </svg>
          <input
            ref={searchInputRef}
            id="file-search-input"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                // Opens the first file as the tree shows it, as a click on it
                // would; an Enter that ends an IME composition stays the IME's.
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                event.preventDefault();
                const query = searchQuery.trim();
                if (!query) return;
                if (searchLoading || searchPathsQueryRef.current !== query) {
                  setSearchEnterQuery(query);
                  return;
                }
                const file = firstShownFile(searchRoots, (folder) => searchExpanded.has(folder.fullPath));
                if (file) onOpenFile(file.fullPath, file.name);
                return;
              }
              if (event.key !== "Escape") return;
              // Handled here: the debug panel and other document listeners leave this Escape alone.
              event.preventDefault();
              onFileSearchOpenChange?.(false);
            }}
            placeholder={t("sidebar.searchFilesPlaceholder")}
            aria-label={t("sidebar.searchFiles")}
            style={{ width: "100%", boxSizing: "border-box", padding: "6px 24px", border: "1px solid var(--border)", borderRadius: 8, outline: "none", background: "var(--bg)", color: "var(--text)", fontFamily: "var(--font-mono)", fontSize: 11 }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              title={t("sidebar.clearSearch")}
              aria-label={t("sidebar.clearSearch")}
              style={{ position: "absolute", right: 4, top: "50%", transform: "translateY(-50%)", display: "flex", alignItems: "center", justifyContent: "center", width: 18, height: 18, padding: 0, border: "none", borderRadius: 4, background: "none", color: "var(--text-dim)", cursor: "pointer" }}
              onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "var(--text)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "none"; e.currentTarget.style.color = "var(--text-dim)"; }}
            >
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M18 6 6 18" /><path d="m6 6 12 12" />
              </svg>
            </button>
          )}
        </div>
        {hasSearchQuery && (
          <div style={{ paddingTop: 3 }}>
            {searchLoading && <div role="status" style={{ padding: "6px 2px", fontSize: 10, color: "var(--text-dim)" }}>{t("sidebar.searchingFiles")}</div>}
            {!searchLoading && searchError && <div role="alert" style={{ padding: "6px 2px", fontSize: 10, color: "var(--danger)" }}>{t("i18n.networkError")}</div>}
            {!searchLoading && !searchError && searchPaths.length === 0 && <div style={{ padding: "6px 2px", fontSize: 10, color: "var(--text-dim)" }}>{t("sidebar.noMatchingFiles")}</div>}
            {!searchLoading && !searchError && searchPaths.length > 0 && (
              <div>
                {searchRoots.map((node) => (
                  <TreeNode
                    key={`${searchQuery}:${node.fullPath}`}
                    node={node}
                    depth={0}
                    cwd={cwd}
                    onOpenFile={onOpenFile}
                    onAtMention={onAtMention}
                    expandedPaths={searchExpanded}
                    onToggleExpanded={(fullPath, open) => {
                      setSearchExpanded((prev) => {
                        const next = new Set(prev);
                        if (open) next.add(fullPath); else next.delete(fullPath);
                        return next;
                      });
                    }}
                    highlightedPaths={highlightedPaths}
                    gitStatusByPath={gitStatusByPath}
                    changedDirectoryPaths={changedDirectoryPaths}
                    t={t}
                    onFolderDrop={handleFolderDrop}
                    onContextMenu={openContextMenu}
                    onInternalFolderDrop={handleInternalFolderDrop}
                    cutPath={clipboard?.mode === "cut" ? clipboard.path : null}
                    manage={manageApi}
                    onDropTargetChange={handleDropTargetChange}
                    onDropFiles={handleDropFiles}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      )}

      {!changesCollapsed && gitFiles.length > 0 && (
        <div style={{ padding: "0 4px 2px" }}>
          <div
            aria-label={t("files.changeStats", {
              count: gitFiles.length,
              additions: gitLineStats.additions,
              deletions: gitLineStats.deletions,
            })}
            style={{ display: "flex", alignItems: "center", gap: 6, height: 24, padding: "0 6px 0 10px", fontSize: 12 }}
          >
            <span style={{ color: "var(--text-dim)" }}>
              {t("files.changedCount", { count: gitFiles.length })}
            </span>
            <span style={{ color: GIT_STATUS_COLORS.added, fontFamily: "var(--font-mono)" }}>+{gitLineStats.additions}</span>
            <span style={{ color: GIT_STATUS_COLORS.deleted, fontFamily: "var(--font-mono)" }}>-{gitLineStats.deletions}</span>
            <span style={{ flex: 1 }} />
            <button
              type="button"
              onClick={handleChangesViewModeToggle}
              title={changesViewMode === "list" ? t("files.viewAsTree") : t("files.viewAsList")}
              aria-label={changesViewMode === "list" ? t("files.viewAsTree") : t("files.viewAsList")}
              aria-pressed={changesViewMode === "tree"}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                width: 22,
                height: 22,
                padding: 0,
                border: "none",
                borderRadius: 4,
                background: "transparent",
                color: "var(--text-dim)",
                cursor: "pointer",
                flexShrink: 0,
              }}
              onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "var(--text)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "var(--text-dim)"; }}
            >
              <ChangesViewToggleIcon mode={changesViewMode} />
            </button>
          </div>
          {changesViewMode === "tree" ? (
            <ChangesTreeRows
              nodes={changesTree}
              depth={0}
              cwd={cwd}
              statusByPath={changesByRelativePath}
              collapsedPaths={collapsedChangeDirs}
              onToggleExpanded={handleToggleChangesExpanded}
              onOpenFile={onOpenFile}
              onAtMention={onAtMention}
              t={t}
            />
          ) : (
            gitFiles.map((status) => (
              <ChangeRow
                key={status.filePath}
                status={status}
                cwd={cwd}
                onOpenFile={onOpenFile}
                onAtMention={onAtMention}
                t={t}
              />
            ))
          )}
        </div>
      )}

      {(changesCollapsed || gitFiles.length === 0) && (!fileSearchOpen || !hasSearchQuery) && (
        <div
          style={{ padding: "2px 4px" }}
          onContextMenu={(event) => openContextMenu({ name: cwdName, fullPath: cwd, isDir: true, size: 0, loaded: true }, event, true)}
        >
          {loading ? (
            <div style={{ padding: "8px 12px", fontSize: 11, color: "var(--text-dim)" }}>{t("files.loading")}</div>
          ) : error ? (
            <div style={{ padding: "8px 12px", fontSize: 11, color: "var(--danger)" }}>{error}</div>
          ) : (
            roots.map((node) => (
              <TreeNode
                key={node.fullPath}
                node={node}
                depth={0}
                cwd={cwd}
                onOpenFile={onOpenFile}
                onAtMention={onAtMention}
                expandedPaths={expandedPaths}
                onToggleExpanded={handleToggleExpanded}
                refreshToken={refreshToken}
                highlightedPaths={highlightedPaths}
                gitStatusByPath={gitStatusByPath}
                changedDirectoryPaths={changedDirectoryPaths}
                showHidden={showHidden}
                t={t}
                onFolderDrop={handleFolderDrop}
                onContextMenu={openContextMenu}
                onInternalFolderDrop={handleInternalFolderDrop}
                cutPath={clipboard?.mode === "cut" ? clipboard.path : null}
                selectedPath={selectedPath}
                onSelect={revealAndSelect}
                manage={manageApi}
                renaming={renamingPath !== null}
                onDropTargetChange={handleDropTargetChange}
                onDropFiles={handleDropFiles}
              />
            ))
          )}
          {!loading && !error && roots.length === 0 && (
            <div style={{ padding: "8px 12px", fontSize: 11, color: "var(--text-dim)" }}>
              {t("files.noFiles")}
            </div>
          )}
        </div>
      )}
      {contextMenu && (() => {
        const target = contextMenu.target;
        const siblingDirectoryNode: FileNode = contextMenu.isRoot
          ? target
          : { name: getFileName(getFileDirectory(target.fullPath)), fullPath: getFileDirectory(target.fullPath), isDir: true, size: 0, loaded: true };
        return (
          <div ref={contextMenuRef} data-file-explorer-menu data-last-context-entry={lastContextEntry?.path ?? ""} role="menu" style={{ position: "fixed", zIndex: 30, top: contextMenu.y, left: contextMenu.x, minWidth: 190, padding: 4, border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-panel)", boxShadow: "0 8px 20px rgba(0,0,0,.2)" }}>
            <MenuItemButton icon={<MenuIconFilePlus />} disabled={mutationBusy} label={t(contextMenu.isRoot ? "files.newFileInside" : "files.newFileSibling")} onClick={() => { setPendingMutation({ type: "create-file", target: siblingDirectoryNode }); setMutationName(""); setContextMenu(null); }} />
            <MenuItemButton icon={<MenuIconFolderPlus />} disabled={mutationBusy} label={t(contextMenu.isRoot ? "files.newFolderInside" : "files.newFolderSibling")} onClick={() => { setPendingMutation({ type: "create-directory", target: siblingDirectoryNode }); setMutationName(""); setContextMenu(null); }} />
            {target.isDir && !contextMenu.isRoot && (
              <>
                <MenuItemButton icon={<MenuIconFilePlus />} disabled={mutationBusy} label={t("files.newFileInside")} onClick={() => { setPendingMutation({ type: "create-file", target }); setMutationName(""); setContextMenu(null); }} />
                <MenuItemButton icon={<MenuIconFolderPlus />} disabled={mutationBusy} label={t("files.newFolderInside")} onClick={() => { setPendingMutation({ type: "create-directory", target }); setMutationName(""); setContextMenu(null); }} />
              </>
            )}
            {!contextMenu.isRoot && (
              <>
                <MenuSeparator />
                <MenuItemButton icon={<MenuIconCopy />} disabled={mutationBusy} label={t("files.copy")} onClick={() => { setClipboard({ path: target.fullPath, mode: "copy" }); setContextMenu(null); }} />
                <MenuItemButton icon={<MenuIconScissors />} disabled={mutationBusy} label={t("files.cut")} onClick={() => { setClipboard({ path: target.fullPath, mode: "cut" }); setContextMenu(null); }} />
                <MenuItemButton icon={<MenuIconPencil />} disabled={mutationBusy} label={t("files.rename")} onClick={() => { setPendingMutation({ type: "rename", target }); setMutationName(target.name); setContextMenu(null); }} />
              </>
            )}
            {target.isDir && (
              <MenuItemButton icon={<MenuIconPaste />} disabled={mutationBusy || !clipboard} label={t("files.paste")} onClick={() => { const entry = clipboard; setContextMenu(null); if (entry) void performPaste(entry.mode, entry.path, target.fullPath, "error"); }} />
            )}
            {!contextMenu.isRoot && (
              <>
                <MenuSeparator />
                <MenuItemButton icon={<MenuIconTrash />} danger disabled={mutationBusy} label={t("files.delete")} onClick={() => { const confirmKey = target.isDir ? "files.confirmDeleteDirectory" : "files.confirmDelete"; if (window.confirm(t(confirmKey, { name: target.name }))) void executeMutation("delete", target); }} />
              </>
            )}
          </div>
        );
      })()}
      {pendingMutation && (
        <div role="dialog" aria-modal="true" aria-label={pendingMutation.type === "rename" ? t("files.rename") : t("files.create")} style={{ position: "fixed", inset: 0, zIndex: 31, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,.35)" }}>
          <form onSubmit={(event) => { event.preventDefault(); const type = pendingMutation.type; const target = type === "rename" ? pendingMutation.target : { ...pendingMutation.target, fullPath: pendingMutation.target.fullPath }; void executeMutation(type, target, { name: mutationName }); }} onKeyDown={(event) => { if (event.key === "Escape") setPendingMutation(null); }} style={{ width: 320, padding: 16, borderRadius: 8, border: "1px solid var(--border)", background: "var(--bg)" }}>
            <label htmlFor="file-mutation-name" style={{ display: "block", marginBottom: 8, color: "var(--text)", fontSize: 13 }}>{t("files.fileName")}</label>
            <input id="file-mutation-name" autoFocus value={mutationName} onChange={(event) => setMutationName(event.target.value)} style={{ width: "100%", boxSizing: "border-box", padding: "7px 8px", border: "1px solid var(--border)", borderRadius: 4, background: "var(--bg-panel)", color: "var(--text)" }} />
            {pendingMutation && mutationError && (
              <div role="alert" style={{ marginTop: 8, color: "var(--danger)", fontSize: 11 }}>{mutationError}</div>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}><button type="button" onClick={() => setPendingMutation(null)} disabled={mutationBusy}>{t("i18n.cancel")}</button><button type="submit" disabled={mutationBusy || !mutationName.trim()}>{pendingMutation.type === "rename" ? t("files.rename") : t("files.create")}</button></div>
          </form>
        </div>
      )}
      {pasteConflict && (
        <div role="dialog" aria-modal="true" aria-label={t("files.conflictTitle")} style={{ position: "fixed", inset: 0, zIndex: 31, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,.35)" }}>
          <div onKeyDown={(event) => { if (event.key === "Escape") setPasteConflict(null); }} style={{ width: 320, padding: 16, borderRadius: 8, border: "1px solid var(--border)", background: "var(--bg)" }}>
            <div style={{ marginBottom: 6, color: "var(--text)", fontSize: 13, fontWeight: 600 }}>{t("files.conflictTitle")}</div>
            <div style={{ color: "var(--text-muted)", fontSize: 12, lineHeight: 1.4, overflowWrap: "anywhere" }}>{t("files.conflictMessage", { name: pasteConflict.name, directory: getFileName(pasteConflict.destinationDirectory) || pasteConflict.destinationDirectory })}</div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
              <button type="button" disabled={mutationBusy} onClick={() => setPasteConflict(null)}>{t("i18n.cancel")}</button>
              <button type="button" disabled={mutationBusy} onClick={() => { const conflict = pasteConflict; setPasteConflict(null); void performPaste(conflict.type === "copy" ? "copy" : "cut", conflict.sourcePath, conflict.destinationDirectory, "keep-both"); }}>{t("files.conflictKeepBoth")}</button>
              <button type="button" disabled={mutationBusy} onClick={() => { const conflict = pasteConflict; setPasteConflict(null); void performPaste(conflict.type === "copy" ? "copy" : "cut", conflict.sourcePath, conflict.destinationDirectory, "overwrite"); }}>{t("files.conflictOverwrite")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
