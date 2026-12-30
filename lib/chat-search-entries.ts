/**
 * Search one conversation's active branch for the in-chat find bar (Ctrl+F).
 *
 * The route (`app/api/sessions/[id]/search`) feeds this the branch the chat
 * shows, from the same session manager the context route reads: a live
 * session's in-memory manager, else one opened over the session file. Hits are
 * every literal, case-insensitive occurrence of the query in every text block
 * of a user or assistant message, in branch order. The query is one literal:
 * the sidebar's cross-session search (`lib/session-search.ts`) owns the
 * term-and-quote grammar, and a find bar matches what is typed.
 */

import { sliceText } from "./text-cut";

export const CHAT_SEARCH_MAX_HITS = 200;
export const CHAT_SEARCH_MAX_QUERY = 200;

/** Where one match sits, shaped for the chat's reveal path (`searchTarget`). */
export interface ChatSearchHit {
  /** Only hits that can be jumped to are collected; every entry carries one. */
  entryId: string;
  blockIndex: number;
  before: string;
  match: string;
  after: string;
}

export interface ChatSearchResponse {
  hits: ChatSearchHit[];
  /** Every occurrence in the branch, also past the stored-hit cap. */
  total: number;
  truncated: boolean;
}

/** What a find bar needs off one entry, structurally: no SDK import. */
interface SearchableEntry {
  id?: unknown;
  type?: unknown;
  message?: { role?: unknown; content?: unknown };
}

/** The text blocks of a message, with their index in the content array. */
function textBlocks(content: unknown): { blockIndex: number; text: string }[] {
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
  return blocks.flatMap((block, blockIndex) =>
    block && block.type === "text" && typeof block.text === "string" && block.text ? [{ blockIndex, text: block.text }] : [],
  );
}

/** 80 characters either side, whitespace folded, as the sidebar's snippets read. */
function snippet(text: string, start: number, end: number) {
  return {
    before: (start > 80 ? "..." : "") + sliceText(text, start - 80, start).replace(/\s+/g, " ").trimStart(),
    match: text.slice(start, end).replace(/\s+/g, " "),
    after: sliceText(text, end, end + 80).replace(/\s+/g, " ").trimEnd() + (end + 80 < text.length ? "..." : ""),
  };
}

/**
 * Every hit of the literal query on the branch, oldest first. `truncated` when
 * more occurrences exist than are stored: the bar navigates the stored hits
 * and shows `total`, so the count stays honest while the list stays bounded.
 */
export function searchBranchEntries(entries: readonly unknown[], rawQuery: string): ChatSearchResponse {
  const query = rawQuery.trim();
  const response: ChatSearchResponse = { hits: [], total: 0, truncated: false };
  if (!query || query.length > CHAT_SEARCH_MAX_QUERY) return response;
  // One literal, case-insensitive: every operator is escaped, offsets stay in
  // the original text.
  const matcher = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  for (const entry of entries as readonly SearchableEntry[]) {
    if (entry?.type !== "message" || (entry.message?.role !== "user" && entry.message?.role !== "assistant")) continue;
    for (const { blockIndex, text } of textBlocks(entry.message?.content)) {
      matcher.lastIndex = 0;
      for (let match = matcher.exec(text); match; match = matcher.exec(text)) {
        response.total += 1;
        // A hit without an entry id cannot be jumped to; it still counts.
        if (response.hits.length < CHAT_SEARCH_MAX_HITS && typeof entry.id === "string") {
          response.hits.push({
            entryId: entry.id,
            blockIndex,
            ...snippet(text, match.index, match.index + match[0].length),
          });
        } else if (response.hits.length >= CHAT_SEARCH_MAX_HITS) {
          response.truncated = true;
        }
        // A zero-length match (an empty query is refused above, but a query of
        // combining marks can still match nothing) would loop here forever.
        if (match[0].length === 0) matcher.lastIndex += 1;
      }
    }
  }
  return response;
}
