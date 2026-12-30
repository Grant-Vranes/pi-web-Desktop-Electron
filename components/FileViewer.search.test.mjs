import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./FileViewer.tsx", import.meta.url), "utf8");
const cssSource = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");

function functionBlock(name, nextName) {
  const start = source.indexOf(`function ${name}(`);
  const end = nextName ? source.indexOf(`function ${nextName}(`, start) : source.length;
  assert.notEqual(start, -1, `${name} not found`);
  assert.notEqual(end, -1, `${nextName} not found after ${name}`);
  return source.slice(start, end);
}

const textViewer = functionBlock("TextFileViewer", null);

test("search bar drives both read and edit modes", () => {
  assert.match(textViewer, /findMatches\(searchText, searchQuery, searchCaseSensitive\)/);
  // Edit mode: highlight + navigate via the CodeMirror view.
  assert.match(textViewer, /view\.dispatch\([\s\S]*?selection: \{ anchor: match\.start, head: match\.end \}/);
  assert.match(textViewer, /EditorView\.scrollIntoView\(match\.start, \{ y: "center" \}\)/);
  assert.match(textViewer, /Decoration\.mark\(\{\s*class: index === clampedActiveIndex/);
  // Read mode: still navigates by source line node.
  assert.match(textViewer, /file-source-line\[data-line-number="\$\{match\.line\}"\]/);
});

test("replace actions rewrite the draft", () => {
  assert.match(textViewer, /replaceOne\(editorText, match, replacement\)/);
  assert.match(textViewer, /replaceAll\(editorText, searchMatches, replacement\)/);
});

test("replacement input closes search on Escape", () => {
  assert.match(textViewer, /value=\{replacement\}[\s\S]*?onKeyDown=\{\(event\) => \{[\s\S]*?event\.key === "Escape"[\s\S]*?event\.preventDefault\(\);[\s\S]*?event\.stopPropagation\(\);[\s\S]*?closeSearch\(\);[\s\S]*?placeholder=\{t\("i18n\.replaceWith"\)\}/);
});

test("Cmd/Ctrl+F opens search without hijacking other inputs", () => {
  assert.match(textViewer, /event\.key\.toLowerCase\(\) !== "f"/);
  assert.match(textViewer, /closest\("input, textarea, \[contenteditable='true'\]"\)/);
});

test("Ctrl+F yields when the in-chat find bar has claimed the key", () => {
  // ChatWindow's listener registers first and prevents the keydown; the
  // viewer's search keeps the key only when nobody did.
  assert.match(textViewer, /if \(event\.defaultPrevented\) return;\s*\n\s*if \(\s*\n\s*event\.repeat\s*\n\s*\|\| event\.key\.toLowerCase\(\) !== "f"/);
});

test("search styles exist", () => {
  assert.match(cssSource, /\.file-search-input \{/);
  assert.match(cssSource, /\.file-source-search-hit \{/);
  assert.match(cssSource, /\.file-source-search-hit-active \{/);
});
