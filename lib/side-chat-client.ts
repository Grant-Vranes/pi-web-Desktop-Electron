import type { SessionInfo } from "./types";

/** The fork route's refusals of a side chat, as translated notices. */
export const SIDE_REFUSAL_MESSAGES = {
  not_found: "sideChat.error.notFound",
  unsaved: "sideChat.error.unsaved",
  empty: "sideChat.error.empty",
  subagent: "sideChat.error.subagent",
  side: "sideChat.error.side",
} as const;

/** Fork a session into a side chat. `name` is what to call it instead of its first message's first line. */
export async function createSideChat(
  sourceSessionId: string,
  translate: (key: (typeof SIDE_REFUSAL_MESSAGES)[keyof typeof SIDE_REFUSAL_MESSAGES]) => string,
  name?: string,
): Promise<{ session: SessionInfo } | { error: string }> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sourceSessionId)}/fork`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ side: true, ...(name ? { name } : {}) }),
    cache: "no-store",
  });
  const data = await res.json().catch(() => null) as
    | { sessionId?: string; session?: SessionInfo; code?: string; error?: string }
    | null;
  if (res.ok && data?.sessionId && data.session) return { session: data.session };
  return {
    error: data?.code && data.code in SIDE_REFUSAL_MESSAGES
      ? translate(SIDE_REFUSAL_MESSAGES[data.code as keyof typeof SIDE_REFUSAL_MESSAGES])
      : data?.error ?? `HTTP ${res.status}`,
  };
}

/** Delete one side chat or subagent session. Answers the failure to show, or null. */
export async function deleteFamilyMember(sessionId: string): Promise<{ error: string } | null> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
    cache: "no-store",
  });
  if (res.ok) return null;
  const data = await res.json().catch(() => null) as { error?: string } | null;
  return { error: data?.error ?? `HTTP ${res.status}` };
}

/** The promote route's refusals, as translated notices. */
const PROMOTE_REFUSAL_MESSAGES = {
  not_found: "sideChat.error.notFound",
  "not-side": "sideChat.error.notSide",
  running: "sideChat.error.running",
} as const;

/**
 * Promote a side chat to a visible fork of its parent (ADR 0007's follow-up):
 * the same session file, its side metadata and boundary message rewritten out.
 * The caller moves the page off the session first — its wrapper is shut down,
 * and a view left on it would end like an extension's `ctx.shutdown()`. Answers
 * the failure to show, or the promoted session's catalogue row.
 */
export async function promoteSideChat(
  sessionId: string,
  translate: (key: (typeof PROMOTE_REFUSAL_MESSAGES)[keyof typeof PROMOTE_REFUSAL_MESSAGES]) => string,
): Promise<{ session: SessionInfo } | { error: string }> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/promote`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    cache: "no-store",
  });
  const data = await res.json().catch(() => null) as { session?: SessionInfo; code?: string; error?: string } | null;
  if (res.ok && data?.session) return { session: data.session };
  const code = data?.code as keyof typeof PROMOTE_REFUSAL_MESSAGES | undefined;
  return {
    error: code && code in PROMOTE_REFUSAL_MESSAGES
      ? translate(PROMOTE_REFUSAL_MESSAGES[code])
      : data?.error ?? `HTTP ${res.status}`,
  };
}
