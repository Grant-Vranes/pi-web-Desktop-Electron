import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import {
  readTodos,
  TodoMissingError,
  TodosFullError,
  TodosLockedError,
  updateTodos,
} from "@/lib/todos";
import { parseTodoRequest, type TodoStateResponse } from "@/lib/todos-shared";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

// The todo list (lib/todos.ts, lib/todos-shared.ts has the rules). Project
// keys are not checked against the sidebar's projects: a task whose project is
// gone keeps its stored root for its label, and the global view still shows it.

const NO_STORE = { "Cache-Control": "no-store" };

// GET /api/todos - the whole list of groups; the client filters by project.
export async function GET() {
  return NextResponse.json({ groups: readTodos() } satisfies TodoStateResponse, { headers: NO_STORE });
}

// POST /api/todos - one change; answers with the tasks after it.
export async function POST(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403, headers: NO_STORE });
  }
  if (!hasJsonContentType(req)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415, headers: NO_STORE });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400, headers: NO_STORE });
  }
  const parsed = parseTodoRequest(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE });
  }

  try {
    const groups = await updateTodos(parsed.request);
    return NextResponse.json({ groups } satisfies TodoStateResponse, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof TodosLockedError) {
      return NextResponse.json({ error: error.message }, { status: 409, headers: NO_STORE });
    }
    if (error instanceof TodosFullError) {
      return NextResponse.json({ error: error.message }, { status: 409, headers: NO_STORE });
    }
    if (error instanceof TodoMissingError) {
      return NextResponse.json({ error: error.message }, { status: 404, headers: NO_STORE });
    }
    return NextResponse.json({ error: errorMessage(error) }, { status: 500, headers: NO_STORE });
  }
}
