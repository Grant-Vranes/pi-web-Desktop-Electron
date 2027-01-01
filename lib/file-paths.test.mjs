import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  const { createJiti } = await import("jiti");
  return createJiti(import.meta.url).import("./file-paths.ts");
}

test("Windows file paths compare without separator, case, or trailing slash differences", async () => {
  const { sameFilePath } = await loadSubject();
  assert.equal(sameFilePath("C:\\Repo\\src\\File.ts\\", "c:/repo/SRC/file.ts"), true);
});

test("POSIX file path comparison remains case-sensitive", async () => {
  const { sameFilePath } = await loadSubject();
  assert.equal(sameFilePath("/repo/src/File.ts", "/repo/src/file.ts"), false);
});

test("a path under a directory yields the relative path, outside or equal yields null", async () => {
  const { relativePathWithinDir } = await loadSubject();
  assert.equal(relativePathWithinDir("/repo/src/File.ts", "/repo/"), "src/File.ts");
  assert.equal(relativePathWithinDir("/repo/src/File.ts", "/repo"), "src/File.ts");
  assert.equal(relativePathWithinDir("/repo/src/File.ts", "/repo/src"), "File.ts");
  assert.equal(relativePathWithinDir("/repo/file.ts", "/repo2"), null);
  assert.equal(relativePathWithinDir("/repo", "/repo"), null);
  assert.equal(relativePathWithinDir("C:\\Repo\\Src\\File.ts", "c:/repo"), "Src/File.ts");
  assert.equal(relativePathWithinDir("C:\\Repo2\\File.ts", "c:/repo"), null);
});
