import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { NextResponse } from "next/server";
import { isApiRequestAllowed } from "@/lib/request-security";
import { getTodosAttachmentsDir, readTodos } from "@/lib/todos";

export const dynamic = "force-dynamic";

// One attachment file, by id (lib/todos.ts: files live under
// pi-web-todos-attachments/<id>, metadata in the JSON). The id must be a
// UUID, so the path has no room for traversal; the metadata supplies the
// display name and type.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "Cache-Control": "no-store" };

function findAttachment(id: string) {
  for (const group of readTodos()) {
    for (const task of group.tasks) {
      const attachment = task.attachments.find((entry) => entry.id === id);
      if (attachment) return attachment;
    }
  }
  return null;
}

// GET /api/todos/attachments/<id> (?download=1 forces a download).
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403, headers: NO_STORE });
  }
  const { id } = await params;
  if (!UUID_PATTERN.test(id)) {
    return NextResponse.json({ error: "Invalid attachment id" }, { status: 400, headers: NO_STORE });
  }
  const attachment = findAttachment(id);
  if (!attachment) {
    return NextResponse.json({ error: "Attachment not found" }, { status: 404, headers: NO_STORE });
  }
  const path = join(getTodosAttachmentsDir(), id);
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch {
    return NextResponse.json({ error: "Attachment file is missing" }, { status: 404, headers: NO_STORE });
  }
  const data = await readFile(path);
  const download = new URL(req.url).searchParams.get("download") === "1";
  // A filename* wins over a filename with special characters; both names are
  // the metadata's cleaned label, which has no path separators or quotes.
  const disposition = download ? "attachment" : "inline";
  const headers = new Headers(NO_STORE);
  headers.set("Content-Type", attachment.type || "application/octet-stream");
  headers.set("Content-Length", String(size));
  headers.set(
    "Content-Disposition",
    `${disposition}; filename="attachment-${id.slice(0, 8)}"; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
  );
  return new NextResponse(new Uint8Array(data), { headers });
}
