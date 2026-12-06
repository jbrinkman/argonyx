import picomatch from "picomatch";

/** True when `path` matches any glob. Windows separators are normalized first. */
export function matchesAny(path: string, globs: readonly string[]): boolean {
  if (globs.length === 0) return false;
  const normalized = path.replaceAll("\\", "/");
  return picomatch.isMatch(normalized, [...globs], { dot: true });
}
