import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { foldChatSearchChunks, CHAT_SEARCH_MAX_SCAN_CHARS } = await jiti.import("./chat-search-highlight.ts");

function chunk(data, id) {
  return { node: { id }, data };
}

test("folds whitespace runs into one space, across node boundaries", () => {
  const { text } = foldChatSearchChunks([chunk("hello \t\n", "a"), chunk("  world  again", "b"), chunk("!", "c")]);
  assert.equal(text, "hello world again!");
});

test("each folded character maps to the node and offset it keeps", () => {
  const { text, map } = foldChatSearchChunks([chunk("a ", "a"), chunk("\n ", "b"), chunk("b c", "c")]);
  assert.equal(text, "a b c");
  // The fold keeps the run's first space (node a, offset 1).
  assert.deepEqual(map[1], { node: { id: "a" }, offset: 1 });
  // A fold across a node boundary maps to the run's first space, in node a...
  assert.deepEqual(map[2], { node: { id: "c" }, offset: 0 });
  // ...and the rest keep their own offsets.
  assert.deepEqual(map[3], { node: { id: "c" }, offset: 1 });
  assert.deepEqual(map[4], { node: { id: "c" }, offset: 2 });
});

test("a leading run of whitespace produces nothing to map", () => {
  const { text, map } = foldChatSearchChunks([chunk("\n\n\nx", "a")]);
  assert.equal(text, "x");
  assert.equal(map.length, 1);
});

test("the budget cuts the text between characters, never inside a fold", () => {
  const { text } = foldChatSearchChunks([chunk("a b c".repeat(100), "a")], 7);
  assert.equal(text, "a b ca ");
  const unlimited = foldChatSearchChunks([chunk("x".repeat(CHAT_SEARCH_MAX_SCAN_CHARS + 10), "a")]);
  assert.equal(unlimited.text.length, CHAT_SEARCH_MAX_SCAN_CHARS);
});
