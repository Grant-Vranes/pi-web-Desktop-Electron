import { randomBytes, randomUUID } from "crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "fs";
import { dirname } from "path";
import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { forkSessionName, sessionDisplayTitle } from "./session-fork-name";
import { scanSessionFileInfo } from "./session-list-scanner";
import { readSubagentRun } from "./subagents";
import { SIDE_BOUNDARY_MESSAGE_TYPE, SIDE_SESSION_NAME } from "./session-family";
import { writeUnflushedSession } from "./session-file-write";
import { createSessionToolSelectionEntry, readSessionToolSelection } from "./session-tool-selection";
import { createSideBoundaryEntry, createSideMetadataEntry, hasSideMetadata, readSideRelation, SIDE_META_TYPE, sideExecutableToolNames } from "./side-session";
import { writeSessionFileAtomicSync } from "./atomic-file";

/**
 * The sidebar's Fork: pi's `/clone` (a copy of the current branch, positioned
 * at its leaf) done on disk, so it never needs, starts or touches an
 * AgentSession and works while the source runs. Unlike `/clone`, the copy is
 * named: the source's title plus a short random suffix (session-fork-name.ts).
 */

export type SessionForkRefusal = "not_found" | "unsaved" | "empty" | "subagent" | "not-side" | "cwd-invalid" | "cwd-exists";

export class SessionForkError extends Error {
  constructor(readonly code: SessionForkRefusal, message: string) {
    super(message);
    this.name = "SessionForkError";
  }
}

/** The session list's first message for a session with no user text (scanSessionFileInfo()). */
const NO_USER_TEXT = "(no messages)";

/**
 * The title the sidebar shows for the source, read as the session list reads
 * its row: the newest `session_info` name in the file, else its first user
 * message. Null when the source has neither (shell-only, or only images from
 * its user): the list's "(no messages)" placeholder is no title to keep, and
 * the copy is left unnamed, to take its first real message as pi's `/clone`
 * would. Undefined when the file cannot be read (not written yet) or the
 * title is blank.
 */
export async function readForkSourceTitle(sourcePath: string): Promise<string | null | undefined> {
  const scanned = await scanSessionFileInfo(sourcePath);
  if (!scanned) return undefined;
  if (!scanned.name && scanned.firstMessage === NO_USER_TEXT) return null;
  return sessionDisplayTitle(scanned).trim() || undefined;
}

/**
 * Copies the branch that ends at the leaf into a new session file beside the
 * source (same directory and cwd, header `parentSession` = the source) and
 * names the copy after `sourceTitle` (readForkSourceTitle(); without one, or
 * with a blank one, after the source's id, as a row with no title shows it)
 * plus 4 random hex digits; `sourceTitle` null leaves the copy unnamed.
 * `liveLeafId` is an open wrapper's leaf (null: its leaf was reset before the
 * first entry); undefined means the file's own leaf, its last entry.
 *
 * Only entries already on disk are copied: pi appends each finished entry
 * synchronously in this process, so a run in progress contributes what it has
 * finished. Opens its own SessionManager, because createBranchedSession()
 * repoints the instance it runs on: never the cached reader of
 * openSessionManager() nor a wrapper's. The name is a `session_info` entry
 * appended on that instance, as a rename appends one, so only the copy gets
 * it. pi's open-time migration may rewrite an old-version source, as viewing
 * it does; the source is otherwise unchanged.
 */
export function forkSessionBranch(
  sourcePath: string,
  liveLeafId?: string | null,
  sourceTitle?: string | null,
): { sessionId: string; path: string; name: string | undefined } {
  return copySessionBranch(sourcePath, liveLeafId, (manager) => (sourceTitle === null ? undefined : forkSessionName(
    sourceTitle?.trim() || manager.getSessionId().slice(0, 12),
    randomBytes(2).toString("hex"),
    typeof manager.getHeader()?.parentSession === "string",
  )), "strip");
}

/**
 * The same copy as a side chat (ADR 0007, `lib/side-session.ts`): the metadata
 * entry goes directly after the header, where the list's bounded head read
 * finds it, with the first copied entry chained under it, and the hidden
 * boundary message goes last, as the new leaf. The source may itself be a side
 * chat (side chats nest): its copy starts with the inherited relation entry, so
 * the new one is written before it and re-chains it underneath — the file's
 * first side entry stays the chat's own, naming the side chat it was forked
 * from, and the inherited boundary stays mid-history where the source's chat
 * started. A parent reads its tool pin from
 * the whole file, and the copy holds one branch, so the pin is written again
 * before the boundary: one set on another branch still binds the side chat. The
 * copy is brand new and has no wrapper yet, so this is the only rewrite it ever
 * gets.
 */
export function createSideSession(
  sourcePath: string,
  liveLeafId?: string | null,
  name: string = SIDE_SESSION_NAME,
): { sessionId: string; path: string } {
  const copy = copySessionBranch(sourcePath, liveLeafId, () => name, "keep");
  const [header, first, ...rest] = readFileSync(copy.path, "utf8").trimEnd().split("\n");
  const firstEntry = JSON.parse(first) as { parentId?: string | null };
  const metadata = createSideMetadataEntry(copy.sourceSessionId, `side-${randomUUID()}`, firstEntry.parentId ?? null);
  firstEntry.parentId = metadata.id;
  const leaf = JSON.parse(rest.at(-1) ?? first) as { id: string };
  const pin = copy.toolSelection && createSessionToolSelectionEntry(copy.toolSelection, `side-tools-${randomUUID()}`, leaf.id);
  // The tools the side chat may run, so the boundary message names them
  // (its request sends the parent's full loadout instead, ADR 0007).
  const permittedTools = sideExecutableToolNames(copy.toolSelection, copy.branchSystemMessages);
  const boundary = createSideBoundaryEntry(`side-boundary-${randomUUID()}`, pin?.id ?? leaf.id, permittedTools);
  const added = [...(pin ? [pin] : []), boundary].map((entry) => JSON.stringify(entry));
  writeFileSync(copy.path, [header, JSON.stringify(metadata), JSON.stringify(firstEntry), ...rest, ...added].join("\n") + "\n", { encoding: "utf8" });
  return { sessionId: copy.sessionId, path: copy.path };
}

/**
 * pi's Fork for a session whose folder is gone (pi 1.5.2, `switchToForkedSession()`):
 * `SessionManager.forkFrom()` copies the whole file, every branch and its
 * `session_info` names, into a new session of `targetCwd`, filed under that
 * folder's session directory, header `parentSession` = the source. The source
 * stays as it was. Like the sidebar's Fork, it runs on disk with no runtime,
 * and refuses what that refuses: a subagent's metadata would fold the copy
 * into a family it no longer belongs to. A side chat's copy detaches instead
 * (stripSideFromSessionCopy()): the side metadata and boundary messages go, so
 * it reads as a fork of the side chat. Offered only where pi
 * offers it: a source whose own folder still exists is refused (`cwd-exists`).
 */
export function forkSessionIntoCwd(sourcePath: string, targetCwd: string): { sessionId: string; path: string } {
  if (!existsSync(sourcePath)) throw new SessionForkError("not_found", "Session not found");
  let isDirectory = false;
  try {
    isDirectory = statSync(targetCwd).isDirectory();
  } catch {
    // Missing or unreadable: refused below.
  }
  if (!isDirectory) throw new SessionForkError("cwd-invalid", `Directory does not exist: ${targetCwd}`);

  const source = SessionManager.open(sourcePath);
  const sourceCwd = source.getCwd();
  if (sourceCwd && existsSync(sourceCwd)) {
    throw new SessionForkError("cwd-exists", `The session's folder still exists: ${sourceCwd}`);
  }
  const entries = source.getEntries();
  if (readSubagentRun(entries, "", sourcePath)) {
    throw new SessionForkError("subagent", "A subagent session cannot be forked");
  }
  const sideRelation = readSideRelation(entries);
  if (!entries.some((entry) => entry.type === "message")) {
    throw new SessionForkError("empty", "Nothing to fork: the session has no messages");
  }

  const fork = SessionManager.forkFrom(sourcePath, targetCwd);
  const path = fork.getSessionFile();
  if (!path || !existsSync(path)) throw new Error("Failed to fork the session");
  if (sideRelation) stripSideFromSessionCopy(path);
  return { sessionId: fork.getSessionId(), path };
}

function copySessionBranch(
  sourcePath: string,
  liveLeafId: string | null | undefined,
  nameFor: (source: SessionManager) => string | undefined,
  sideSource: "keep" | "strip",
): { sessionId: string; path: string; name: string | undefined; sourceSessionId: string; toolSelection: string[] | undefined; branchSystemMessages: ReturnType<typeof collectBranchSystemMessages> } {
  const live = liveLeafId !== undefined;
  // SessionManager.open() of a missing path silently starts an empty session.
  if (!existsSync(sourcePath)) {
    throw live
      ? new SessionForkError("unsaved", "This session has not been saved yet. Send a message before forking it.")
      : new SessionForkError("not_found", "Session not found");
  }
  // The copy goes beside the source, where its family is. Since pi 1.8, open()
  // without a session directory files new sessions under the cwd's default one.
  const manager = SessionManager.open(sourcePath, dirname(sourcePath));
  const leafId = live ? liveLeafId : manager.getLeafId();
  if (!leafId) throw new SessionForkError("empty", "Nothing to fork: the session has no messages");
  // The wrapper's leaf is an entry not written yet.
  if (!manager.getEntry(leafId)) {
    throw new SessionForkError("unsaved", "This session has not been saved yet. Send a message before forking it.");
  }

  const branch = manager.getBranch(leafId);
  // A copy carrying a subagent's metadata would be read as that subagent and
  // folded, out of sight, into its parent's family.
  if (readSubagentRun(branch, "", sourcePath)) {
    throw new SessionForkError("subagent", "A subagent session cannot be forked");
  }
  // A side chat is forked by detaching (ADR 0007): the copy drops the side
  // metadata and the boundary messages, so the parent's context shows as its
  // own history and it reads as a fork of the side chat. createSideSession
  // keeps them instead: a side chat of a side chat is still one.
  const sideRelation = readSideRelation(branch);
  if (!branch.some((entry) => entry.type === "message")) {
    throw new SessionForkError("empty", "Nothing to fork: the session has no messages");
  }

  // Read before createBranchedSession() repoints the instance to the copy.
  const name = nameFor(manager);
  const sourceSessionId = manager.getSessionId();
  const toolSelection = readSessionToolSelection(manager.getEntries());
  const branchSystemMessages = collectBranchSystemMessages(branch);
  const path = manager.createBranchedSession(leafId);
  // Appended to the copy's file; a shell-only copy keeps it in memory until
  // it is written below.
  if (name) manager.appendSessionInfo(name);
  if (path && !existsSync(path)) {
    // pi writes the copy only once it has a user or assistant message; a
    // shell-only branch (pi-web keeps those sessions) is written here.
    writeUnflushedSession(manager, path);
  }
  if (!path || !existsSync(path)) throw new Error("Failed to fork the session");
  if (sideRelation && sideSource === "strip") stripSideFromSessionCopy(path);
  return { sessionId: manager.getSessionId(), path, name, sourceSessionId, toolSelection, branchSystemMessages };
}

/** The branch's system messages: they carry the prompt and the tool loadout. */
function collectBranchSystemMessages(branch: ReturnType<SessionManager["getBranch"]>) {
  return branch.flatMap((entry) => (entry.type === "message" && entry.message.role === "system" ? [entry.message] : []));
}

/**
 * The entries without their `pi-web:side` metadata entries and hidden boundary
 * messages, what they chained together re-chained directly: a removed entry's
 * children chain to its nearest surviving ancestor, so the path from the first
 * copied entry to the leaf resolves the same without them.
 */
function withoutSideEntries(entries: readonly SessionEntry[]): SessionEntry[] {
  const removedIds = new Set(entries.flatMap((entry) => (
    (entry.type === "custom" && entry.customType === SIDE_META_TYPE)
    || (entry.type === "custom_message" && entry.customType === SIDE_BOUNDARY_MESSAGE_TYPE)
  ) ? [entry.id] : []));
  if (removedIds.size === 0) return [...entries];

  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const resolvedParentOf = new Map<string, string | null>();
  const resolveParent = (id: string | null): string | null => {
    while (id !== null && removedIds.has(id)) {
      const cached = resolvedParentOf.get(id);
      if (cached !== undefined) return cached;
      const parent = byId.get(id)?.parentId ?? null;
      const resolved = typeof parent === "string" ? resolveParent(parent) : null;
      resolvedParentOf.set(id, resolved);
      return resolved;
    }
    return id;
  };

  return entries
    .filter((entry) => !removedIds.has(entry.id))
    .map((entry) => {
      if (typeof entry.parentId === "string" && removedIds.has(entry.parentId)) {
        return { ...entry, parentId: resolveParent(entry.parentId) };
      }
      return entry;
    });
}

/**
 * A copy taken from a side chat must not read as one (ADR 0007): the
 * `pi-web:side` metadata entries and the hidden boundary messages are
 * rewritten out of the copy (withoutSideEntries()), so the inherited history
 * shows as its own and it reads as a fork of the side chat it came from. The
 * source is untouched; the copy is brand new, so this is the only rewrite it
 * ever gets. The side entries may be absent (a branch compacted past the
 * boundary): the copy is left as it is.
 */
export function stripSideFromSessionCopy(copyPath: string): void {
  const raw = readFileSync(copyPath, "utf8");
  const lines = raw.split("\n");
  const header = lines[0] ? JSON.parse(lines[0]) as { type?: string } : undefined;
  if (header?.type !== "session") throw new Error("Not a pi session file");
  const entries: SessionEntry[] = [];
  for (const line of lines.slice(1)) {
    if (!line) continue;
    entries.push(JSON.parse(line) as SessionEntry);
  }
  const kept = withoutSideEntries(entries);
  if (kept.length === entries.length) return;
  writeSessionFileAtomicSync(copyPath, [lines[0], ...kept.map((entry) => JSON.stringify(entry))].join("\n") + (raw.endsWith("\n") ? "\n" : ""));
}

/**
 * Promote a side chat to a visible fork of its parent (ADR 0007's follow-up):
 * the file rewritten without its `pi-web:side` metadata entry and its hidden
 * boundary message, what they chained together re-chained directly. The copy
 * then reads as what it already was on disk: a branch of the parent under a
 * header `parentSession` (`createBranchedSession()` wrote it), so the list
 * shows it as a fork and reopening starts a normal session, without the side
 * tool policy. The pins stay: ones the branch copied, as any fork carries
 * them, and the creation one, which holds the parent's preset until the Tools
 * panel changes it. The boundary note goes because it says which tools the
 * side chat runs — untrue the moment it is not one.
 *
 * The wrapper must be shut down first (the route does, and refuses a run):
 * a live wrapper keeps the metadata and policy in memory, and pi would append
 * to a file whose head this rewrite moves. Ids and the entry order are kept;
 * only the removed lines go, so a killed write costs the promotion, not the
 * session (atomic-file.ts).
 */
export function promoteSideSession(sessionPath: string): void {
  const raw = readFileSync(sessionPath, "utf8");
  const lines = raw.split("\n");
  const header = lines[0] ? JSON.parse(lines[0]) as { type?: string } : undefined;
  if (header?.type !== "session") throw new Error("Not a pi session file");
  const entries: SessionEntry[] = [];
  for (const line of lines.slice(1)) {
    if (!line) continue;
    entries.push(JSON.parse(line) as SessionEntry);
  }
  if (!hasSideMetadata(entries)) throw new SessionForkError("not-side", "This session is not a side chat");

  const kept = withoutSideEntries(entries);
  writeSessionFileAtomicSync(sessionPath, [lines[0], ...kept.map((entry) => JSON.stringify(entry))].join("\n") + (raw.endsWith("\n") ? "\n" : ""));
}
