import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { chatSearchCountLabel, chatSearchUrl, wrapChatSearchIndex } = await jiti.import("./chat-search.ts");

test("the count label follows the bar's status", () => {
  assert.equal(chatSearchCountLabel("idle", 0, 0, "none", "failed"), "");
  assert.equal(chatSearchCountLabel("loading", 0, 0, "none", "failed"), "…");
  assert.equal(chatSearchCountLabel("failed", 0, 0, "none", "failed"), "failed");
  assert.equal(chatSearchCountLabel("ready", 0, 0, "none", "failed"), "none");
  assert.equal(chatSearchCountLabel("ready", 0, 7, "none", "failed"), "1/7");
  assert.equal(chatSearchCountLabel("ready", 6, 7, "none", "failed"), "7/7");
  // An active index past the stored hits (a cap the query shrank) stays in range.
  assert.equal(chatSearchCountLabel("ready", 9, 3, "none", "failed"), "3/3");
});

test("hit navigation wraps both ways", () => {
  assert.equal(wrapChatSearchIndex(0, 3, true), 1);
  assert.equal(wrapChatSearchIndex(2, 3, true), 0);
  assert.equal(wrapChatSearchIndex(0, 3, false), 2);
  assert.equal(wrapChatSearchIndex(2, 3, false), 1);
  assert.equal(wrapChatSearchIndex(0, 0, true), 0);
});

test("the request URL carries the session id and query whole", () => {
  assert.equal(chatSearchUrl("s1", "a b"), "/api/sessions/s1/search?q=a%20b");
  assert.equal(chatSearchUrl("a/b?c", "x&y"), "/api/sessions/a%2Fb%3Fc/search?q=x%26y");
});
