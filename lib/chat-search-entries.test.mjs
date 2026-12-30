import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { searchBranchEntries, CHAT_SEARCH_MAX_HITS } = await jiti.import("./chat-search-entries.ts");

function message(role, content, id) {
  return { type: "message", id, message: { role, content } };
}

function notMessage(entry) {
  return entry;
}

test("finds every occurrence, in branch order, with entry ids and block indexes", () => {
  const entries = [
    message("user", "ping NEEDLE one", "e1"),
    notMessage({ type: "model_change" }),
    message("assistant", [{ type: "thinking", thinking: "not text" }, { type: "text", text: "a needle, NEEDLE twice" }], "e2"),
    message("user", [{ type: "text", text: "plain" }, { type: "image" }], "e3"),
  ];
  const result = searchBranchEntries(entries, "needle");
  assert.equal(result.total, 3);
  assert.deepEqual(result.hits.map((hit) => [hit.entryId, hit.blockIndex]), [["e1", 0], ["e2", 1], ["e2", 1]]);
  assert.equal(result.hits[1].match, "needle");
  assert.equal(result.hits[2].match, "NEEDLE");
  assert.equal(result.truncated, false);
});

test("matches the query as one escaped literal", () => {
  const entries = [message("user", "a.c xacy a.C", "e1")];
  const result = searchBranchEntries(entries, "a.c");
  assert.equal(result.total, 2);
  assert.deepEqual(result.hits.map((hit) => hit.match), ["a.c", "a.C"]);
});

test("snippets fold whitespace and stay near the match", () => {
  const entries = [message("user", `${"x".repeat(200)} needle ${"y".repeat(200)}`, "e1")];
  const { hits } = searchBranchEntries(entries, "needle");
  // The 80-character window ends at the match's space: 79 x's and the fold.
  assert.equal(hits[0].before, "..." + "x".repeat(79) + " ");
  assert.equal(hits[0].after, " " + "y".repeat(79) + "...");
  const tight = searchBranchEntries([message("user", "ab\t\ncd needle ef", "e1")], "needle");
  assert.equal(tight.hits[0].before, "ab cd ");
});

test("empty and oversized queries return nothing instead of throwing", () => {
  assert.deepEqual(searchBranchEntries([message("user", "anything", "e1")], "   "), { hits: [], total: 0, truncated: false });
  assert.deepEqual(searchBranchEntries([message("user", "anything", "e1")], "x".repeat(201)), { hits: [], total: 0, truncated: false });
});

test("counts past the stored-hit cap and reports truncated", () => {
  const entries = [message("user", Array.from({ length: CHAT_SEARCH_MAX_HITS + 10 }, () => "needle").join(" "), "e1")];
  const result = searchBranchEntries(entries, "needle");
  assert.equal(result.hits.length, CHAT_SEARCH_MAX_HITS);
  assert.equal(result.total, CHAT_SEARCH_MAX_HITS + 10);
  assert.equal(result.truncated, true);
});

test("hits without an entry id count but are not collected", () => {
  const entries = [message("user", "needle here", undefined)];
  const result = searchBranchEntries(entries, "needle");
  assert.equal(result.total, 1);
  assert.deepEqual(result.hits, []);
});

test("non-message entries and non-text blocks are skipped", () => {
  const entries = [
    { type: "compaction" },
    message("user", "needle", "e1"),
    { type: "message", id: "e2", message: { role: "user", content: [{ type: "image", data: "needle" }] } },
  ];
  const result = searchBranchEntries(entries, "needle");
  assert.equal(result.total, 1);
  assert.equal(result.hits[0].entryId, "e1");
});
