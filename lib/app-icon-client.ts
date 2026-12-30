"use client";

import { APP_ICON_SIZES, isValidSvgText, normalizeSvgSize } from "./app-icon";

/**
 * The browser rasterizes the SVG — no native dependency is available to the
 * Next server subprocess. Each size is drawn onto a canvas and returned as a
 * PNG data URL for `PUT /api/app-icon`.
 */
export async function rasterizeSvgToPngs(svg: string): Promise<Record<string, string>> {
  const normalized = normalizeSvgSize(svg);
  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalized)}`;
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("invalid-svg"));
    image.src = dataUrl;
  });
  if (!image.naturalWidth || !image.naturalHeight) {
    throw new Error("invalid-svg");
  }
  const pngs: Record<string, string> = {};
  for (const size of APP_ICON_SIZES) {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas-unavailable");
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(image, 0, 0, size, size);
    const url = canvas.toDataURL("image/png");
    if (!url.startsWith("data:image/png;base64,")) throw new Error("canvas-unavailable");
    pngs[String(size)] = url;
  }
  return pngs;
}

export type AppIconStatus = {
  supported: boolean;
  installed: boolean;
  svg: boolean;
  sizes: number[];
};

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    return typeof body.error === "string" ? body.error : `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

export async function fetchAppIconStatus(): Promise<AppIconStatus> {
  const res = await fetch("/api/app-icon");
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as AppIconStatus;
}

export async function applyAppIcon(svg: string): Promise<AppIconStatus> {
  if (!isValidSvgText(svg)) throw new Error("invalid-svg");
  const pngs = await rasterizeSvgToPngs(svg);
  const res = await fetch("/api/app-icon", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ svg, pngs }),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as AppIconStatus;
}

export async function resetAppIcon(): Promise<AppIconStatus> {
  const res = await fetch("/api/app-icon", { method: "DELETE" });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as AppIconStatus;
}
