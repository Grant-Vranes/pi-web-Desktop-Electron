import { existsSync, mkdirSync, statSync, writeFileSync } from "fs";
import { join, resolve } from "path";
import { NextResponse } from "next/server";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { refusal } from "@/lib/errors";
import { invalidateSessionListCache, readSessionInfo, resolveSessionPath } from "@/lib/session-reader";
import { SESSION_ID_PATTERN } from "@/lib/session-ui-state-shared";
import { isRecord } from "@/lib/is-record";

export const runtime = "nodejs";

// An imported session is buffered whole before its header is checked. Large
// sessions exist (the read-only manager cache tops out at 64MB), so the cap
// stays generous; a local single-user app pays the memory for a moment.
const MAX_IMPORT_BYTES = 256 * 1024 * 1024;

/** The directory name pi files a cwd's sessions under (its own encoding). */
function sessionDirFor(cwd: string): string {
  const safePath = `--${resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  return join(getAgentDir(), "sessions", safePath);
}

/** The file name pi gives a session: its timestamp with `:` and `.` flattened, then the id. */
function sessionFileName(timestamp: string, id: string): string {
  return `${timestamp.replace(/[:.]/g, "-")}_${id}.jsonl`;
}

function sessionHeaderOf(text: string): { header: Record<string, unknown>; body: string } | null {
  const newline = text.indexOf("\n");
  const headerLine = (newline === -1 ? text : text.slice(0, newline)).trim();
  const body = newline === -1 ? "" : text.slice(newline + 1);
  try {
    const header = JSON.parse(headerLine) as unknown;
    return isRecord(header) && header.type === "session" ? { header, body } : null;
  } catch {
    return null;
  }
}

export async function POST(req: Request) {
  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw refusal("No session file was uploaded", 400);
    }
    if (file.size > MAX_IMPORT_BYTES) {
      return NextResponse.json({ error: "Session file too large", code: "too-large" }, { status: 413 });
    }

    const text = await file.text();
    const parsed = sessionHeaderOf(text);
    if (!parsed) {
      throw refusal("The file does not start with a pi session header", 400);
    }
    const { header, body } = parsed;
    const id = header.id;
    if (typeof id !== "string" || !SESSION_ID_PATTERN.test(id)) {
      throw refusal("The session header carries no valid session id", 400);
    }
    const timestamp = typeof header.timestamp === "string" && header.timestamp
      ? header.timestamp
      : new Date().toISOString();

    // Re-home the session when the picker chose a folder; sessions carried over
    // from another machine point at a cwd that does not exist here. The header's
    // cwd is the folder the agent runs in, so a copy kept as-is would only read.
    const requestedCwd = form.get("cwd");
    let cwd = typeof header.cwd === "string" && header.cwd ? header.cwd : "";
    if (typeof requestedCwd === "string" && requestedCwd.trim() !== "") {
      const target = resolve(requestedCwd.trim());
      if (!target || !existsSync(target) || !statSync(target).isDirectory()) {
        throw refusal(`Directory does not exist: ${target}`, 400);
      }
      cwd = target;
      header.cwd = cwd;
    }
    if (!cwd) {
      throw refusal("The session header carries no cwd", 400);
    }

    if (await resolveSessionPath(id)) {
      throw refusal(`A session with the id ${id} already exists`, 409);
    }

    const dir = sessionDirFor(cwd);
    mkdirSync(dir, { recursive: true });
    const filePath = join(dir, sessionFileName(timestamp, id));

    // One line per entry, the header first — the header may have been re-homed,
    // every other byte passes through unchanged.
    const headerLine = `${JSON.stringify(header)}\n`;
    writeFileSync(filePath, headerLine + body, { flag: "wx" });

    invalidateSessionListCache();
    const session = await readSessionInfo(filePath);
    if (!session) {
      throw new Error("The imported session could not be read back");
    }
    return NextResponse.json(session);
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json(
      { error: message, ...(typeof status === "number" ? { status } : {}) },
      { status: typeof status === "number" ? status : 500 },
    );
  }
}
