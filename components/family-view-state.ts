/**
 * Which family member the main chat was showing, per browser tab.
 *
 * The Agents strip and switcher put a family member (a side chat or a
 * subagent) into the main chat, and a reload keeps it through the URL. But
 * switching to another session replaces that URL, and picking the family's
 * parent row again used to land on the main agent — the family's focus was
 * lost where the side-panel tabs' active tab is not (#?  side-tab restore).
 * This memory keeps the member per root session, so returning to the family
 * from outside resumes where the main chat was.
 *
 * sessionStorage is the per-tab store the side tabs use too: the memory is
 * this tab's view, not the profile's. Writes record every family member the
 * main chat shows, the root included, so an explicit "Main agent" pick is
 * what a later return restores. Reads validate nothing here: the caller
 * checks the member still exists and still belongs to the family.
 * Best-effort (silently ignored when unavailable).
 */

const FAMILY_VIEW_PREFIX = "pi-web:family-view:";

export const familyViewKey = (rootSessionId: string) => `${FAMILY_VIEW_PREFIX}${rootSessionId}`;

function getBrowserStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function rememberFamilyView(
  rootSessionId: string,
  memberId: string,
  storage: Storage | null = getBrowserStorage(),
): void {
  if (!storage || !rootSessionId || !memberId) return;
  try {
    storage.setItem(familyViewKey(rootSessionId), memberId);
  } catch {
    // storage unavailable — memory is best-effort
  }
}

export function readFamilyView(
  rootSessionId: string,
  storage: Storage | null = getBrowserStorage(),
): string | null {
  if (!storage || !rootSessionId) return null;
  try {
    return storage.getItem(familyViewKey(rootSessionId));
  } catch {
    return null;
  }
}
