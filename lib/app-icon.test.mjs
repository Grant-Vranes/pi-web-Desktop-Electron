import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { APP_ICON_SIZES, isAppIconSizeKey, isPngDataUrl, isValidSvgText, normalizeSvgSize, pngDataUrlBody } = await jiti.import("./app-icon.ts");
const { appIconOverridePaths, appIconStatus, installAppIconOverride, removeAppIconOverride } = await jiti.import("./app-icon-server.ts");

// A real 1×1 transparent PNG, as the client's canvas rasterizer would produce.
const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const VALID_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7"/></svg>`;

test("svg validation accepts svg markup and rejects anything else at the size cap", () => {
  assert.equal(isValidSvgText(VALID_SVG), true);
  assert.equal(isValidSvgText(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>`), true);
  for (const value of [null, undefined, 42, "", "<html><body/></html>", "svg", "< div>"]) {
    assert.equal(isValidSvgText(value), false, String(value));
  }
  assert.equal(isValidSvgText(`<svg> ${"x".repeat(1024 * 1024 + 1)} </svg>`), false);
});

test("png data urls are recognized and unwrapped, other urls are not", () => {
  assert.equal(isPngDataUrl(TINY_PNG_DATA_URL), true);
  assert.equal(pngDataUrlBody(TINY_PNG_DATA_URL), TINY_PNG_DATA_URL.slice("data:image/png;base64,".length));
  for (const value of [undefined, null, "", "data:image/jpeg;base64,AAAA", "data:image/png+xml;base64,AAAA"]) {
    assert.equal(isPngDataUrl(value), false, String(value));
  }
});

test("size keys cover exactly the hicolor directories written", () => {
  assert.deepEqual([...APP_ICON_SIZES], [512, 256, 128, 64, 48, 32, 16]);
  for (const size of APP_ICON_SIZES) assert.equal(isAppIconSizeKey(String(size)), true);
  assert.equal(isAppIconSizeKey("1024"), false);
  assert.equal(isAppIconSizeKey("64 "), false);
  assert.equal(isAppIconSizeKey(64), false);
});

test("normalizeSvgSize injects width and height from the viewBox only when missing", () => {
  assert.equal(
    normalizeSvgSize(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 32"><path d="M0 0"/></svg>`),
    `<svg width="48" height="32" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 32"><path d="M0 0"/></svg>`,
  );
  // A non-positive viewBox size is left alone: the rasterizer fails loudly instead.
  assert.equal(
    normalizeSvgSize(`<svg viewBox="0 0 0 32"/>`),
    `<svg viewBox="0 0 0 32"/>`,
  );
  assert.equal(
    normalizeSvgSize(`<svg width="16" height="16" viewBox="0 0 16 16"/>`),
    `<svg width="16" height="16" viewBox="0 0 16 16"/>`,
  );
  assert.equal(normalizeSvgSize(`<svg xmlns="http://www.w3.org/2000/svg"/>`), `<svg xmlns="http://www.w3.org/2000/svg"/>`);
});

test("override paths mirror the deb's hicolor layout under the user's home", () => {
  const paths = appIconOverridePaths("/home/akio");
  assert.equal(paths.svg, path.join("/home/akio/.local/share/icons/hicolor/scalable/apps/pi-web.svg"));
  for (const size of APP_ICON_SIZES) {
    assert.equal(paths.pngs[String(size)], path.join(`/home/akio/.local/share/icons/hicolor/${size}x${size}/apps/pi-web.png`));
  }
});

test("install writes the svg and every sent png, then remove clears all of them", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "pi-web-app-icon-"));
  try {
    await installAppIconOverride({ svg: VALID_SVG, pngs: { "512": TINY_PNG_DATA_URL, "48": TINY_PNG_DATA_URL } }, home);
    const paths = appIconOverridePaths(home);
    assert.equal(existsSync(paths.svg), true);
    assert.equal(existsSync(paths.pngs["512"]), true);
    assert.equal(existsSync(paths.pngs["48"]), true);
    assert.equal(existsSync(paths.pngs["256"]), false);

    const status = await appIconStatus(home);
    assert.equal(status.installed, true);
    assert.equal(status.svg, true);
    assert.deepEqual(status.sizes.sort((a, b) => b - a), [512, 48]);

    await removeAppIconOverride(home);
    assert.equal(existsSync(paths.svg), false);
    assert.equal(existsSync(paths.pngs["512"]), false);
    const cleared = await appIconStatus(home);
    assert.equal(cleared.installed, false);
    assert.deepEqual(cleared.sizes, []);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("install refuses payloads that are not a validated svg plus signed pngs", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "pi-web-app-icon-"));
  try {
    await assert.rejects(installAppIconOverride({}, home), /SVG/);
    await assert.rejects(installAppIconOverride({ svg: "<html/>", pngs: { "512": TINY_PNG_DATA_URL } }, home), /SVG/);
    await assert.rejects(installAppIconOverride({ svg: VALID_SVG }, home), /PNG/);
    await assert.rejects(installAppIconOverride({ svg: VALID_SVG, pngs: {} }, home), /PNG/);
    await assert.rejects(installAppIconOverride({ svg: VALID_SVG, pngs: { "1024": TINY_PNG_DATA_URL } }, home), /size/);
    await assert.rejects(installAppIconOverride({ svg: VALID_SVG, pngs: { "512": "data:image/jpeg;base64,AAAA" } }, home), /PNG data URL/);
    await assert.rejects(
      installAppIconOverride({ svg: VALID_SVG, pngs: { "512": "data:image/png;base64,AAAA" } }, home),
      /Invalid PNG/,
    );
    const paths = appIconOverridePaths(home);
    assert.equal(existsSync(paths.svg), false);
    assert.equal(existsSync(paths.pngs["512"]), false);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("remove without an installed override succeeds and status reports an empty install", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "pi-web-app-icon-"));
  try {
    await removeAppIconOverride(home);
    const status = await appIconStatus(home);
    assert.equal(status.installed, false);
    assert.deepEqual(status.sizes, []);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
