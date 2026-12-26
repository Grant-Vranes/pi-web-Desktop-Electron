import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./find-bar.cjs", import.meta.url), "utf8");

test("intercepts Ctrl+F in the renderer, after the page's own handlers ran", () => {
  // The keydown must be re-examined asynchronously so an in-page handler that
  // calls preventDefault() (the file viewer's source search) keeps the key.
  assert.match(source, /window\.addEventListener\("keydown", \(event\) => \{/);
  assert.match(source, /setTimeout\(\(\) => \{\s*if \(!event\.defaultPrevented\) open\(\);\s*\}, 0\);/);
  assert.match(source, /key !== "f" \|\| event\.altKey \|\| event\.shiftKey \|\| \(!event\.ctrlKey && !event\.metaKey\)/);
  // Held-down repeats must not re-trigger the bar.
  assert.match(source, /if \(event\.repeat\) return;/);
});

test("drives findInPage over IPC with restart and step-through semantics", () => {
  assert.match(source, /ipcRenderer\.send\(CHANNEL_FIND, \{ query, forward, findNext \}\);/);
  // Typing (and opening) starts a fresh search; Enter / Shift+Enter step
  // through it, backwards on Shift.
  assert.match(source, /runFind\(input\.value\.trim\(\), true, true\);/);
  assert.match(source, /if \(query\) runFind\(query, !event\.shiftKey, false\);/);
});

test("renders match counts from the found-in-page bridge", () => {
  assert.match(source, /ipcRenderer\.on\(CHANNEL_FIND_RESULT, \(_event, result\) => showResult\(result\)\);/);
  assert.match(source, /`\$\{result\.activeMatchOrdinal\}\/\$\{matches\}`/);
  assert.match(source, /result\.finalUpdate/);
});

test("closing stops the search and restores the previous focus", () => {
  assert.match(source, /ipcRenderer\.send\(CHANNEL_FIND_CLOSE\);/);
  assert.match(source, /restoreFocus\.focus\(\);/);
  // Esc only when the focus is inside the bar's input, where no page handler
  // owns the key.
  assert.match(source, /input\.addEventListener\("keydown", \(event\) => \{[\s\S]*?event\.key === "Escape"[\s\S]*?close\(\);/);
});

test("creates its DOM lazily, outside the React tree, and themes it", () => {
  assert.match(source, /function ensureBar\(\) \{\s*if \(bar\) return;/);
  assert.match(source, /document\.createElement\("div"\);/);
  assert.match(source, /documentElement\.classList\.contains\("dark"\)/);
  // Opening prefills from the selection, like the browser find, but only for
  // short single-line selections.
  assert.match(source, /selection\.length <= MAX_PREFILL_LENGTH && !selection\.includes\("\\n"\)/);
});
