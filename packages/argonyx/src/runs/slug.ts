const MAX_LENGTH = 40;

/** Lowercase ASCII kebab-case of an issue title: at most 40 characters, never empty. */
export function slugify(title: string): string {
  const kebab = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_LENGTH)
    .replace(/-+$/g, "");
  return kebab === "" ? "issue" : kebab;
}
