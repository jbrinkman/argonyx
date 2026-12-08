import { expect, test } from "vitest";
import { commitAccepted } from "../../src/gates/commit.js";
import { validateCommitMessage } from "../../src/gates/commit-message.js";
import { tempRepo, write } from "../support/fake-repo-fixture.js";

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
  const { dir, base, git } = tempRepo();
  expect(await commitAccepted(git, dir, "feat: nothing")).toEqual({ ok: true, skipped: true });
  expect(await git.resolveCommit(dir, "HEAD")).toBe(base);
  expect(git.callsTo("commit")).toEqual([]);
});

test("[commit-helper] a missing or invalid message fails without running git commit", async () => {
  const { dir, base, git } = tempRepo();
  write(dir, "n.txt", "n\n");
  expect(await commitAccepted(git, dir, undefined)).toMatchObject({
    ok: false,
    reason: "no_message",
  });
  expect(await commitAccepted(git, dir, "  ")).toMatchObject({ ok: false, reason: "no_message" });
  expect(await commitAccepted(git, dir, "Added stuff")).toMatchObject({
    ok: false,
    reason: "invalid_message",
  });
  expect(await git.resolveCommit(dir, "HEAD")).toBe(base);
  expect(await git.statusPaths(dir)).toEqual(["n.txt"]);
  expect(git.callsTo("commit")).toEqual([]);
});

test("[commit-helper] with passing hooks it commits and returns the SHA of the new HEAD", async () => {
  const { dir, base, git } = tempRepo();
  write(dir, "n.txt", "n\n");
  const r = await commitAccepted(git, dir, "feat: add n\n\nbody");
  const sha = await git.resolveCommit(dir, "HEAD");
  expect(sha).not.toBe(base);
  expect(r).toEqual({ ok: true, sha });
  expect(git.callsTo("commit")[0]?.args[1]).toMatchObject({ message: "feat: add n\n\nbody" });
  expect(await git.statusPaths(dir)).toEqual([]);
});

test("[commit-helper] a rejecting pre-commit hook fails commit_failed with the hook output and leaves the changes staged", async () => {
  const { dir, base, git } = tempRepo();
  git.setCommitHook(() => ({ ok: false, output: "lint: bad style" }));
  write(dir, "n.txt", "n\n");
  const r = await commitAccepted(git, dir, "feat: add n");
  expect(r).toMatchObject({ ok: false, reason: "commit_failed" });
  if (!r.ok) expect(r.feedback).toContain("lint: bad style");
  expect(await git.resolveCommit(dir, "HEAD")).toBe(base);
  expect(git.callsTo("addAll")).toHaveLength(1);
  expect(await git.statusPaths(dir)).toEqual(["n.txt"]);
});

test("[commit-helper] a commit that times out fails commit_failed and says so", async () => {
  const { dir, git } = tempRepo();
  git.setCommitHook(() => ({ ok: false, output: "", timedOut: true }));
  write(dir, "n.txt", "n\n");
  const r = await commitAccepted(git, dir, "feat: add n", { timeoutSeconds: 7 });
  expect(r).toMatchObject({ ok: false, reason: "commit_failed" });
  if (!r.ok) expect(r.feedback).toContain("timed out after 7 seconds");
});

test("[commit-helper] a git that cannot read the worktree fails commit_failed", async () => {
  const { dir, git } = tempRepo();
  git.failOn("statusPaths", "not a repository");
  expect(await commitAccepted(git, dir, "feat: x")).toMatchObject({
    ok: false,
    reason: "commit_failed",
  });
});

test("[commit-helper] the commit asks git for a hooked commit and never passes a bypass option", async () => {
  const { dir, git } = tempRepo();
  write(dir, "n.txt", "n\n");
  await commitAccepted(git, dir, "feat: add n");
  const [call] = git.callsTo("commit");
  expect(Object.keys(call?.args[1] as object).sort()).toEqual(["message", "timeoutMs"]);
  expect(JSON.stringify(call?.args)).not.toMatch(/no-verify|noVerify/);
});
