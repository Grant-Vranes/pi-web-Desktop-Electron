/**
 * Per-browser choice of the Agents strip's lock: while locked, the strip also
 * shows on the main agent of a session that has subagents or side chats, not
 * only while the main chat shows one of them. A view choice like the sidebar's
 * folds, not a setting. Defaults to locked so the strip shows out of the box;
 * an explicit unlock survives a reload.
 */

import type { FlagStorage } from "./browser-flag";

const STORAGE_KEY = "pi-web:agent-strip-locked";

export function loadAgentStripLocked(storage?: FlagStorage | null): boolean {
  if (!storage) return true;
  try {
    const saved = storage.getItem(STORAGE_KEY);
    if (saved === null) return true;
    return saved === "true";
  } catch {
    return true;
  }
}

export function saveAgentStripLocked(locked: boolean, storage?: FlagStorage | null): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, String(locked));
  } catch {
    // Persistence is best-effort.
  }
}
