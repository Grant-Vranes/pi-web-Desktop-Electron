import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  normalizePresetPromptList,
  PRESET_PROMPTS_MAX,
  readPresetPrompts,
} = await jiti.import("./preset-prompts.ts");

const PRESET = { id: "p1", name: "Review", prompt: "Review the diff." };

test("readPresetPrompts reads a missing, malformed or hand-edited list", () => {
  assert.deepEqual(readPresetPrompts({}), []);
  assert.deepEqual(readPresetPrompts({ presetPrompts: undefined }), []);
  assert.deepEqual(readPresetPrompts({ presetPrompts: "nope" }), []);
  assert.deepEqual(readPresetPrompts({ presetPrompts: [null, 3, { name: "n" }, { prompt: "p" }, { name: "  ", prompt: "p" }] }), []);
  assert.deepEqual(
    readPresetPrompts({ presetPrompts: [{ id: "", name: " A ", prompt: "p" }, { name: "B", prompt: "q" }] }),
    [{ id: "preset-0", name: "A", prompt: "p" }, { id: "preset-1", name: "B", prompt: "q" }],
  );
});

test("readPresetPrompts keeps the list within the toolbar's cap", () => {
  const many = Array.from({ length: PRESET_PROMPTS_MAX + 3 }, (_, index) => ({ name: `n${index}`, prompt: "p" }));
  assert.equal(readPresetPrompts({ presetPrompts: many }).length, PRESET_PROMPTS_MAX);
});

test("normalizePresetPromptList accepts the editor's list and trims names", () => {
  assert.deepEqual(normalizePresetPromptList([PRESET]), [PRESET]);
  assert.deepEqual(
    normalizePresetPromptList([{ ...PRESET, name: "  Review  " }]),
    [PRESET],
  );
  // A field the editor never sends is dropped, not kept.
  assert.deepEqual(normalizePresetPromptList([{ ...PRESET, extra: true }]), [PRESET]);
  assert.deepEqual(normalizePresetPromptList([]), []);
});

test("normalizePresetPromptList refuses anything the editor never sends", () => {
  const doubles = [PRESET, { ...PRESET, id: "p1" }];
  const broken = [
    undefined,
    "nope",
    null,
    [PRESET, doubles[1]],
    [{ ...PRESET, id: "" }],
    [{ ...PRESET, name: "" }],
    [{ ...PRESET, prompt: "" }],
    [{ id: "p1", name: "n" }],
    [{ name: "n", prompt: "p" }],
    Array.from({ length: PRESET_PROMPTS_MAX + 1 }, (_, index) => ({ ...PRESET, id: `p${index}` })),
  ];
  for (const value of broken) {
    assert.equal(normalizePresetPromptList(value), null, JSON.stringify(value));
  }
});
