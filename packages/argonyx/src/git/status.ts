/** Paths from `git status --porcelain=v1 -z`: `XY path\0`; a rename or copy adds `origPath\0`. */
export function parseStatusPaths(out: string): string[] {
  const parts = out.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i] ?? "";
    if (entry.length < 4) continue;
    paths.push(entry.slice(3));
    if (entry[0] === "R" || entry[0] === "C") {
      const orig = parts[++i];
      if (orig) paths.push(orig);
    }
  }
  return paths;
}

/** The non-empty entries of NUL-separated output. */
export function splitNul(out: string): string[] {
  return out.split("\0").filter((p) => p !== "");
}
