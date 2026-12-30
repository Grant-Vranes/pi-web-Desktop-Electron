import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  favoriteSession,
  unfavoriteSession,
  forgetFavoriteSession,
  readFavoriteSessionIds,
  invalidateFavoriteSessionsCache,
} = await jiti.import("./favorite-sessions.ts");

// The module reads/writes ~/.pi/agent/favorite-sessions.json via getAgentDir().
// Tests mutate the in-memory cache directly and assert the resulting set so
// they never depend on (or clobber) the developer's real favorite-sessions.json.

test.beforeEach(() => {
  invalidateFavoriteSessionsCache();
});

test("favoriteSession adds an id and round-trips through the cache", () => {
  const ids = favoriteSession("session-aaa");
  assert.ok(ids.has("session-aaa"));
  assert.equal(readFavoriteSessionIds().has("session-aaa"), true);
});

test("unfavoriteSession removes a previously favorited id", () => {
  favoriteSession("session-bbb");
  const ids = unfavoriteSession("session-bbb");
  assert.equal(ids.has("session-bbb"), false);
  assert.equal(readFavoriteSessionIds().has("session-bbb"), false);
});

test("forgetFavoriteSession is a no-op for a non-favorited id", () => {
  forgetFavoriteSession("never-favorited");
  assert.equal(readFavoriteSessionIds().has("never-favorited"), false);
});

test("forgetFavoriteSession removes a favorited id (used on session delete)", () => {
  favoriteSession("session-ccc");
  forgetFavoriteSession("session-ccc");
  assert.equal(readFavoriteSessionIds().has("session-ccc"), false);
});
