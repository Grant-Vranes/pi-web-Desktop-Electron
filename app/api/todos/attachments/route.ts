import { mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NextResponse } from "next/server";
import { isApiRequestAllowed } from "@/lib/request-security";
import { readTodos, getTodosAttachmentsDir, TodosFullError, TodoMissingError, TodosLockedError, updateTodos } from "@/lib/todos";
import {
  MAX_ATTACHMENTS_PER_TASK,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_NAME_LENGTH,
} from "@/lib/todos-shared";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

// Attachment uploads for the todo panel (lib/todos.ts holds the store; files
// live under pi-web-todos-attachments/<id>, the JSON keeps the metadata).
// One POST takes any number of files for one task; each file is written under
// a fresh UUID first, then the metadata enters the store — a refused metadata
// write leaves an orphan file under a UUID nobody references, which is
// harmless.

const NO_STORE = { "Cache-Control": "no-store" };

function refusal(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers: NO_STORE });
}

function cleanName(raw: string): string {
  // Strip path separators and C0 controls: the file lives under its UUID, the
  // name is a label. (A character class: backslash, slash, C0, DEL.)
  const safe = raw.replace(/[\\/\u0000-\u001f\u007f]/g, "").trim();
  return Array.from(safe).slice(0, MAX_ATTACHMENT_NAME_LENGTH).join("");
}

// POST /api/todos/attachments - multipart: taskId + one or more files.
export async function POST(req: Request) {
  if (!isApiRequestAllowed(req)) return refusal(403, "Untrusted API request");

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return refusal(400, "Expected multipart form data");
  }
  const taskId = form.get("taskId");
  if (typeof taskId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(taskId)) {
    return refusal(400, "A taskId is required");
  }
  const files = form.getAll("files").filter((entry): entry is File => entry instanceof File);
  if (files.length === 0) return refusal(400, "No files were sent");
  if (files.length > MAX_ATTACHMENTS_PER_TASK) {
    return refusal(400, `At most ${MAX_ATTACHMENTS_PER_TASK} attachments per request`);
  }

  const task = readTodos()
    .flatMap((group) => group.tasks)
    .find((entry) => entry.id === taskId);
  if (!task) return refusal(404, "That task no longer exists");
  if (task.attachments.length + files.length > MAX_ATTACHMENTS_PER_TASK) {
    return refusal(409, `At most ${MAX_ATTACHMENTS_PER_TASK} attachments per task`);
  }
  for (const file of files) {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      return refusal(413, `"${cleanName(file.name)}" is over ${Math.floor(MAX_ATTACHMENT_BYTES / (1024 * 1024))} MB`);
    }
  }

  const dir = getTodosAttachmentsDir();
  try {
    mkdirSync(dir, { recursive: true });
  } catch (error) {
    return refusal(500, errorMessage(error));
  }

  const uploaded: string[] = [];
  try {
    for (const file of files) {
      const id = crypto.randomUUID();
      const buffer = Buffer.from(await file.arrayBuffer());
      await writeFile(join(dir, id), buffer);
      uploaded.push(id);
      await updateTodos({
        action: "add-attachment",
        taskId,
        attachment: {
          id,
          name: cleanName(file.name) || "file",
          size: buffer.byteLength,
          type: file.type || "",
        },
      });
    }
  } catch (error) {
    if (error instanceof TodosFullError) return refusal(409, error.message);
    if (error instanceof TodoMissingError) return refusal(404, error.message);
    if (error instanceof TodosLockedError) return refusal(409, error.message);
    return refusal(500, errorMessage(error));
  }

  return NextResponse.json({ groups: readTodos(), ids: uploaded }, { headers: NO_STORE });
}
