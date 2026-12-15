import { redact } from "../db/redact.js";
import type { CheckFn } from "../engine/registries.js";
import { escapeDelimiters } from "../engine/task-prompt.js";
import { type Git, GitError } from "../git/types.js";

export function deliveryEvidence(git: Git): CheckFn {
  return async ({ worktreePath, baseSha, input }) => {
    try {
      const history = await git.commitsSince(worktreePath, baseSha);
      const commits = [];
      for (const commit of history) {
        const paths = await git.commitPaths(worktreePath, commit.sha);
        commits.push({ message: redact(commit.message), paths: paths.map((path) => redact(path)) });
      }
      const evidence = {
        title: redact(input.title),
        issue: redact(input.original ?? input.body),
        labels: (input.labels ?? []).map((label) => redact(label)),
        commits,
      };
      return {
        status: "ok",
        findings: [
          `<<<RUN_INPUT\n${escapeDelimiters(JSON.stringify(evidence, null, 2))}\nRUN_INPUT>>>`,
        ],
      };
    } catch (error) {
      if (!(error instanceof GitError)) throw error;
      return { status: "unavailable", findings: ["Commit evidence is unavailable. Do not guess."] };
    }
  };
}
