import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { errorMessage } from "@/lib/errors";
import { appIconStatus, installAppIconOverride, removeAppIconOverride } from "@/lib/app-icon-server";

export const dynamic = "force-dynamic";

// Settings › General › App icon: a user-settable Linux dock icon. The deb's
// .desktop entry reads `Icon=pi-web` from /usr/share/icons/hicolor, which is
// root-owned; the override the user picks in Settings lands under
// ~/.local/share/icons/hicolor with the same name and wins the XDG lookup
// without root. Non-Linux servers answer supported:false and the UI hides.

export async function GET() {
  return NextResponse.json(await appIconStatus());
}

export async function PUT(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(req)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  try {
    await installAppIconOverride(body as Record<string, unknown>);
    return NextResponse.json(await appIconStatus());
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 400 });
  }
}

export async function DELETE(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  await removeAppIconOverride();
  return NextResponse.json(await appIconStatus());
}
