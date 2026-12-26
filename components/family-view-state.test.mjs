import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { familyRootId } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("@/lib/session-family");
const { familyViewKey, readFamilyView, rememberFamilyView } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./family-view-state.ts");

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

test("familyRootId reads the root off one session: a hidden member's parent, everyone else themselves", () => {
  assert.equal(familyRootId({ id: "side-1", relation: { kind: "side", parentSessionId: "root-1" } }), "root-1");
  assert.equal(familyRootId({ id: "sub-1", relation: { kind: "subagent", parentSessionId: "root-1", profile: "p", description: "d", status: "done" } }), "root-1");
  assert.equal(familyRootId({ id: "root-1", relation: undefined }), "root-1");
  assert.equal(familyRootId({ id: "fork-1", relation: { kind: "fork" } }), "fork-1");
  assert.equal(familyRootId(null), null);
});

test("the family view memory keeps one member per root, per browser tab", () => {
  const storage = fakeStorage();
  assert.equal(familyViewKey("root-1"), "pi-web:family-view:root-1");
  assert.equal(readFamilyView("root-1", storage), null);
  rememberFamilyView("root-1", "side-1", storage);
  assert.equal(readFamilyView("root-1", storage), "side-1");
  // An explicit pick of another member — the root included — is what a later
  // return restores, so the write happens on every main-chat transition.
  rememberFamilyView("root-1", "root-1", storage);
  assert.equal(readFamilyView("root-1", storage), "root-1");
  rememberFamilyView("root-2", "other", storage);
  assert.equal(readFamilyView("root-1", storage), "root-1");
  // Degenerate ids and a missing store are silently ignored.
  rememberFamilyView("", "side-1", storage);
  rememberFamilyView("root-1", "", storage);
  rememberFamilyView("root-1", "side-1", null);
  assert.equal(readFamilyView("", storage), null);
  assert.equal(readFamilyView("root-1", null), null);
});
