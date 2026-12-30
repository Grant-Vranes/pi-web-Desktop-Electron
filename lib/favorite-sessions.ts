import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { join } from "path";

/**
 * Persisted favorite (收藏) state. A session id appearing in this file is
 * marked with a star in the sidebar and collected under the "Favorites" tab
 * of its project, instead of only living in the day-grouped list.
 *
 * Stored as a plain JSON array under ~/.pi/agent/favorite-sessions.json so it
 * is independent of pi's own session file format and survives pi upgrades —
 * the same sidecar scheme as archived-sessions.json.
 */

const FAVORITE_FILE_NAME = "favorite-sessions.json";

declare global {
  // Coalesced cache + in-flight promise so concurrent callers never race on a
  // partial write. Survives Next.js hot-reload via globalThis.
  var __piFavoriteSessionsCache: Set<string> | undefined;
  var __piFavoriteSessionsReadPromise: Promise<Set<string>> | undefined;
}

function favoriteFilePath(): string {
  return join(getAgentDir(), FAVORITE_FILE_NAME);
}

/** Load the favorited session-id set. Returns an empty set when the file is
 *  missing or malformed (treated as "nothing favorited yet"). */
export function readFavoriteSessionIds(): Set<string> {
  if (globalThis.__piFavoriteSessionsCache) return globalThis.__piFavoriteSessionsCache;
  const filePath = favoriteFilePath();
  try {
    if (!existsSync(filePath)) {
      globalThis.__piFavoriteSessionsCache = new Set();
      return globalThis.__piFavoriteSessionsCache;
    }
    const raw = readFileSync(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    const ids = new Set<string>();
    if (Array.isArray(parsed)) {
      for (const id of parsed) {
        if (typeof id === "string" && id.length > 0) ids.add(id);
      }
    }
    globalThis.__piFavoriteSessionsCache = ids;
    return ids;
  } catch {
    globalThis.__piFavoriteSessionsCache = new Set();
    return globalThis.__piFavoriteSessionsCache;
  }
}

function persist(ids: Set<string>): void {
  const dir = getAgentDir();
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(favoriteFilePath(), JSON.stringify([...ids], null, 2), "utf8");
  } catch {
    // Best-effort: a failed write only loses favorite persistence across restarts.
  }
  globalThis.__piFavoriteSessionsCache = new Set(ids);
}

/** Mark a session as favorited. Returns the updated set. */
export function favoriteSession(sessionId: string): Set<string> {
  const ids = new Set(readFavoriteSessionIds());
  ids.add(sessionId);
  persist(ids);
  return ids;
}

/** Remove a session from the favorites. Returns the updated set. */
export function unfavoriteSession(sessionId: string): Set<string> {
  const ids = new Set(readFavoriteSessionIds());
  ids.delete(sessionId);
  persist(ids);
  return ids;
}

/** Drop a session id from the favorites when the session file itself is
 *  deleted, so no phantom row keeps a stale id alive. */
export function forgetFavoriteSession(sessionId: string): void {
  const ids = readFavoriteSessionIds();
  if (!ids.has(sessionId)) return;
  unfavoriteSession(sessionId);
}

/** Invalidate the in-memory cache so the next read reloads from disk. */
export function invalidateFavoriteSessionsCache(): void {
  globalThis.__piFavoriteSessionsCache = undefined;
}
