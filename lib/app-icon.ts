/**
 * User-settable Linux dock icon (Settings › General › App icon).
 *
 * The deb installs `/usr/share/icons/hicolor/<size>x<size>/apps/pi-web.png`
 * (electron-builder maps `linux.icon` onto `Icon=<executableName>` in the
 * .desktop entry), so a user-level override with the same name under
 * `~/.local/share/icons/hicolor` wins the XDG icon lookup without root.
 * Files: `lib/app-icon-server.ts` (writes), `lib/app-icon-client.ts`
 * (SVG rasterization), `app/api/app-icon/route.ts`, `components/AppIconSettings.tsx`.
 */

/** The icon name in the deb's .desktop entry: `linux.executableName`. */
export const APP_ICON_NAME = "pi-web";

/** Hicolor sizes written for the override; the deb ships 512 and smaller via its PNG icon. */
export const APP_ICON_SIZES = [512, 256, 128, 64, 48, 32, 16] as const;

/** An SVG icon file is vector markup; 1 MiB covers every reasonable icon (skills-content's cap). */
export const APP_ICON_MAX_SVG_BYTES = 1024 * 1024;

/** Each rasterized PNG data URL is decoded and signature-checked before it lands on disk. */
export const APP_ICON_MAX_PNG_BYTES = 2 * 1024 * 1024;

const PNG_DATA_URL_PREFIX = "data:image/png;base64,";

/** A data URL the client sent for one rasterized size: base64 PNG only. */
export function isPngDataUrl(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(PNG_DATA_URL_PREFIX);
}

/** Strips the data-URL wrapper; `isPngDataUrl` must hold first. */
export function pngDataUrlBody(value: string): string {
  return value.slice(PNG_DATA_URL_PREFIX.length);
}

/**
 * Minimal shape check before the SVG is written or rasterized: it stays a file
 * consumed by the icon theme's rasterizer (which never runs its scripts), so
 * the size cap plus an `<svg` root are enough — a wrong file just fails to render.
 */
export function isValidSvgText(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  const bytes = new TextEncoder().encode(value).length;
  if (bytes > APP_ICON_MAX_SVG_BYTES) return false;
  return /<svg[\s>]/i.test(value);
}

const SIZE_KEYS = new Set<string>(APP_ICON_SIZES.map((size) => String(size)));

/** True when `size` names one of the hicolor directories the override writes. */
export function isAppIconSizeKey(size: unknown): size is string {
  return typeof size === "string" && SIZE_KEYS.has(size);
}

/**
 * Browsers give an SVG `<img>` without width/height attributes no usable natural
 * size (or 300×150), which rasterizes to a stretched or empty image. When the
 * file carries a viewBox, inject width/height from it; otherwise leave the file
 * alone and let the rasterizer fail loudly.
 */
export function normalizeSvgSize(svg: string): string {
  if (/<svg[^>]*\swidth\s*=\s*"/i.test(svg) && /<svg[^>]*\sheight\s*=\s*"/i.test(svg)) return svg;
  const viewBox = /<svg[^>]*\sviewBox\s*=\s*"\s*([-\d.eE+]+)[\s,]+([-\d.eE+]+)[\s,]+([-\d.eE+]+)[\s,]+([-\d.eE+]+)\s*"/i.exec(svg);
  if (!viewBox) return svg;
  const width = Number(viewBox[3]);
  const height = Number(viewBox[4]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return svg;
  return svg.replace(/<svg\b/i, `<svg width="${width}" height="${height}"`);
}
