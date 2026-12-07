import { chmodSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { COMMIT_ARGS, commitAccepted } from "../../src/gates/commit.js";
import { validateCommitMessage } from "../../src/gates/commit-message.js";
import { git, tempRepo, write } from "./git-fixture.js";

const accepts = (m: string) => expect(validateCommitMessage(m)).toEqual({ ok: true, findings: [] });
const rejects = (m: string, part: string) => {
  const r = validateCommitMessage(m);
  expect(r.ok).toBe(false);
  expect(r.findings.join(" ")).toContain(part);
};

test("[commit-helper] validateCommitMessage accepts valid messages with scopes, breaking marks, and bodies", () => {
  accepts("feat: add export");
  accepts("fix(engine): handle empty plans");
  accepts("refactor(db)!: drop the legacy table");
  accepts("docs: explain gates\n\nA body line.\nAnother body line.");
  accepts("fix: SQL injection in the exporter");
});

test("[commit-helper] validateCommitMessage rejects an unknown type, a missing colon, an uppercase subject, a trailing period, and long lines", () => {
  rejects("feature: add export", "header");
  rejects("feat add export", "header");
  rejects("feat: Add export", "uppercase");
  rejects("feat: add export.", "period");
  rejects(`feat: ${"x".repeat(100)}`, "over 100");
  rejects(`feat: add export\n\n${"y".repeat(101)}`, "over 100");
  rejects("feat: add export\nno blank line", "blank line");
});

test("[commit-helper] a clean tree returns skipped and makes no commit", async () => {
  const { dir, base } = tempRepo();
  expect(await commitAccepted(dir, "feat: nothing")).toEqual({ ok: true, skipped: true });
  expect(git(dir, "rev-parse", "HEAD").trim()).toBe(base);
});

test("[commit-helper] a missing or invalid message fails without running git commit", async () => {
  const { dir, base } = tempRepo();
  write(dir, "n.txt", "n\n");
  expect(await commitAccepted(dir, undefined)).toMatchObject({ ok: false, reason: "no_message" });
  expect(await commitAccepted(dir, "  ")).toMatchObject({ ok: false, reason: "no_message" });
  expect(await commitAccepted(dir, "Added stuff")).toMatchObject({
    ok: false,
    reason: "invalid_message",
  });
  expect(git(dir, "rev-parse", "HEAD").trim()).toBe(base);
  expect(git(dir, "status", "--porcelain")).toContain("?? n.txt");
});

test("[commit-helper] with passing hooks it commits and returns the SHA under the Argonyx identity", async () => {
  const { dir } = tempRepo();
  write(dir, "n.txt", "n\n");
  const r = await commitAccepted(dir, "feat: add n\n\nbody");
  expect(r).toMatchObject({ ok: true });
  const sha = git(dir, "rev-parse", "HEAD").trim();
  expect(r).toEqual({ ok: true, sha });
  expect(git(dir, "log", "-1", "--format=%an <%ae>%n%B", "HEAD")).toContain(
    "Argonyx <argonyx@users.noreply.local>",
  );
  expect(git(dir, "log", "-1", "--format=%B").trim()).toBe("feat: add n\n\nbody");
  expect(git(dir, "status", "--porcelain")).toBe("");
});

test("[commit-helper] a failing pre-commit hook fails commit_failed with the hook output and leaves the changes staged", async () => {
  const { dir, base } = tempRepo();
  // The hook is a node script so it runs the same on every platform git runs hooks on.
  const hook = join(dir, ".git", "hooks", "pre-commit");
  write(
    dir,
    ".git/hooks/pre-commit",
    '#!/usr/bin/env node\nconsole.log("lint: bad style");\nprocess.exit(1);\n',
  );
  chmodSync(hook, 0o755);
  write(dir, "n.txt", "n\n");
  const r = await commitAccepted(dir, "feat: add n");
  expect(r).toMatchObject({ ok: false, reason: "commit_failed" });
  if (!r.ok) expect(r.feedback).toContain("lint: bad style");
  expect(git(dir, "rev-parse", "HEAD").trim()).toBe(base);
  expect(git(dir, "status", "--porcelain")).toContain("A  n.txt");
});

test("[commit-helper] the command never includes --no-verify and sets the identity and commit.gpgsign=false", () => {
  expect(COMMIT_ARGS).not.toContain("--no-verify");
  expect(COMMIT_ARGS).not.toContain("-n");
  expect(COMMIT_ARGS).toContain("user.name=Argonyx");
  expect(COMMIT_ARGS).toContain("user.email=argonyx@users.noreply.local");
  expect(COMMIT_ARGS).toContain("commit.gpgsign=false");
});
