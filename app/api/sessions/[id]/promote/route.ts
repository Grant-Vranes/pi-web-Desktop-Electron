import { NextResponse } from "next/server";
import { getRpcSession } from "@/lib/rpc-manager";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { promoteSideSession, SessionForkError } from "@/lib/session-fork";
import { invalidateSessionListCache, invalidateSessionManagerCache, readSessionInfo, resolveSessionPath } from "@/lib/session-reader";
import { errorMessage, httpErrorStatus, refusal } from "@/lib/errors";
import type { SessionInfo } from "@/lib/types";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

interface PromoteResponse {
  /** The same session, now a visible fork of its parent. */
  session: SessionInfo;
}

function refusalResponse(status: number, code: string, error: string) {
  return NextResponse.json({ error, code }, { status, headers: NO_STORE });
}

// POST /api/sessions/[id]/promote - a side chat becomes a visible fork of its
// parent (ADR 0007's follow-up): the file is rewritten without its side
// metadata and boundary message (promoteSideSession()), so the list shows it
// and reopening runs the session's own tools. Same session id and file; the
// family it hid in loses the row. A live wrapper is shut down first (it keeps
// the metadata and the tool policy in memory), refused while it runs.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isApiRequestAllowed(req)) return refusalResponse(403, "request-denied", "Untrusted API request");
  if (!hasJsonContentType(req)) return refusalResponse(415, "request-denied", "Content-Type must be application/json");
  const { id } = await params;

  try {
    const wrapper = getRpcSession(id);
    const sourcePath = (wrapper?.isAlive() ? wrapper.sessionFile : "") || await resolveSessionPath(id);
    if (!sourcePath) {
      invalidateSessionListCache();
      return refusalResponse(404, "not_found", "Session not found");
    }
    if (wrapper?.isAlive()) {
      if (wrapper.isRunning()) throw refusal("Wait for the current response to finish before promoting.", 409);
      await wrapper.shutdown();
    }
    promoteSideSession(sourcePath);
    invalidateSessionManagerCache(sourcePath);
    invalidateSessionListCache();
    const session = await readSessionInfo(sourcePath);
    if (!session) throw new Error("The promoted session could not be read");
    return NextResponse.json({ session } satisfies PromoteResponse, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof SessionForkError) return refusalResponse(409, error.code, error.message);
    if (httpErrorStatus(error) !== 500) return refusalResponse(409, "running", errorMessage(error));
    return refusalResponse(500, "failed", errorMessage(error));
  }
}
