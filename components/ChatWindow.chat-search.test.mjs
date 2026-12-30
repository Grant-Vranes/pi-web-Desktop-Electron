import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const chat = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const findBar = await readFile(new URL("./ChatSearchBar.tsx", import.meta.url), "utf8");
const route = await readFile(new URL("../app/api/sessions/[id]/search/route.ts", import.meta.url), "utf8");

test("Ctrl+F is claimed synchronously, before the deferred yields decide", () => {
  // ChatWindow's window listener runs first (it mounts before the lazily
  // loaded file viewer and the preload's find bar checks after dispatch): the
  // keydown is prevented in the handler itself, not in a timeout.
  const handler = chat.slice(chat.indexOf("const handleKeyDown = (event: KeyboardEvent) => {"), chat.indexOf("window.addEventListener(\"keydown\", handleKeyDown);"));
  assert.ok(handler.includes("event.preventDefault();\n      openChatSearch();"), "Ctrl+F must preventDefault before opening");
  assert.ok(!handler.includes("setTimeout"), "the claim must not be deferred");
  // Only the main chat claims the key; a side chat's panel would open a second bar.
  assert.match(chat, /if \(panel\) return;\s*\n\s*const handleKeyDown/);
});

test("find-bar jumps share the sidebar search's reveal path", () => {
  assert.match(chat, /const activeJump = chatSearchTarget \?\? searchTarget;/);
  // One locate effect loads through the hit and scrolls both flows.
  assert.match(chat, /loadOlderPage\(activeJump\.sessionId, history\.historyCursor, \{ through: activeJump\.entryId/);
  assert.match(chat, /setPendingSearchScroll\(activeJump\);/);
  // Only a prop target reports back to AppShell; the bar's jump clears itself.
  assert.match(chat, /if \(pendingSearchScroll === searchTarget\) onSearchTargetHandled\?\.\(searchTarget\);\s*\n\s*else setChatSearchTarget\(null\);/);
});

test("the bar draws over the transcript, not the whole page", () => {
  assert.match(chat, /chatSearch\.open && session\?\.id && \(/);
  // The desktop find bar keeps other pages; the bar only renders over the chat.
  assert.match(findBar, /role="search"/);
});

test("the search runs on the active branch of the chat's own session", () => {
  assert.match(route, /getLiveRpcSession\(id\)/);
  assert.match(route, /openSessionManager\(filePath!\)/);
  assert.match(route, /searchBranchEntries\(sm\.getBranch\(\), query\)/);
});

const highlightLib = await readFile(new URL("../lib/chat-search-highlight.ts", import.meta.url), "utf8");
const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");

test("matches are painted by the Custom Highlight API, not the React tree", () => {
  // The dim mark over the whole transcript, recomputed with the results, and
  // the active mark set by the bar's own jump.
  assert.match(chat, /registerChatSearchHighlight\(CHAT_SEARCH_HITS_HIGHLIGHT, collectChatSearchMatches\(container, query\)\)/);
  assert.match(chat, /scrollChatSearchRangeIntoView\(scrollContainerRef\.current, activeRange\)/);
  assert.match(chat, /registerChatSearchHighlight\(CHAT_SEARCH_ACTIVE_HIGHLIGHT, \[activeRange\]\)/);
  // The marks effect is declared before the reveal effect: within one commit
  // the dim marks land first, then the jump's active mark re-registers over
  // the recompute that would have cleared it.
  const marksEffect = chat.indexOf("CHAT_SEARCH_HITS_HIGHLIGHT, collectChatSearchMatches");
  const revealEffect = chat.indexOf("pendingSearchScroll !== activeJump");
  assert.ok(marksEffect > -1 && revealEffect > -1 && marksEffect < revealEffect);
  // A browser without the API keeps the block flash (the reveal fallback).
  assert.match(chat, /scrollToMessage\(element, 16 \+ \(processHeader\?\.offsetHeight \?\? 0\)\);\s*\n\s*element\.animate/);
  assert.match(chat, /isBarJump = pendingSearchScroll === chatSearchTarget/);
  // Closing the bar clears both registries.
  assert.match(chat, /closeChatSearch = useCallback\(\(\) => \{\s*\n[\s\S]*?clearChatSearchHighlights\(\);/);
  // KaTeX's MathML duplicate is not scanned, so a formula never matches twice.
  assert.match(highlightLib, /katex-mathml/);
  assert.match(css, /::highlight\(chat-search-hits\)/);
  assert.match(css, /::highlight\(chat-search-hit-active\)/);
});
