import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { ensureWritableRuntime, userRuntimeBase, stagedTreeIsUsable, LINKED_DIRS } = require("../bin/writable-runtime.js");
const { preparePreviewSecrets } = require("../bin/rotate-preview-secrets.js");

const BUILD_ID = "test-build-id-123";
const PUBLISHED_PREVIEW = {
  previewModeId: "187a04243912e842766b031c8ae4e039",
  previewModeSigningKey: "a6cb3eb43a40bc5906a7c3b6ea7bee61454ac753c56033ddf559119fd886923b",
  previewModeEncryptionKey: "51cd808625edbab713c49062a44fa8d588fd7da6fbf6186834bc54501ec01858",
};

// Tests that rely on Unix directory permissions cannot pass as root, which
// ignores W_OK.
const canSimulateReadOnly = process.platform !== "win32" && process.getuid?.() !== 0;

function makeInstall(t, { readOnly = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-runtime-install-"));
  if (readOnly) {
    // Restore permissions before the rm cleanup below runs.
    const nextDir = path.join(dir, ".next");
    t.after(() => {
      fs.chmodSync(path.join(nextDir, "server"), 0o755);
      fs.chmodSync(nextDir, 0o755);
    });
  }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "pi-web", version: "9.9.9" }));
  fs.writeFileSync(path.join(dir, "next.config.ts"), "export default {};\n");
  for (const name of LINKED_DIRS) fs.mkdirSync(path.join(dir, name));
  const nextDir = path.join(dir, ".next");
  fs.mkdirSync(path.join(nextDir, "server"), { recursive: true });
  fs.writeFileSync(path.join(nextDir, "BUILD_ID"), `${BUILD_ID}\n`);
  fs.writeFileSync(path.join(nextDir, "server", "preview-props.json"), JSON.stringify(PUBLISHED_PREVIEW));
  fs.writeFileSync(path.join(nextDir, "prerender-manifest.json"), JSON.stringify({ preview: { ...PUBLISHED_PREVIEW } }));
  if (readOnly) {
    fs.chmodSync(path.join(nextDir, "server"), 0o555);
    fs.chmodSync(nextDir, 0o555);
  }
  return dir;
}

test("a writable install runs in place", (t) => {
  const pkgDir = makeInstall(t);
  const runtime = ensureWritableRuntime(pkgDir, {}, os.homedir());
  assert.deepEqual(runtime, { dir: pkgDir, staged: false });
});

test("a missing build is not staged", (t) => {
  const pkgDir = makeInstall(t);
  fs.rmSync(path.join(pkgDir, ".next"), { recursive: true });
  const runtime = ensureWritableRuntime(pkgDir, {}, os.homedir());
  assert.deepEqual(runtime, { dir: pkgDir, staged: false });
});

(canSimulateReadOnly ? test : test.skip)("a read-only install stages a usable runtime copy", (t) => {
  const pkgDir = makeInstall(t, { readOnly: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-runtime-base-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const runtime = ensureWritableRuntime(pkgDir, { PI_WEB_RUNTIME_DIR: base }, os.homedir());
  assert.equal(runtime.staged, true);
  assert.equal(runtime.dir, path.join(base, "9.9.9"));

  // The staged tree carries everything Next needs and is writable.
  assert.equal(fs.readFileSync(path.join(runtime.dir, ".next", "BUILD_ID"), "utf8").trim(), BUILD_ID);
  assert.equal(fs.realpathSync(path.join(runtime.dir, "node_modules")), path.join(pkgDir, "node_modules"));
  assert.equal(fs.realpathSync(path.join(runtime.dir, "public")), path.join(pkgDir, "public"));
  assert.ok(fs.existsSync(path.join(runtime.dir, "next.config.ts")));
  assert.ok(fs.existsSync(path.join(runtime.dir, "package.json")));

  // The staged copy starts with the published secrets, and rotation now
  // succeeds there while the read-only install stays untouched.
  assert.deepEqual(preparePreviewSecrets(path.join(runtime.dir, ".next")), true);
  const rotated = JSON.parse(fs.readFileSync(path.join(runtime.dir, ".next", "server", "preview-props.json"), "utf8"));
  assert.notEqual(rotated.previewModeId, PUBLISHED_PREVIEW.previewModeId);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(pkgDir, ".next", "server", "preview-props.json"), "utf8")),
    PUBLISHED_PREVIEW,
  );
});

(canSimulateReadOnly ? test : test.skip)("a staged tree is reused across launches and restaged on a new build", (t) => {
  const pkgDir = makeInstall(t, { readOnly: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-runtime-base-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const env = { PI_WEB_RUNTIME_DIR: base };

  const first = ensureWritableRuntime(pkgDir, env, os.homedir());
  const marker = path.join(first.dir, ".next", "marker");
  fs.writeFileSync(marker, "1");

  // Same build: the existing tree is reused, marker included.
  assert.deepEqual(ensureWritableRuntime(pkgDir, env, os.homedir()), first);
  assert.ok(fs.existsSync(marker));

  // A new build in the same install restages the tree.
  fs.writeFileSync(path.join(pkgDir, ".next", "BUILD_ID"), "new-build-id\n");
  const second = ensureWritableRuntime(pkgDir, env, os.homedir());
  assert.equal(second.dir, first.dir);
  assert.equal(fs.readFileSync(path.join(second.dir, ".next", "BUILD_ID"), "utf8").trim(), "new-build-id");
  assert.ok(!fs.existsSync(marker));
});

(canSimulateReadOnly ? test : test.skip)("a broken staged tree is replaced", (t) => {
  const pkgDir = makeInstall(t, { readOnly: true });
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-runtime-base-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  // A leftover directory that looks like a staged tree but misses the build.
  const broken = path.join(base, "9.9.9");
  fs.mkdirSync(path.join(broken, ".next"), { recursive: true });
  fs.writeFileSync(path.join(broken, ".next", "BUILD_ID"), "stale\n");

  const runtime = ensureWritableRuntime(pkgDir, { PI_WEB_RUNTIME_DIR: base }, os.homedir());
  assert.equal(runtime.staged, true);
  assert.ok(stagedTreeIsUsable(runtime.dir, BUILD_ID));
  assert.equal(fs.readFileSync(path.join(runtime.dir, ".next", "BUILD_ID"), "utf8").trim(), BUILD_ID);
});

test("userRuntimeBase honors the override and the platform default", () => {
  assert.equal(userRuntimeBase({ PI_WEB_RUNTIME_DIR: "/x" }, "/home/u"), "/x");
  if (process.platform === "linux") {
    assert.equal(userRuntimeBase({}, "/home/u"), "/home/u/.local/share/pi-web/runtime");
    assert.equal(userRuntimeBase({ XDG_DATA_HOME: "/data" }, "/home/u"), "/data/pi-web/runtime");
  }
});
