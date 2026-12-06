import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach } from "vitest";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
});

export function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
  );
}

export function write(repo: string, rel: string, content: string | Buffer): void {
  const full = join(repo, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

/** A temporary git repository with one commit holding `files`, and a `.gitignore` for `ignored/`. */
export function tempRepo(files: Record<string, string> = { "a.txt": "a\n" }): {
  dir: string;
  base: string;
} {
  const dir = mkdtempSync(join(tmpdir(), "argonyx-gates-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "-q", "-b", "main");
  write(dir, ".gitignore", "ignored/\n");
  for (const [rel, content] of Object.entries(files)) write(dir, rel, content);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "chore: init");
  return { dir, base: git(dir, "rev-parse", "HEAD").trim() };
}
