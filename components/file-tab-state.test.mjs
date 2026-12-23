import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import test from "node:test";
import { createJiti } from "jiti";

const {
  MAX_KEPT_FILE_TABS,
  applyFileTabMutation,
  dropDeletedFileTabs,
  getNextActiveFileTabId,
  openFileTab,
  retargetFileTabId,
  retargetFileTabs,
  saveFileViewerState,
  saveParkedFileViewerState,
  switchFileWorkspace,
  updateKeptFileTabIds,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./file-tab-state.ts");
const tabA = {
  id: "file:/repo/a.ts",
  label: "a.ts",
  filePath: "/repo/a.ts",
  viewerRevision: 0,
  viewerState: {
    displayMode: "source",
    wrapLines: true,
    scrollTop: 240,
    scrollLeft: 16,
  },
};

const tabB = {
  id: "file:/repo/b.ts",
  label: "b.ts",
  filePath: "/repo/b.ts",
  viewerRevision: 0,
};

const openA = {
  fileName: "a.ts",
  filePath: "/repo/a.ts",
  tabId: "file:/repo/a.ts",
};

test("file tabs are parked and restored per workspace", () => {
  const states = new Map();
  const projectA = { tabs: [tabA], activeTabId: tabA.id, open: true };
  const projectB = switchFileWorkspace(states, "project-a", "project-b", projectA, 0);

  assert.deepEqual(projectB, { tabs: [], activeTabId: null, open: false });
  // The viewer of A's active tab reports as it unmounts, under A's generation.
  const previewState = { ...tabA.viewerState, displayMode: "preview" };
  saveParkedFileViewerState(states, 0, tabA.id, 0, previewState);
  const restored = switchFileWorkspace(states, "project-b", "project-a", {
    tabs: [tabB],
    activeTabId: tabB.id,
    open: false,
  }, 1);
  assert.deepEqual(restored.tabs[0].viewerState, previewState);
  assert.equal(restored.activeTabId, tabA.id);
  assert.equal(restored.open, true);
  assert.deepEqual(states.get("project-b")?.tabs, [tabB]);
  assert.equal(states.has("project-a"), false);
});

test("a viewer's report reaches only the workspace it rendered in", () => {
  const states = new Map();
  // Both projects have the same file open (a path outside either project).
  const sourceA = { ...tabA, viewerState: { ...tabA.viewerState, displayMode: "preview" } };
  switchFileWorkspace(states, "project-a", "project-b", { tabs: [sourceA], activeTabId: sourceA.id, open: true }, 0);
  const sourceB = { ...tabA, viewerState: { ...tabA.viewerState, scrollTop: 0 } };
  switchFileWorkspace(states, "project-b", "project-c", { tabs: [sourceB], activeTabId: sourceB.id, open: true }, 1);

  const scrolledB = { ...sourceB.viewerState, scrollTop: 900 };
  saveParkedFileViewerState(states, 1, tabA.id, 0, scrolledB);
  assert.deepEqual(states.get("project-a").tabs[0].viewerState, sourceA.viewerState);
  assert.deepEqual(states.get("project-b").tabs[0].viewerState, scrolledB);

  // A report from a generation that is no longer parked is dropped.
  saveParkedFileViewerState(states, 7, tabA.id, 0, tabA.viewerState);
  assert.deepEqual(states.get("project-b").tabs[0].viewerState, scrolledB);
});

test("saving viewer state updates only the matching revision", () => {
  const tabs = [tabA, tabB];
  const nextState = { ...tabA.viewerState, scrollTop: 480 };
  const saved = saveFileViewerState(tabs, tabA.id, 0, nextState);

  assert.notStrictEqual(saved, tabs);
  assert.deepEqual(saved[0].viewerState, nextState);
  assert.strictEqual(saved[1], tabB);

  const stale = saveFileViewerState(saved, tabA.id, 9, tabA.viewerState);
  assert.strictEqual(stale, saved);
});

test("opening an existing tab normally preserves its state and revision", () => {
  const tabs = [tabA, tabB];
  assert.strictEqual(openFileTab(tabs, openA), tabs);
});

test("changing the source session remounts the viewer without losing its state", () => {
  const [next] = openFileTab([tabA], { ...openA, sourceSessionId: "session-2" });
  assert.equal(next.sourceSessionId, "session-2");
  assert.equal(next.viewerRevision, 1);
  assert.strictEqual(next.viewerState, tabA.viewerState);
});

test("opening from the same source session preserves the viewer revision", () => {
  const tab = { ...tabA, sourceSessionId: "session-1" };
  const tabs = [tab];
  assert.strictEqual(
    openFileTab(tabs, { ...openA, sourceSessionId: "session-1" }),
    tabs,
  );
});

test("changing source while forcing diff increments the revision once", () => {
  const [next] = openFileTab([tabA], {
    ...openA,
    sourceSessionId: "session-2",
    modeHint: "diff",
  });
  assert.equal(next.sourceSessionId, "session-2");
  assert.equal(next.viewerRevision, 1);
  assert.equal(next.viewerState.displayMode, "diff");
});

test("every explicit diff activation resets the mode and increments the revision", () => {
  const first = openFileTab([tabA, tabB], { ...openA, modeHint: "diff" });
  assert.equal(first[0].viewerRevision, 1);
  assert.deepEqual(first[0].viewerState, {
    displayMode: "diff",
    wrapLines: true,
    scrollTop: 0,
    scrollLeft: 0,
  });

  const returnedToSource = saveFileViewerState(first, tabA.id, 1, tabA.viewerState);
  const second = openFileTab(returnedToSource, { ...openA, modeHint: "diff" });
  assert.equal(second[0].viewerRevision, 2);
  assert.equal(second[0].viewerState.displayMode, "diff");
});

test("explicit diff activation preserves draft and base mtime while resetting scroll", () => {
  const editingTab = {
    ...tabA,
    viewerState: {
      ...tabA.viewerState,
      draft: "edited text",
      baseMtimeMs: 1234.5,
    },
  };
  const [next] = openFileTab([editingTab], { ...openA, modeHint: "diff" });

  assert.deepEqual(next.viewerState, {
    displayMode: "diff",
    wrapLines: true,
    scrollTop: 0,
    scrollLeft: 0,
    draft: "edited text",
    baseMtimeMs: 1234.5,
  });

  const [withoutDraft] = openFileTab([tabB], {
    fileName: "b.ts",
    filePath: "/repo/b.ts",
    tabId: "file:/repo/b.ts",
    modeHint: "diff",
  });
  assert.deepEqual(withoutDraft.viewerState, {
    displayMode: "diff",
    // No wrap choice was ever made for b.ts: it stays unmade, so the file's
    // own kind decides (lib/file-viewer-state.ts, wrapsByDefault).
    wrapLines: undefined,
    scrollTop: 0,
    scrollLeft: 0,
  });
  assert.equal(Object.hasOwn(withoutDraft.viewerState, "draft"), false);
  assert.equal(Object.hasOwn(withoutDraft.viewerState, "baseMtimeMs"), false);
});

test("a remounted viewer ignores the previous revision's late cleanup", () => {
  const reopened = openFileTab([tabA], { ...openA, modeHint: "diff" });
  const stale = saveFileViewerState(reopened, tabA.id, 0, tabA.viewerState);
  assert.strictEqual(stale, reopened);
  assert.equal(stale[0].viewerState.displayMode, "diff");
});


test("renaming or moving an open tab replaces its path, id, and label", () => {
  const mutation = { kind: "move", sourcePath: "/repo/a.ts", destinationPath: "/repo/src/b.ts" };
  const next = applyFileTabMutation([tabA, tabB], mutation);

  assert.deepEqual(next[0], {
    ...tabA,
    id: "file:/repo/src/b.ts",
    filePath: "/repo/src/b.ts",
    label: "b.ts",
  });
  assert.strictEqual(next[0].viewerState, tabA.viewerState);
  assert.strictEqual(next[1], tabB);
  assert.equal(getNextActiveFileTabId([tabA, tabB], tabA.id, mutation), "file:/repo/src/b.ts");
});

test("deleting the active tab selects the final surviving tab", () => {
  const mutation = { kind: "delete", sourcePath: "/repo/a.ts" };
  const next = applyFileTabMutation([tabA, tabB], mutation);

  assert.deepEqual(next, [tabB]);
  assert.equal(getNextActiveFileTabId([tabA, tabB], tabA.id, mutation), tabB.id);
});

test("renaming a directory updates every descendant tab and preserves viewer state", () => {
  const descendant = {
    ...tabA,
    id: "file:/repo/src/nested/a.ts",
    filePath: "/repo/src/nested/a.ts",
  };
  const mutation = {
    kind: "rename",
    sourcePath: "/repo/src",
    destinationPath: "/repo/lib",
  };
  const next = applyFileTabMutation([descendant, tabB], mutation);

  assert.deepEqual(next[0], {
    ...descendant,
    id: "file:/repo/lib/nested/a.ts",
    filePath: "/repo/lib/nested/a.ts",
  });
  assert.strictEqual(next[0].viewerState, descendant.viewerState);
  assert.strictEqual(next[1], tabB);
  assert.equal(
    getNextActiveFileTabId([descendant, tabB], descendant.id, mutation),
    "file:/repo/lib/nested/a.ts",
  );
});

test("moving a directory replaces only the source path prefix", () => {
  const directChild = { ...tabA, id: "file:/repo/src/a.ts", filePath: "/repo/src/a.ts" };
  const nestedChild = { ...tabB, id: "file:/repo/src/nested/b.ts", filePath: "/repo/src/nested/b.ts" };
  const similarlyNamed = { ...tabB, id: "file:/repo/src-old/b.ts", filePath: "/repo/src-old/b.ts" };
  const mutation = {
    kind: "move",
    sourcePath: "/repo/src",
    destinationPath: "/repo/packages/src",
  };
  const next = applyFileTabMutation([directChild, nestedChild, similarlyNamed], mutation);

  assert.equal(next[0].filePath, "/repo/packages/src/a.ts");
  assert.equal(next[1].filePath, "/repo/packages/src/nested/b.ts");
  assert.strictEqual(next[2], similarlyNamed);
});

test("deleting a directory closes descendant tabs and selects the final survivor", () => {
  const directChild = { ...tabA, id: "file:/repo/src/a.ts", filePath: "/repo/src/a.ts" };
  const nestedChild = { ...tabB, id: "file:/repo/src/nested/b.ts", filePath: "/repo/src/nested/b.ts" };
  const survivor = { ...tabB, id: "file:/repo/src-old/b.ts", filePath: "/repo/src-old/b.ts" };
  const mutation = { kind: "delete", sourcePath: "/repo/src" };

  assert.deepEqual(applyFileTabMutation([directChild, survivor, nestedChild], mutation), [survivor]);
  assert.equal(
    getNextActiveFileTabId([directChild, survivor, nestedChild], nestedChild.id, mutation),
    survivor.id,
  );
});

test("a delayed mutation callback reconciles the current tab snapshot", async () => {
  const appShellSource = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
  const mutationHandler = appShellSource.slice(
    appShellSource.indexOf("const handleFileMutation"),
    appShellSource.indexOf("const handleOpenLinkedFile"),
  );
  assert.match(mutationHandler, /const currentTabs = fileTabsRef\.current/);
  assert.match(mutationHandler, /activeFileTabIdRef\.current/);
  assert.match(mutationHandler, /\}, \[\]\);/);
  assert.doesNotMatch(mutationHandler, /applyFileTabMutation\(fileTabs,/);

  const mutation = { kind: "delete", sourcePath: "/repo/src" };
  const deletedTab = { ...tabA, id: "file:/repo/src/a.ts", filePath: "/repo/src/a.ts" };
  const openedMidFlight = { ...tabB, id: "file:/repo/new.ts", filePath: "/repo/new.ts" };
  let currentTabs = [deletedTab];
  let currentActiveId = deletedTab.id;
  const completeDelayedMutation = () => {
    currentActiveId = getNextActiveFileTabId(currentTabs, currentActiveId, mutation);
    currentTabs = applyFileTabMutation(currentTabs, mutation);
  };

  currentTabs = [...currentTabs, openedMidFlight];
  currentActiveId = openedMidFlight.id;
  completeDelayedMutation();

  assert.deepEqual(currentTabs, [openedMidFlight]);
  assert.equal(currentActiveId, openedMidFlight.id);
});

test("Windows-style path separator and case differences still identify the mutated tab", () => {
  const windowsTab = {
    ...tabA,
    id: "file:C:\\Repo\\src\\File.ts",
    filePath: "C:\\Repo\\src\\File.ts",
  };
  const mutation = {
    kind: "move",
    sourcePath: "c:/repo/SRC/file.ts/",
    destinationPath: "C:/Repo/destination.ts",
  };

  const [next] = applyFileTabMutation([windowsTab], mutation);
  assert.equal(next.filePath, mutation.destinationPath);
  assert.equal(getNextActiveFileTabId([windowsTab], windowsTab.id, mutation), `file:${mutation.destinationPath}`);
});

test("a mutation for another path preserves tabs and the active id", () => {
  const tabs = [tabA, tabB];
  const mutation = { kind: "delete", sourcePath: "/repo/other.ts" };

  assert.strictEqual(applyFileTabMutation(tabs, mutation), tabs);
  assert.equal(getNextActiveFileTabId(tabs, tabA.id, mutation), tabA.id);
});


test("a PDF page link remounts the viewer so the document jumps", () => {
  const [next] = openFileTab([tabA], { ...openA, page: 12 });
  assert.equal(next.page, 12);
  assert.equal(next.viewerRevision, 1);
  assert.strictEqual(next.viewerState, tabA.viewerState);
});

test("reopening the same PDF page keeps the viewer mounted", () => {
  const tabs = [{ ...tabA, page: 12 }];
  assert.strictEqual(openFileTab(tabs, { ...openA, page: 12 }), tabs);
});

test("opening another page of the same PDF increments the revision", () => {
  const [next] = openFileTab([{ ...tabA, page: 12 }], { ...openA, page: 13 });
  assert.equal(next.page, 13);
  assert.equal(next.viewerRevision, 1);
});

test("opening a PDF without a page fragment clears a previous jump", () => {
  const [next] = openFileTab([{ ...tabA, page: 12 }], openA);
  assert.equal(next.page, undefined);
  assert.equal(next.viewerRevision, 1);
});


test("file tabs are parked and restored per workspace", () => {
  const states = new Map();
  const projectA = { tabs: [tabA], activeTabId: tabA.id, open: true };
  const projectB = switchFileWorkspace(states, "project-a", "project-b", projectA, 0);

  assert.deepEqual(projectB, { tabs: [], activeTabId: null, open: false });
  // The viewer of A's active tab reports as it unmounts, under A's generation.
  const previewState = { ...tabA.viewerState, displayMode: "preview" };
  saveParkedFileViewerState(states, 0, tabA.id, 0, previewState);
  const restored = switchFileWorkspace(states, "project-b", "project-a", {
    tabs: [tabB],
    activeTabId: tabB.id,
    open: false,
  }, 1);
  assert.deepEqual(restored.tabs[0].viewerState, previewState);
  assert.equal(restored.activeTabId, tabA.id);
  assert.equal(restored.open, true);
  assert.deepEqual(states.get("project-b")?.tabs, [tabB]);
  assert.equal(states.has("project-a"), false);
});

test("a viewer's report reaches only the workspace it rendered in", () => {
  const states = new Map();
  // Both projects have the same file open (a path outside either project).
  const sourceA = { ...tabA, viewerState: { ...tabA.viewerState, displayMode: "preview" } };
  switchFileWorkspace(states, "project-a", "project-b", { tabs: [sourceA], activeTabId: sourceA.id, open: true }, 0);
  const sourceB = { ...tabA, viewerState: { ...tabA.viewerState, scrollTop: 0 } };
  switchFileWorkspace(states, "project-b", "project-c", { tabs: [sourceB], activeTabId: sourceB.id, open: true }, 1);

  const scrolledB = { ...sourceB.viewerState, scrollTop: 900 };
  saveParkedFileViewerState(states, 1, tabA.id, 0, scrolledB);
  assert.deepEqual(states.get("project-a").tabs[0].viewerState, sourceA.viewerState);
  assert.deepEqual(states.get("project-b").tabs[0].viewerState, scrolledB);

  // A report from a generation that is no longer parked is dropped.
  saveParkedFileViewerState(states, 7, tabA.id, 0, tabA.viewerState);
  assert.deepEqual(states.get("project-b").tabs[0].viewerState, scrolledB);
});

test("saving viewer state updates only the matching revision", () => {
  const tabs = [tabA, tabB];
  const nextState = { ...tabA.viewerState, scrollTop: 480 };
  const saved = saveFileViewerState(tabs, tabA.id, 0, nextState);

  assert.notStrictEqual(saved, tabs);
  assert.deepEqual(saved[0].viewerState, nextState);
  assert.strictEqual(saved[1], tabB);

  const stale = saveFileViewerState(saved, tabA.id, 9, tabA.viewerState);
  assert.strictEqual(stale, saved);
});

test("opening an existing tab normally preserves its state and revision", () => {
  const tabs = [tabA, tabB];
  assert.strictEqual(openFileTab(tabs, openA), tabs);
});

test("changing the source session remounts the viewer without losing its state", () => {
  const [next] = openFileTab([tabA], { ...openA, sourceSessionId: "session-2" });
  assert.equal(next.sourceSessionId, "session-2");
  assert.equal(next.viewerRevision, 1);
  assert.strictEqual(next.viewerState, tabA.viewerState);
});

test("opening from the same source session preserves the viewer revision", () => {
  const tab = { ...tabA, sourceSessionId: "session-1" };
  const tabs = [tab];
  assert.strictEqual(
    openFileTab(tabs, { ...openA, sourceSessionId: "session-1" }),
    tabs,
  );
});

test("changing source while forcing diff increments the revision once", () => {
  const [next] = openFileTab([tabA], {
    ...openA,
    sourceSessionId: "session-2",
    modeHint: "diff",
  });
  assert.equal(next.sourceSessionId, "session-2");
  assert.equal(next.viewerRevision, 1);
  assert.equal(next.viewerState.displayMode, "diff");
});

test("every explicit diff activation resets the mode and increments the revision", () => {
  const first = openFileTab([tabA, tabB], { ...openA, modeHint: "diff" });
  assert.equal(first[0].viewerRevision, 1);
  assert.deepEqual(first[0].viewerState, {
    displayMode: "diff",
    wrapLines: true,
    scrollTop: 0,
    scrollLeft: 0,
  });

  const returnedToSource = saveFileViewerState(first, tabA.id, 1, tabA.viewerState);
  const second = openFileTab(returnedToSource, { ...openA, modeHint: "diff" });
  assert.equal(second[0].viewerRevision, 2);
  assert.equal(second[0].viewerState.displayMode, "diff");
});

test("a remounted viewer ignores the previous revision's late cleanup", () => {
  const reopened = openFileTab([tabA], { ...openA, modeHint: "diff" });
  const stale = saveFileViewerState(reopened, tabA.id, 0, tabA.viewerState);
  assert.strictEqual(stale, reopened);
  assert.equal(stale[0].viewerState.displayMode, "diff");
});

test("a PDF page link remounts the viewer so the document jumps", () => {
  const [next] = openFileTab([tabA], { ...openA, page: 12 });
  assert.equal(next.page, 12);
  assert.equal(next.viewerRevision, 1);
  assert.strictEqual(next.viewerState, tabA.viewerState);
});

test("reopening the same PDF page keeps the viewer mounted", () => {
  const tabs = [{ ...tabA, page: 12 }];
  assert.strictEqual(openFileTab(tabs, { ...openA, page: 12 }), tabs);
});

test("opening another page of the same PDF increments the revision", () => {
  const [next] = openFileTab([{ ...tabA, page: 12 }], { ...openA, page: 13 });
  assert.equal(next.page, 13);
  assert.equal(next.viewerRevision, 1);
});

test("opening a PDF without a page fragment clears a previous jump", () => {
  const [next] = openFileTab([{ ...tabA, page: 12 }], openA);
  assert.equal(next.page, undefined);
  assert.equal(next.viewerRevision, 1);
});

test("a line link opens a new tab in the source at its lines", () => {
  const [tab] = openFileTab([], { ...openA, lines: { start: 42, end: 42 } });
  assert.deepEqual(tab.lines, { start: 42, end: 42 });
  assert.deepEqual(tab.viewerState, { displayMode: "source", wrapLines: undefined, scrollTop: 0, scrollLeft: 0 });
});

test("a line link turns an open tab to its source and remounts it, even for the same lines", () => {
  const inDiff = { ...tabA, viewerState: { ...tabA.viewerState, displayMode: "diff" } };
  const [next] = openFileTab([inDiff], { ...openA, lines: { start: 10, end: 20 } });
  assert.deepEqual(next.lines, { start: 10, end: 20 });
  assert.equal(next.viewerRevision, 1);
  // The reader's wrap choice stays; the old scroll gives way to the lines.
  assert.deepEqual(next.viewerState, { displayMode: "source", wrapLines: true, scrollTop: 0, scrollLeft: 0 });

  const [again] = openFileTab([next], { ...openA, lines: { start: 10, end: 20 } });
  assert.equal(again.viewerRevision, 2);
});

test("the viewer's report drops the link's lines, so a remount restores its own scroll", () => {
  const opened = openFileTab([tabA], { ...openA, lines: { start: 42, end: 42 } });
  const reported = { ...opened[0].viewerState, scrollTop: 800 };
  const [saved] = saveFileViewerState(opened, tabA.id, 1, reported);
  assert.equal("lines" in saved, false);
  assert.deepEqual(saved.viewerState, reported);
});

test("tabs follow a moved file or folder and close when it is deleted", () => {
  const tabs = [
    { id: "file:/p/src/a.ts", label: "a.ts", filePath: "/p/src/a.ts", viewerState: { displayMode: "source", scrollTop: 40, scrollLeft: 0 } },
    { id: "file:/p/src-old/b.ts", label: "b.ts", filePath: "/p/src-old/b.ts" },
    { id: "term:1", label: "p", filePath: "/p/src", kind: "terminal" },
  ];
  const moved = retargetFileTabs(tabs, "/p/src", "/p/lib/src");
  assert.equal(moved[0].id, "file:/p/lib/src/a.ts");
  assert.equal(moved[0].viewerState.scrollTop, 40);
  assert.equal(moved[1], tabs[1], "a sibling sharing the name prefix stays");
  assert.equal(moved[2], tabs[2], "terminals stay");
  assert.equal(retargetFileTabs(tabs, "/p/src/a.ts", "/p/src/c.ts")[0].label, "c.ts");
  assert.equal(retargetFileTabId("file:/p/src/a.ts", "/p/src", "/p/x"), "file:/p/x/a.ts");
  assert.equal(retargetFileTabs(tabs, "/q", "/r"), tabs);

  assert.deepEqual(dropDeletedFileTabs(tabs, "/p/src").map((tab) => tab.id), ["file:/p/src-old/b.ts", "term:1"]);
  assert.equal(dropDeletedFileTabs(tabs, "/q"), tabs);
});

test("updateKeptFileTabIds keeps at most MAX_KEPT_FILE_TABS in MRU order and drops closed tabs", () => {
  assert.equal(MAX_KEPT_FILE_TABS, 3);
  const tabC = { id: "file:/repo/c.ts", label: "c.ts", filePath: "/repo/c.ts", viewerRevision: 0 };
  const tabD = { id: "file:/repo/d.ts", label: "d.ts", filePath: "/repo/d.ts", viewerRevision: 0 };
  const all = [tabA, tabB, tabC, tabD];

  let kept = [];
  kept = updateKeptFileTabIds(kept, [tabA], tabA.id);
  assert.deepEqual(kept, [tabA.id]);

  kept = updateKeptFileTabIds(kept, [tabA, tabB], tabB.id);
  assert.deepEqual(kept, [tabB.id, tabA.id]);

  kept = updateKeptFileTabIds(kept, [tabA, tabB, tabC], tabC.id);
  assert.deepEqual(kept, [tabC.id, tabB.id, tabA.id]);

  // Re-activating A moves it to the front without evicting C or B.
  kept = updateKeptFileTabIds(kept, [tabA, tabB, tabC], tabA.id);
  assert.deepEqual(kept, [tabA.id, tabC.id, tabB.id]);

  // Activating a 4th tab D evicts the least-recently-used tab (B).
  kept = updateKeptFileTabIds(kept, all, tabD.id);
  assert.deepEqual(kept, [tabD.id, tabA.id, tabC.id]);

  // Switching to a non-file tab (terminal / agent) preserves kept file tabs and returns same reference.
  const sameRef = updateKeptFileTabIds(kept, all, "term:1");
  assert.strictEqual(sameRef, kept);

  // Closing A removes it immediately from the kept list.
  kept = updateKeptFileTabIds(kept, [tabB, tabC, tabD], tabD.id);
  assert.deepEqual(kept, [tabD.id, tabC.id]);

  // Switching workspaces (different open tab list) drops previous workspace tabs.
  const otherWorkspaceTab = { id: "file:/other/x.ts", label: "x.ts", filePath: "/other/x.ts", viewerRevision: 0 };
  kept = updateKeptFileTabIds(kept, [otherWorkspaceTab], otherWorkspaceTab.id);
  assert.deepEqual(kept, [otherWorkspaceTab.id]);
});
