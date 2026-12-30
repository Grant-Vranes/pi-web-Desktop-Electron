/**
 * Client side of the in-chat find bar (Ctrl+F): shared types and the small
 * pure helpers the bar's tests hold. The search itself runs on the server
 * (`lib/chat-search-entries.ts`, `app/api/sessions/[id]/search`); the chat
 * jumps to a hit through the same reveal path a sidebar search hit takes.
 */

import type { ChatSearchResponse } from "./chat-search-entries";

export type { ChatSearchResponse };

export const CHAT_SEARCH_DEBOUNCE_MS = 200;
/** Selections longer than this, or spanning lines, are noise, not a query. */
export const CHAT_SEARCH_MAX_PREFILL = 100;

/**
 * A jump into the transcript. `seq` gives every navigation a fresh identity,
 * so re-jumping the hit the chat already shows re-runs the reveal (scroll and
 * flash) instead of being swallowed by an equal-state guard.
 */
export interface ChatSearchJump {
  sessionId: string;
  entryId: string;
  blockIndex?: number;
  seq: number;
}

/** The bar's match counter: `index/total`, `…` while a query is in flight. */
export function chatSearchCountLabel(status: "idle" | "loading" | "ready" | "failed", active: number, total: number, noResults: string, failed: string): string {
  if (status === "idle") return "";
  if (status === "loading") return "…";
  if (status === "failed") return failed;
  if (total === 0) return noResults;
  return `${Math.min(active + 1, total)}/${total}`;
}

/** Wraps a step to the next or previous hit, one full cycle either way. */
export function wrapChatSearchIndex(index: number, length: number, forward: boolean): number {
  if (length <= 0) return 0;
  return (index + (forward ? 1 : -1) + length) % length;
}

export function chatSearchUrl(sessionId: string, query: string): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/search?q=${encodeURIComponent(query)}`;
}
