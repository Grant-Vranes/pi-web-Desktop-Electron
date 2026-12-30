import { NextResponse } from "next/server";
import { resolveSessionPath, openSessionManager } from "@/lib/session-reader";
import { getLiveRpcSession } from "@/lib/rpc-manager";
import { searchBranchEntries, CHAT_SEARCH_MAX_QUERY } from "@/lib/chat-search-entries";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const query = (new URL(req.url).searchParams.get("q") ?? "").trim();
  const headers = { "Cache-Control": "no-store" };
  if (query.length > CHAT_SEARCH_MAX_QUERY) {
    return NextResponse.json({ error: "Search query exceeds 200 characters" }, { status: 400, headers });
  }
  try {
    // The same session resolution the context route uses: a live session
    // searches its in-memory manager (entries not persisted yet included),
    // otherwise the file. `getBranch()` is the active branch, the one the chat
    // renders — hits on a side branch the reader cannot jump to are left out.
    const liveRpc = getLiveRpcSession(id);
    const filePath = liveRpc ? null : await resolveSessionPath(id);
    if (!liveRpc && !filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404, headers });
    }
    const sm = liveRpc?.inner.sessionManager ?? openSessionManager(filePath!);
    return NextResponse.json(searchBranchEntries(sm.getBranch(), query), { headers });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500, headers });
  }
}
