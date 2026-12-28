import { randomUUID } from "crypto";
import { createReadStream, mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { basename, join } from "path";
import { Readable } from "stream";
import { pathToFileURL } from "url";
import { NextResponse } from "next/server";
import { getPackageDir } from "@earendil-works/pi-coding-agent";
import { resolveSessionPath } from "@/lib/session-reader";
import { contentDisposition } from "@/lib/content-disposition";

export const runtime = "nodejs";

type ExportHtmlModule = {
  exportFromFile: (inputPath: string, outputPath: string) => Promise<string>;
};

// What `pi --export` runs. Starting the CLI for it loads all of pi first, which
// takes seconds on some machines; the export itself is about 10 ms per MB.
async function exportSession(filePath: string, outputPath: string): Promise<void> {
  const exporterUrl = pathToFileURL(join(getPackageDir(), "dist", "core", "export-html", "index.js")).href;
  // A runtime file URL: keep the import native for Node instead of bundling.
  const { exportFromFile } = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ exporterUrl)) as ExportHtmlModule;
  await exportFromFile(filePath, outputPath);
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const url = new URL(req.url);
  const inline = url.searchParams.get("inline") === "1";
  // `format=jsonl` hands out the session's own file: the one format an import
  // can turn back into a session. The HTML render is for reading, not for that.
  const format = url.searchParams.get("format") === "jsonl" ? "jsonl" : "html";

  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    if (format === "jsonl") {
      const fileName = `pi-session-${basename(filePath, ".jsonl")}.jsonl`;
      // Streamed: a retained session can be far larger than the HTML render's input.
      const stream = Readable.toWeb(createReadStream(filePath)) as ReadableStream<Uint8Array>;
      return new Response(stream, {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": contentDisposition(inline ? "inline" : "attachment", fileName, "session.jsonl"),
          "Cache-Control": "no-cache",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    // Per-request private directory. A fixed /tmp/pi-web-export is created by
    // whichever OS user runs the first WebUI process; other users on the same
    // host then cannot write into it and history export fails.
    const tempDir = mkdtempSync(join(tmpdir(), "pi-web-export-"));
    const sessionBase = basename(filePath, ".jsonl");
    const fileName = `pi-session-${sessionBase}.html`;
    const outputPath = join(tempDir, `${randomUUID()}.html`);

    try {
      await exportSession(filePath, outputPath);

      const html = readFileSync(outputPath, "utf8");
      return new Response(html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Disposition": contentDisposition(inline ? "inline" : "attachment", fileName, "session.html"),
          "Cache-Control": "no-cache",
          "Content-Security-Policy": "frame-ancestors 'none'",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "DENY",
        },
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
