export function normalizeFilePathSlashes(filePath: string): string {
  if (/^[a-zA-Z]:[\\/]/.test(filePath) || filePath.startsWith("\\\\")) {
    return filePath.replace(/\\/g, "/");
  }
  return filePath;
}

function isWindowsFilePath(filePath: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(filePath) || /^[/\\]{2}[^/\\]/.test(filePath);
}

/** Compare browser-visible paths using the host path conventions encoded in the paths. */
export function sameFilePath(left: string, right: string): boolean {
  const useWindowsRules = isWindowsFilePath(left) || isWindowsFilePath(right);
  const normalize = (filePath: string) => {
    let normalized = useWindowsRules ? filePath.replace(/\\/g, "/") : filePath;
    if (normalized !== "/" && !/^[a-zA-Z]:\/$/.test(normalized)) {
      normalized = normalized.replace(/\/+$/, "");
    }
    return useWindowsRules ? normalized.toLowerCase() : normalized;
  };

  return normalize(left) === normalize(right);
}

export function encodeFilePathForApi(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath);
  const segments = normalized.split("/").filter(Boolean);
  // A literal "//" prefix is normalized away by URL routing before it reaches
  // the catch-all handler, so a UNC root must live inside the first segment:
  // "//host" encodes as "%2F%2Fhost" and decodes back as a single segment.
  if (normalized.startsWith("//") && segments.length > 0) {
    segments[0] = `//${segments[0]}`;
  }
  return segments.map(encodeURIComponent).join("/");
}

export function getFileName(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath).replace(/\/+$/, "");
  return normalized.split("/").pop() ?? normalized;
}

export function getFileDirectory(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath).replace(/\/+$/, "");
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash < 0) return "";
  if (lastSlash === 0) return "/";
  if (lastSlash === 2 && /^[a-zA-Z]:\//.test(normalized)) return normalized.slice(0, 3);
  return normalized.slice(0, lastSlash);
}

export function getRelativeFilePath(filePath: string, cwd?: string): string {
  if (!cwd) return filePath;

  const normalizedFile = normalizeFilePathSlashes(filePath);
  const normalizedCwd = normalizeFilePathSlashes(cwd).replace(/\/$/, "");
  if (normalizedFile.startsWith(normalizedCwd + "/")) {
    return normalizedFile.slice(normalizedCwd.length + 1);
  }
  return filePath;
}

/** The path `filePath` has inside `dir`, with `/` separators, or null when it is not under `dir`.
 *  Desktop drops carry native absolute paths, so a file dragged out of the project can be mentioned
 *  in place instead of uploaded to the root under its bare name. */
export function relativePathWithinDir(filePath: string, dir: string): string | null {
  if (!filePath || !dir) return null;
  const useWindowsRules = isWindowsFilePath(filePath) || isWindowsFilePath(dir);
  const normalize = (value: string) => {
    let normalized = useWindowsRules ? normalizeFilePathSlashes(value) : value;
    if (normalized.length > 1 && normalized !== "/" && !/^[a-zA-Z]:\/$/.test(normalized)) {
      normalized = normalized.replace(/\/+$/, "");
    }
    return normalized;
  };
  const target = normalize(filePath);
  const base = normalize(dir);
  const targetKey = useWindowsRules ? target.toLowerCase() : target;
  const baseKey = useWindowsRules ? base.toLowerCase() : base;
  const prefix = baseKey.endsWith("/") ? baseKey : `${baseKey}/`;
  if (!targetKey.startsWith(prefix)) return null;
  return target.slice(prefix.length) || null;
}

export function joinFilePath(parent: string, child: string): string {
  return `${normalizeFilePathSlashes(parent).replace(/\/$/, "")}/${child}`;
}
