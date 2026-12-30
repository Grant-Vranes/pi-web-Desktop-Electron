import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  APP_ICON_MAX_PNG_BYTES,
  APP_ICON_NAME,
  APP_ICON_SIZES,
  isAppIconSizeKey,
  isPngDataUrl,
  isValidSvgText,
  pngDataUrlBody,
} from "./app-icon";

/**
 * Writes the Linux dock-icon override under the running user's home (see
 * `lib/app-icon.ts`). Only meaningful on Linux; every caller gates on
 * `linuxDesktop()`, and nothing here has permission to touch system paths.
 */

export function linuxDesktop(): boolean {
  return process.platform === "linux";
}

export function appIconHicolorDir(home: string): string {
  return path.join(home, ".local", "share", "icons", "hicolor");
}

/** Every file an installed override consists of, keyed like the API payload. */
export function appIconOverridePaths(home: string): { svg: string; pngs: Record<string, string> } {
  const hicolor = appIconHicolorDir(home);
  const pngs: Record<string, string> = {};
  for (const size of APP_ICON_SIZES) {
    pngs[String(size)] = path.join(hicolor, `${size}x${size}`, "apps", `${APP_ICON_NAME}.png`);
  }
  return { svg: path.join(hicolor, "scalable", "apps", `${APP_ICON_NAME}.svg`), pngs };
}

export type AppIconStatus = {
  supported: boolean;
  installed: boolean;
  svg: boolean;
  sizes: number[];
};

export async function appIconStatus(home = os.homedir()): Promise<AppIconStatus> {
  const supported = linuxDesktop();
  if (!supported) return { supported, installed: false, svg: false, sizes: [] };
  const paths = appIconOverridePaths(home);
  const svg = existsSync(paths.svg);
  const sizes = APP_ICON_SIZES.filter((size) => existsSync(paths.pngs[String(size)])).map((size) => size);
  return { supported, installed: svg || sizes.length > 0, svg, sizes };
}

export type InstallAppIconInput = {
  svg?: unknown;
  pngs?: unknown;
};

function decodedPng(value: string): Buffer | null {
  const body = Buffer.from(pngDataUrlBody(value), "base64");
  // A strict PNG signature keeps the override directory to real images.
  return body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    && body.length <= APP_ICON_MAX_PNG_BYTES
    ? body
    : null;
}

/** Validates the PUT payload in one pass and writes every file, or throws. */
export async function installAppIconOverride(input: InstallAppIconInput, home: string = os.homedir()): Promise<void> {
  if (!linuxDesktop()) throw new Error("App icon overrides are Linux-only");
  const body = (input ?? {}) as Record<string, unknown>;
  const svg = isValidSvgText(body.svg) ? body.svg : null;
  if (!svg) throw new Error("A valid SVG icon is required");
  if (typeof body.pngs !== "object" || body.pngs === null) throw new Error("Rasterized PNG sizes are required");
  const pngs: [string, Buffer][] = [];
  for (const [size, value] of Object.entries(body.pngs as Record<string, unknown>)) {
    if (!isAppIconSizeKey(size)) throw new Error(`Unsupported icon size: ${size}`);
    if (!isPngDataUrl(value)) throw new Error(`Invalid PNG data URL for size ${size}`);
    const decoded = decodedPng(value);
    if (!decoded) throw new Error(`Invalid PNG for size ${size}`);
    pngs.push([size, decoded]);
  }
  if (pngs.length === 0) throw new Error("Rasterized PNG sizes are required");

  const paths = appIconOverridePaths(home);
  await mkdir(path.dirname(paths.svg), { recursive: true });
  await writeFile(paths.svg, svg);
  for (const [size, data] of pngs) {
    await mkdir(path.dirname(paths.pngs[size]), { recursive: true });
    await writeFile(paths.pngs[size], data);
  }
  await refreshIconCaches(home);
}

/** Removes every override file; missing files are fine, so a partial install resets fully. */
export async function removeAppIconOverride(home: string = os.homedir()): Promise<void> {
  if (!linuxDesktop()) return;
  const paths = appIconOverridePaths(home);
  await rm(paths.svg, { force: true });
  for (const file of Object.values(paths.pngs)) {
    await rm(file, { force: true });
  }
  await refreshIconCaches(home);
}

const REFRESH_TIMEOUT_MS = 10_000;

/**
 * Best-effort cache refresh: the freedesktop lookup reads `~/.local/share/icons`
 * directly, but a stale `icon-cache` in a theme dir or a GNOME Shell that only
 * re-resolves on cache changes makes the dock keep the old icon. Both commands
 * may be absent or fail on a root-owned cache — none of that invalidates the
 * files we just wrote.
 */
async function refreshIconCaches(home: string): Promise<void> {
  await runBestEffort("gtk-update-icon-cache", ["-f", appIconHicolorDir(home)]);
  await runBestEffort("update-desktop-database", [path.join(home, ".local", "share", "applications")]);
}

async function runBestEffort(command: string, args: string[]): Promise<void> {
  await new Promise<void>((resolve) => {
    try {
      const child = spawn(command, args, { stdio: "ignore" });
      child.on("error", () => resolve());
      child.on("close", () => resolve());
      // A hung cache tool must not hold the API request open.
      const timer = setTimeout(() => {
        child.kill();
        resolve();
      }, REFRESH_TIMEOUT_MS);
      child.on("close", () => clearTimeout(timer));
    } catch {
      resolve();
    }
  });
}

