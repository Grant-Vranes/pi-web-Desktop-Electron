import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { errorMessage } from "@/lib/errors";
import { getGlobalSettingsPath, readGlobalSettings, updateGlobalSettings } from "@/lib/global-settings-file";
import { normalizePresetPromptList, readPresetPrompts, type PresetPrompt } from "@/lib/preset-prompts";

export const dynamic = "force-dynamic";

const SETTINGS_KEY = "presetPrompts";

export async function GET(request: Request) {
  if (!(await isApiRequestAllowed(request))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  try {
    const prompts = await readGlobalSettings(getGlobalSettingsPath(), readPresetPrompts);
    return NextResponse.json({ prompts });
  } catch (cause) {
    return NextResponse.json({ error: errorMessage(cause) }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  if (!(await isApiRequestAllowed(request))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Expected a JSON object" }, { status: 400 });
  }
  const prompts = normalizePresetPromptList((body as { prompts?: unknown }).prompts);
  if (!prompts) {
    return NextResponse.json({ error: "Each preset needs a unique id, a name and a prompt" }, { status: 400 });
  }
  try {
    const saved: PresetPrompt[] = await updateGlobalSettings(getGlobalSettingsPath(), (current) => {
      current[SETTINGS_KEY] = prompts;
      return prompts;
    });
    return NextResponse.json({ prompts: saved });
  } catch (cause) {
    return NextResponse.json({ error: errorMessage(cause) }, { status: 500 });
  }
}
