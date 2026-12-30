import { copyText } from "./clipboard";

/**
 * Copy a rendered message as a vector (SVG) image.
 *
 * The message's Markdown blocks (`[data-message-text]`) are cloned out of the
 * DOM with every element's computed style inlined, so the SVG carries the exact
 * formatting and theme colors it shows in the chat: the app's stylesheet, CSS
 * variables and fonts do not travel with the picture, but resolved colors,
 * margins, borders, lists, tables, code fences and KaTeX layout all do. Images
 * inside the message are inlined as data URLs, because an SVG used as an image
 * loads nothing it links to.
 */

interface SerializedPart {
  html: string;
  width: number;
  height: number;
}

/** Properties that say how the page behaves, not how the picture should look. */
const SKIP_PROPERTIES = new Set([
  "cursor",
  "pointer-events",
  "touch-action",
  "user-select",
  "-webkit-user-select",
  "caret-color",
  "resize",
  "outline",
  "outline-color",
  "outline-style",
  "outline-width",
  "will-change",
  "transition",
  "transition-delay",
  "transition-duration",
  "transition-property",
  "transition-timing-function",
  "animation",
  "animation-delay",
  "animation-duration",
  "animation-name",
  "animation-timing-function",
  "animation-iteration-count",
  "animation-fill-mode",
  "animation-direction",
  "animation-play-state",
  "content-visibility",
  "contain-intrinsic-size",
  "contain-intrinsic-width",
  "contain-intrinsic-height",
  "contain-intrinsic-block-size",
  "scrollbar-width",
  "scrollbar-gutter",
  "overscroll-behavior",
  "overscroll-behavior-x",
  "overscroll-behavior-y",
]);

function inlineComputedStyles(source: Element, target: Element): void {
  const computed = getComputedStyle(source);
  const rules: string[] = [];
  for (const property of computed) {
    if (SKIP_PROPERTIES.has(property)) continue;
    const value = computed.getPropertyValue(property);
    if (!value) continue;
    rules.push(`${property}:${value}`);
  }
  target.setAttribute("style", rules.join(";"));
}

async function inlineImages(clone: HTMLElement): Promise<void> {
  await Promise.all(Array.from(clone.querySelectorAll("img")).map(async (img) => {
    const src = img.getAttribute("src");
    if (!src || src.startsWith("data:")) return;
    try {
      const response = await fetch(src, { credentials: "same-origin" });
      if (!response.ok) return;
      const blob = await response.blob();
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      img.setAttribute("src", dataUrl);
    } catch {
      // Leave the src as it is; an app that pastes may still resolve it.
    }
  }));
}

async function serializeElement(source: HTMLElement): Promise<SerializedPart> {
  const clone = source.cloneNode(true) as HTMLElement;
  const sources = [source, ...source.querySelectorAll("*")];
  const targets = [clone, ...clone.querySelectorAll("*")];
  for (let i = 0; i < sources.length; i++) inlineComputedStyles(sources[i], targets[i]);
  await inlineImages(clone);
  const rect = source.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) throw new Error("Message is not rendered");
  return {
    html: new XMLSerializer().serializeToString(clone),
    width: Math.ceil(rect.width),
    height: Math.ceil(rect.height),
  };
}

/** Compose the SVG document the parts go into: one column, padded, on the
 * theme's own background. Pure, so tests can check it without a DOM.
 */
const SVG_PADDING = 16;
const SVG_GAP = 8;

export function buildSvgDocument(
  parts: SerializedPart[],
  background: string,
  padding = SVG_PADDING,
  gap = SVG_GAP,
): string {
  if (parts.length === 0) throw new Error("No message content to serialize");
  const width = Math.ceil(Math.max(...parts.map((part) => part.width))) + padding * 2;
  const height = Math.ceil(padding * 2 +
    parts.reduce((sum, part, index) => sum + part.height + (index > 0 ? gap : 0), 0));
  const body = parts.map((part) => part.html).join("");
  const wrapper = `<div xmlns="http://www.w3.org/1999/xhtml" style="background:${background};padding:${padding}px;display:flex;flex-direction:column;gap:${gap}px;box-sizing:border-box;width:${width}px;">${body}</div>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<foreignObject x="0" y="0" width="${width}" height="${height}">${wrapper}</foreignObject></svg>`;
}

/**
 * Rasterize the SVG once, at the display's own sharpness: pasting an image
 * works everywhere, while `image/svg+xml` and HTML carry the same picture as
 * vectors into the apps that take them. Tainting (an element with external
 * media) or a failed load leaves the PNG out; the formats that remain still
 * copy.
 */
async function svgToPngBlob(svg: string, width: number, height: number): Promise<Blob | null> {
  if (typeof document === "undefined") return null;
  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const image = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("SVG image failed to load"));
      image.src = dataUrl;
    });
    const scale = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3);
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.scale(scale, scale);
    context.drawImage(image, 0, 0, width, height);
    return await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob((blob) => resolve(blob), "image/png");
      } catch {
        resolve(null);
      }
    });
  } catch {
    return null;
  } finally {
    image.src = "";
  }
}

function readableBackground(): string {
  for (const element of [document.body, document.documentElement]) {
    const color = getComputedStyle(element).backgroundColor;
    if (color && color !== "transparent" && !/^rgba\(0, 0, 0, 0/.test(color)) return color;
  }
  return "#ffffff";
}

interface SerializedMessage {
  svg: string;
  width: number;
  height: number;
}

/** Serialize a message root's rendered Markdown blocks into one SVG document. */
export async function serializeMessageSvg(root: HTMLElement): Promise<SerializedMessage | null> {
  const blocks = Array.from(root.querySelectorAll("[data-message-text]"));
  if (blocks.length === 0) return null;
  const parts: SerializedPart[] = [];
  for (const block of blocks) {
    const body = (block.querySelector(".markdown-body") ?? block) as HTMLElement;
    parts.push(await serializeElement(body));
  }
  const svg = buildSvgDocument(parts, readableBackground());
  const width = Math.ceil(Math.max(...parts.map((part) => part.width))) + SVG_PADDING * 2;
  const height = Math.ceil(SVG_PADDING * 2 +
    parts.reduce((sum, part, index) => sum + part.height + (index > 0 ? SVG_GAP : 0), 0));
  return { svg, width, height };
}

/**
 * Put the SVG on the clipboard in every format the browser accepts, richest
 * first. Chromium (and the desktop app) refuses `image/svg+xml` as a write
 * type, so the vector flavor fails as a whole and the chain falls to the
 * PNG: pasting an image works everywhere, while a browser that does take the
 * type keeps it beside the PNG for apps that want vectors. A page that is
 * not a secure context has no clipboard writer at all and copies the SVG
 * source like `/copy` copies text.
 */
async function writeSvgToClipboard(svg: string, width: number, height: number): Promise<boolean> {
  const svgBlob = new Blob([svg], { type: "image/svg+xml" });
  const htmlBlob = new Blob([svg], { type: "text/html" });
  const textBlob = new Blob([svg], { type: "text/plain" });
  const pngBlob = await svgToPngBlob(svg, width, height);
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    /** Each set must itself be supported: one refused type fails the item. */
    const attempts: Array<Record<string, Blob>> = [];
    if (pngBlob) {
      attempts.push({ "image/png": pngBlob, "image/svg+xml": svgBlob, "text/html": htmlBlob });
      attempts.push({ "image/png": pngBlob, "text/html": htmlBlob });
      attempts.push({ "image/png": pngBlob });
    }
    attempts.push({ "text/html": htmlBlob, "text/plain": textBlob });
    for (const types of attempts) {
      try {
        await navigator.clipboard.write([new ClipboardItem(types)]);
        return true;
      } catch { /* try the next, poorer set */ }
    }
  }
  try {
    await copyText(svg);
    return true;
  } catch {
    return false;
  }
}

/** Copy the message the given root belongs to as an SVG image. */
export async function copyMessageSvg(root: HTMLElement): Promise<boolean> {
  const serialized = await serializeMessageSvg(root);
  if (!serialized) return false;
  return writeSvgToClipboard(serialized.svg, serialized.width, serialized.height);
}
