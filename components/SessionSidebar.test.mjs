import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";
import ts from "typescript";
import vm from "node:vm";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { getSessionListIndices, sameIdsOr } = await jiti.import("./SessionSidebar.tsx");

const source = await readFile(new URL("./SessionSidebar.tsx", import.meta.url), "utf8");
const globalStyles = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
const sidebarStyles = await readFile(new URL("../app/sidebar.css", import.meta.url), "utf8");
const sessionItemSource = source.slice(source.indexOf("function SessionItem("));

/** The source between two anchors: a callback's body, for running it alone. */
function between(startAnchor, endAnchor) {
  const start = source.indexOf(startAnchor);
  const end = source.indexOf(endAnchor, start + startAnchor.length);
  assert.notEqual(start, -1, `${startAnchor} not found`);
  assert.notEqual(end, -1, `${endAnchor} not found after ${startAnchor}`);
  return source.slice(start, end);
}

test("scrolling keeps the focused session and the viewport mounted without expanding the whole window", () => {
  for (const [scrollTop, focusedIndex] of [[0, 1999], [10000, 0]]) {
    const indices = getSessionListIndices(2000, scrollTop, 335, focusedIndex);
    const firstVisible = Math.floor(scrollTop / 54);
    const lastVisible = Math.ceil((scrollTop + 335) / 54) - 1;
    for (let index = firstVisible; index <= lastVisible; index++) assert.ok(indices.includes(index));
    assert.ok(indices.includes(focusedIndex));
    assert.equal(indices.length, 24);
    assert.equal(new Set(indices).size, indices.length);
    assert.deepEqual(indices, [...indices].sort((a, b) => a - b));
  }
  assert.equal(getSessionListIndices(2000, 0, 335, 3).length, 23);
  const blurred = getSessionListIndices(2000, 10000, 335);
  assert.equal(blurred.length, 23);
  assert.ok(!blurred.includes(0));
});

test("session windows stay valid after a project shrinks and before the viewport is measured", () => {
  assert.deepEqual(getSessionListIndices(5, 80000, 335, 1999), [0, 1, 2, 3, 4]);
  assert.deepEqual(getSessionListIndices(0, 80000, 335, 1999), []);
  assert.equal(getSessionListIndices(2000, 0, 0).length, 28);
});

test("a deleted session's stored draft goes with it, only once the server deleted it", async () => {
  const anchor = "}, [session.id, session.transient, onDeleted]);";
  const start = source.indexOf("const performDelete = useCallback(async () => {");
  const end = source.indexOf(anchor, start);
  assert.ok(start !== -1 && end !== -1);
  const body = source.slice(start, end + anchor.length)
    .replace(/^const performDelete = useCallback\(async \(\) => \{/, "")
    .replace(/\}, \[session\.id, session\.transient, onDeleted\]\);$/, "");
  const code = ts.transpileModule(`(async () => { ${body} })`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  for (const ok of [true, false]) {
    const cleared = [];
    const deleted = [];
    const performDelete = vm.runInNewContext(code, {
      useCallback: (callback) => callback,
      session: { id: "main", transient: false },
      setConfirmDelete() {},
      setDeleting() {},
      fetch: async () => ({ ok }),
      clearDraft: (id) => cleared.push(id),
      onDeleted: (id) => deleted.push(id),
    });
    await performDelete();
    assert.deepEqual(cleared, ok ? ["main"] : []);
    assert.deepEqual(deleted, ["main"]);
  }
});

test("resizes the file explorer against the sessions from a vertical separator", () => {
  assert.match(source, /axis: "vertical"/);
  assert.match(source, /cssVariable: "--sidebar-files-height"/);
  assert.match(source, /growthDirection: "up"/);
  assert.match(source, /persistClamp: false/);
  assert.match(source, /storageKey: "pi-web:sidebar-files-height"/);
  assert.match(source, /Math\.round\(available \/ 2\)/);
  assert.match(source, /ref=\{explorerSectionRef\}[\s\S]*?id="sidebar-explorer-section"/);
  assert.match(source, /data-resize-handle="sidebar-files"/);
  assert.match(source, /sidebar-explorer-resize-handle/);
  assert.match(source, /t\("sidebar\.resizeFiles"\)/);
  assert.match(source, /var\(--sidebar-files-height, 320px\)/);
  assert.match(source, /minHeight: explorerOpen \? EXPLORER_PANE_MIN_HEIGHT : 0/);
  assert.match(sidebarStyles, /\.panel-resize-handle\.sidebar-files-resize-handle \{[^}]*cursor: row-resize/);
  assert.match(sidebarStyles, /\.panel-resize-handle\.sidebar-explorer-resize-handle \{[^}]*margin: -4px 0 -8px/);
});

test("only Shift+click bypasses session deletion confirmation", () => {  assert.match(
    sessionItemSource,
    /const handleDeleteClick[\s\S]*?if \(e\.shiftKey\) \{\s*void performDelete\(\);\s*\} else \{\s*setConfirmDelete\(true\);/,
  );
});

test("does not register row-level session deletion shortcuts", () => {
  assert.doesNotMatch(sessionItemSource, /const handleKeyDown/);
  assert.doesNotMatch(sessionItemSource, /onKeyDown=\{handleKeyDown\}/);
  assert.doesNotMatch(sessionItemSource, /tabIndex=\{0\}/);
});

test("polls running sessions only while the tab is visible", () => {
  assert.doesNotMatch(source, /new EventSource\("\/api\/agent\/running\/events"\)/);
  assert.match(source, /fetch\("\/api\/agent\/running"/);
  assert.match(source, /document\.visibilityState !== "visible"/);
  assert.match(source, /document\.addEventListener\("visibilitychange", onVisibilityChange\)/);
});

test("exposes the polled running-session set to the shell", () => {
  assert.match(source, /onRunningSessionIdsChange\?: \(ids: Set<string>\) => void/);
  assert.match(source, /onRunningSessionIdsChange\?\.\(runningSessionIds\)/);
});

test("exposes the loaded session catalog to the shell", () => {
  assert.match(source, /onSessionsChange\?: \(sessions: SessionInfo\[\]\) => void/);
  assert.match(source, /onSessionsChange\?\.\(allSessions\)/);
});

test("subagent completion stays silent and never becomes unread", () => {
  assert.match(source, /completionNotificationSuppressedSessionIds\?: string\[\]/);
  assert.match(
    source,
    /completedWithNotifications = finishedInBackground\.filter\([\s\S]*?!previousSuppressedCompletionSessionIdsRef\.current\.has\(id\)[\s\S]*?!knownSubagentIds\.has\(id\)/,
  );
  assert.match(source, /completedWithNotifications\.forEach\(\(id\) => next\.add\(id\)\)/);
  assert.match(source, /if \(completedWithNotifications\.length > 0\) \{[\s\S]*?const since = Date\.now\(\) - 2 \* RUNNING_SESSIONS_POLL_MS;[\s\S]*?onBackgroundTaskDone\?\.\(completedWithNotifications, since\)/);
  assert.match(
    source,
    /filter\(\(session\) => !isHiddenRelation\(session\.relation\)\)[\s\S]*?unreadEligibleIds\.has\(id\)/,
  );
});

test("includes project activity counts in accessible labels", () => {
  assert.match(
    source,
    /aria-label=\{`\$\{t\("sidebar\.agentRunning"\)\} \(\$\{activity\.running\}\)`\}/,
  );
  assert.match(
    source,
    /aria-label=\{`\$\{t\("sidebar\.newSessionActivity"\)\} \(\$\{activity\.unread\}\)`\}/,
  );
});

test("formats session timestamps with the active locale", () => {
  assert.match(source, /import \{ calendarDaysAgo, formatSessionTimestamp, formatDayLabel \} from "@\/lib\/i18n\/format"/);
  assert.match(sessionItemSource, /const \{ locale, t \} = useI18n\(\)/);
  assert.match(sessionItemSource, /formatSessionTimestamp\(session\.modified, locale\)/);
});

test("does not persist an unchanged fallback title ending in whitespace", () => {
  assert.match(
    sessionItemSource,
    /const name = renameValue\.trim\(\);[\s\S]*?if \(renameValue === title \|\| name === \(session\.name \?\? ""\)\) return;/,
  );
});

test("offers the downstream context-menu hook only on a normal session row", () => {
  assert.match(sessionItemSource, /const handleContextMenu[\s\S]*?dispatchSessionRowContextMenu\(\{/);
  assert.match(
    sessionItemSource,
    /onContextMenu=\{confirmDelete \|\| renaming \? undefined : handleContextMenu\}/,
  );
});

test("lifecycle refreshes bypass the cache while cross-window polling reuses it", () => {
  assert.match(source, /function sessionListUrl\(summary: boolean, force: boolean\)/);
  assert.match(source, /if \(summary\) return "\/api\/sessions\?summary=1"/);
  assert.match(source, /if \(force\) return "\/api\/sessions\?force=1"/);
  assert.match(source, /cache: "no-store"/);
  // First paint uses the cheap summary listing, then hydrates after a delay.
  assert.match(source, /loadSessions\(true, false, true\)/);
  assert.match(source, /setTimeout\(\(\) => \{[\s\S]*?void loadSessions\(false, true\)/);
  assert.match(source, /data\.sessionListVersion !== sessionListVersionRef\.current[\s\S]*?await loadSessions\(\)/);
  // Local change kept over upstream: the manual refresh ToolbarIconButton with
  // green feedback stays in the conversations actions row, alongside upstream's
  // lifecycle refreshes.
  assert.match(source, /sessionRefreshDone/);
  assert.match(source, /loadSessions\(false, true\);[\s\S]*?onBackgroundTaskDone/);
});

test("does not expose disk-backed actions for transient sessions", () => {
  assert.match(sessionItemSource, /if \(session\.transient\) return;/);
  assert.match(sessionItemSource, /\{hovered && !session\.transient && \(/);
});

test("hides subagent rows and aggregates their state into the main session row", () => {
  assert.match(source, /const sessionFamilies = listSessionFamilies\(tabSessions\)/);
  assert.match(source, /familySessions\.some\(\(session\) => session\.id === selectedSessionId\)/);
  assert.match(source, /familySessions\.some\(\(session\) => runningSessionIds\.has\(session\.id\)\)/);
  assert.doesNotMatch(source, /function SessionTreeItem/);
});

test("offers a bulk expand/collapse toggle for the current tab's day groups", () => {
  // Smart toggle: "expand all" while any group is collapsed, "collapse all"
  // once everything is expanded. The decision and the icon must agree.
  assert.match(
    source,
    /const anyDayGroupCollapsed = sessionDayGroups\.some\(\(group\) => collapsedDayGroups\.has\(group\.dateKey\)\)/,
  );
  assert.match(
    source,
    /title=\{t\(anyDayGroupCollapsed \? "sidebar\.expandAllGroups" : "sidebar\.collapseAllGroups"\)\}/,
  );
  assert.match(source, /disabled=\{sessionDayGroups\.length === 0\}/);
  assert.match(source, /onClick=\{toggleAllDayGroups\}/);
});

test("bulk day-group toggle only rewrites the current tab's group keys", () => {
  assert.match(
    source,
    /for \(const group of sessionDayGroups\) \{\s*if \(anyDayGroupCollapsed\) next\.delete\(group\.dateKey\);\s*else next\.add\(group\.dateKey\);\s*\}/,
  );
});

test("a read or a mark in another tab reaches this one: the storage handler adopts that tab's write", () => {
  const parse = between("function parseUnreadSessionIds(", "\nfunction loadUnreadSessionIds");
  const handler = between("const onStorage = (event: StorageEvent) => {", '\n    window.addEventListener("storage", onStorage);');
  const code = ts.transpileModule(`${parse}\n${handler}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const updaters = [];
  const onStorage = vm.runInNewContext(`${code}\nonStorage`, {
    UNREAD_SESSIONS_STORAGE_KEY: "pi-web:unread-session-ids",
    sameIdsOr,
    setUnreadSessionIds: (updater) => updaters.push(updater),
  });

  // Another key's write never touches the unread markers.
  onStorage({ key: "pi-web:terminal-theme", newValue: '["a"]' });
  assert.equal(updaters.length, 0);

  // The other tab read the session: the key (or all of storage) went away.
  onStorage({ key: "pi-web:unread-session-ids", newValue: null });
  assert.deepEqual([...updaters.pop()(new Set(["a", "b"]))], []);

  // The other tab wrote a newer set; it replaces this tab's, stale markers and all.
  onStorage({ key: "pi-web:unread-session-ids", newValue: '["a","b","b","c"]' });
  assert.deepEqual([...updaters.pop()(new Set(["a", "d"]))].sort(), ["a", "b", "c"]);

  // The same set keeps the same Set: no re-render, so no echo of the write back.
  onStorage({ key: "pi-web:unread-session-ids", newValue: '["a"]' });
  const unchanged = new Set(["a"]);
  assert.equal(updaters.pop()(unchanged), unchanged);

  // A malformed write means no markers, not a crash.
  onStorage({ key: "pi-web:unread-session-ids", newValue: "{not json" });
  assert.deepEqual([...updaters.pop()(new Set(["a"]))], []);

  // The listener is registered for the storage event and taken off again.
  assert.match(source, /window\.addEventListener\("storage", onStorage\);/);
  assert.match(source, /window\.removeEventListener\("storage", onStorage\);/);
});

test("the favicon counts sessions that finished while the tab was hidden (#1484)", () => {
  // The rows exclude the selected session ("already looking"), which is false
  // while hidden: the badge takes those ids as a separate prop instead.
  assert.match(source, /hiddenFinishedSessionIds\?: Set<string>;/);
  assert.match(source, /countFaviconUnread\(unreadSessionIds, hiddenFinishedSessionIds\)/);
  assert.match(
    source,
    /\}, \[awaitingInputSessionIds, unreadSessionIds, hiddenFinishedSessionIds\]\);/,
  );
});

test("the row's favorite star PATCHes the favorited flag and reloads the list", () => {
  assert.match(
    sessionItemSource,
    /const toggleFavorite = useCallback\(async \(e: React\.MouseEvent\) => \{[\s\S]*?body: JSON\.stringify\(\{ favorited: !session\.favorited \}\)[\s\S]*?onArchivedChange\?\.\(\);/,
  );
  // The persistent star only renders for a favorited session, and the
  // button's title flips with the flag.
  assert.match(sessionItemSource, /\{session\.favorited && \(/);
  assert.match(sessionItemSource, /t\(session\.favorited \? "sidebar\.unfavoriteTitle" : "sidebar\.favoriteTitle"\)/);
});

test("the Favorites tab collects the project's starred active sessions", () => {
  // Three tabs, one filter each; favorites never pull archived rows in.
  assert.match(source, /"active" \| "favorites" \| "archived"/);
  assert.match(
    source,
    /const favoriteSessions = conversationsTab === "favorites"\s*\?\s*filteredSessions\.filter\(\(session\) => session\.favorited && !session\.archived\)/,
  );
  // No bulk archive on the Favorites tab: archiving a starred set from there
  // is a surprise; that is the Archive tab's job.
  assert.match(source, /allowBulkArchive && !archivedView && \(headerHovered \|\| bulkBusy\)/);
});
