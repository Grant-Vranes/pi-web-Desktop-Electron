"use strict";

// Packaged installs are frequently read-only for the running user: a deb
// under /opt is root-owned, an AppImage mounts a read-only squashfs, and a
// macOS drag-install lands in the root-owned /Applications. The startup
// preview-secret rotation (rotate-preview-secrets.js) must rewrite two files
// inside .next on every launch, so against such an install the launcher
// previously failed closed and the app could not start at all.
//
// Fix: when .next is not writable, stage a writable runtime tree in the
// user's data directory and run Next from there. The staged tree real-copies
// .next (small; holds the rotated secrets and Next's runtime cache) and links
// the heavy sibling trees (node_modules, public, lib) back to the install.
// The staged copy is keyed by package version and validated by BUILD_ID, so a
// newer install restages automatically and each launch still rotates fresh
// secrets.

// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const os = require("os");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");

// Heavy trees are shared with the install through links; package.json and the
// Next config are tiny, so they are real copies (Windows cannot symlink plain
// files without privileges, and junctions only cover directories).
const LINKED_DIRS = ["node_modules", "public", "lib"];
const CONFIG_FILES = ["next.config.ts", "next.config.mjs", "next.config.js", "next.config.cjs"];

function userRuntimeBase(env = process.env, home = os.homedir()) {
  if (env.PI_WEB_RUNTIME_DIR) return env.PI_WEB_RUNTIME_DIR;
  if (process.platform === "win32") {
    return path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "pi-web", "runtime");
  }
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "pi-web", "runtime");
  }
  return path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), "pi-web", "runtime");
}

function isWritableDir(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function readBuildId(nextDir) {
  try {
    return fs.readFileSync(path.join(nextDir, "BUILD_ID"), "utf8").trim();
  } catch {
    return null;
  }
}

function readPackageVersion(pkgDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")).version || "unknown";
  } catch {
    return "unknown";
  }
}

function linkTargetWorks(linkPath) {
  try {
    fs.realpathSync(linkPath);
    return true;
  } catch {
    return false;
  }
}

// A staged tree is reusable when it was copied from this exact build (BUILD_ID
// matches) and everything Next needs at startup is present and resolvable.
function stagedTreeIsUsable(target, sourceBuildId) {
  if (!sourceBuildId || readBuildId(path.join(target, ".next")) !== sourceBuildId) return false;
  if (!fs.existsSync(path.join(target, ".next", "server", "preview-props.json"))) return false;
  if (!fs.existsSync(path.join(target, "package.json"))) return false;
  if (!linkTargetWorks(path.join(target, "node_modules"))) return false;
  return CONFIG_FILES.some((name) => fs.existsSync(path.join(target, name)));
}

function makeTreeWritable(root) {
  // The source tree may be read-only (that is why we stage); the copy must
  // be writable regardless of how restrictive the install was.
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    const stats = fs.lstatSync(current);
    if (stats.isDirectory()) {
      fs.chmodSync(current, 0o755);
      for (const entry of fs.readdirSync(current)) stack.push(path.join(current, entry));
    } else if (stats.isFile() && !(stats.mode & 0o200)) {
      fs.chmodSync(current, stats.mode | 0o200);
    }
  }
}

function copyBuild(nextSource, nextTarget) {
  fs.cpSync(nextSource, nextTarget, { recursive: true });
  makeTreeWritable(nextTarget);
}

function stageTree(pkgDir, staging, configSource) {
  copyBuild(path.join(pkgDir, ".next"), path.join(staging, ".next"));
  const type = process.platform === "win32" ? "junction" : "dir";
  for (const name of LINKED_DIRS) {
    const source = path.join(pkgDir, name);
    if (fs.existsSync(source)) fs.symlinkSync(source, path.join(staging, name), type);
  }
  for (const name of ["package.json", ...CONFIG_FILES]) {
    const source = path.join(configSource, name);
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(staging, name));
  }
}

function promoteStaging(base, version, staging) {
  const target = path.join(base, version);
  if (!fs.existsSync(target)) {
    fs.renameSync(staging, target);
    return target;
  }
  // Another launch promoted a tree first (or an old copy awaits replacement).
  // Swap atomically and discard whichever tree lost.
  const retired = path.join(base, `.${version}.${process.pid}.old`);
  fs.rmSync(retired, { recursive: true, force: true });
  fs.renameSync(target, retired);
  try {
    fs.renameSync(staging, target);
  } finally {
    fs.rmSync(retired, { recursive: true, force: true });
  }
  return target;
}

// Returns the directory Next must run from. `staged: false` covers both
// "writable in place" and "staging failed", the latter falling back so the
// caller surfaces the rotation's own precise error instead of a staging crash.
function ensureWritableRuntime(pkgDir, env = process.env, home = os.homedir()) {
  const nextDir = path.join(pkgDir, ".next");
  const sourceBuildId = readBuildId(nextDir);
  if (isWritableDir(nextDir) && isWritableDir(path.join(nextDir, "server"))) {
    return { dir: pkgDir, staged: false };
  }
  if (!sourceBuildId) return { dir: pkgDir, staged: false };

  const base = userRuntimeBase(env, home);
  const version = readPackageVersion(pkgDir);
  const target = path.join(base, version);
  if (stagedTreeIsUsable(target, sourceBuildId)) return { dir: target, staged: true };

  const staging = path.join(base, `.${version}.${process.pid}.tmp`);
  try {
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(base, { recursive: true });
    stageTree(pkgDir, staging, pkgDir);
    return { dir: promoteStaging(base, version, staging), staged: true };
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    console.warn(
      `Warning: could not stage a writable runtime copy in ${base}: ` +
      `${error instanceof Error ? error.message : String(error)}.`,
    );
    return { dir: pkgDir, staged: false };
  }
}

module.exports = {
  CONFIG_FILES,
  LINKED_DIRS,
  ensureWritableRuntime,
  stagedTreeIsUsable,
  userRuntimeBase,
};
