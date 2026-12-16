import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AI_PREFIX, withAiPrefix } from "../../src/providers/comment-prefix.js";
import { FileIssueSource } from "../../src/providers/file/source.js";
import { GithubIssueSource } from "../../src/providers/github/source.js";
import type { ExecFn } from "../../src/providers/registry.js";
import type { IssueSource } from "../../src/providers/types.js";
import { fakeLogger, makeTempDir, removeDir } from "../support/providers/file-support.js";

/** A comment as Argonyx writes it: the kind header, the next step, then the run trailer. */
const BODY = [
  "Argonyx run failed.",
  "",
  "A step in the workflow failed while it was running an action.",
  "",
  "Details",
  "Reason: action_failed",
  "",
  "argonyx-run: run-1/comment:failure",
].join("\n");

const PREFIXED = `${AI_PREFIX}${BODY}`;

describe("withAiPrefix", () => {
  test("[AC1] the prefix is exactly '[AI] ' with one trailing space", () => {
    expect(AI_PREFIX).toBe("[AI] ");
  });

  test("[AC1] prepends the prefix to a body that has none, leaving every other line unchanged", () => {
    expect(withAiPrefix(BODY)).toBe(PREFIXED);
  });

  test("[AC4] a body that already starts with the prefix is returned unchanged", () => {
    expect(withAiPrefix(PREFIXED)).toBe(PREFIXED);
    expect(withAiPrefix(withAiPrefix(BODY))).toBe(PREFIXED);
  });

  test("[AC4] only the first line is checked: a prefix-like text later in the body is not a prefix", () => {
    const body = "Argonyx run failed.\n[AI] quoted later";
    expect(withAiPrefix(body)).toBe(`${AI_PREFIX}${body}`);
  });
});

interface Poster {
  readonly name: string;
  /** Posts `body` through the provider and returns the body as the provider stores it. */
  post(body: string): Promise<string>;
  cleanup(): Promise<void>;
}

/** The `gh` provider over a fake `gh` that echoes the body it was given on stdin. */
async function ghPoster(): Promise<Poster> {
  const exec: ExecFn = async (_file, _args, opts) => {
    const body = opts?.input ?? "";
    return {
      stdout: JSON.stringify({
        id: 9,
        body,
        created_at: "2026-01-01T00:00:00Z",
        user: { login: "someone" },
      }),
      stderr: "",
      code: 0,
    };
  };
  const source: IssueSource = new GithubIssueSource({
    exec,
    logger: fakeLogger().logger,
    owner: "o",
    repo: "r",
  });
  return {
    name: "gh",
    async post(body) {
      return (await source.postComment("5", body)).body;
    },
    async cleanup() {},
  };
}

/** The file provider over a temporary directory. */
async function filePoster(): Promise<Poster> {
  const root = await makeTempDir();
  const dir = join(root, "issues");
  const source = new FileIssueSource({ dir, logger: fakeLogger().logger });
  const { key } = await source.createIssue({ title: "Comment prefix", body: "b" });
  return {
    name: "file",
    async post(body) {
      await source.postComment(key, body);
      const comments = (await source.getIssue(key))?.comments ?? [];
      return comments.at(-1)?.body ?? "";
    },
    cleanup: () => removeDir(root),
  };
}

describe.each([
  ["gh", ghPoster],
  ["file", filePoster],
] as const)("%s provider postComment", (_label, make) => {
  let poster: Poster;

  beforeEach(async () => {
    poster = await make();
  });
  afterEach(() => poster.cleanup());

  test("[AC5] stores the first line with the [AI] prefix and leaves the rest and the trailer unchanged", async () => {
    expect(await poster.post(BODY)).toBe(PREFIXED);
  });

  test("[AC4] a body that already starts with [AI] is posted unchanged, with no second prefix", async () => {
    expect(await poster.post(PREFIXED)).toBe(PREFIXED);
  });

  test("[AC3] the argonyx-run trailer is still the last line, so recovery finds the comment", async () => {
    const stored = await poster.post(BODY);
    expect(stored.trimEnd().split("\n").at(-1)).toBe("argonyx-run: run-1/comment:failure");
  });
});
