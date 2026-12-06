import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileIssueSource } from "../../../src/providers/file/source.js";
import { fakeLogger, makeTempDir, removeDir } from "../../support/providers/file-support.js";

const reads = vi.hoisted(() => ({ dirs: [] as string[] }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: ((path: string, ...rest: unknown[]) => {
      reads.dirs.push(String(path));
      return (actual.readdir as (...args: unknown[]) => unknown)(path, ...rest);
    }) as typeof actual.readdir,
  };
});

let root: string;
let dir: string;
let source: FileIssueSource;

const issueFile = (state: string) => `---\ntitle: Hello\nstate: ${state}\n---\nBody\n`;

beforeEach(async () => {
  root = await makeTempDir();
  dir = join(root, "issues");
  await mkdir(dir, { recursive: true });
  source = new FileIssueSource({ dir, logger: fakeLogger().logger });
});
afterEach(() => removeDir(root));

describe("FileIssueSource: getIssueStates scanning (review comment)", () => {
  it("reads the directory once however many keys are asked for, and still reports each state", async () => {
    await writeFile(join(dir, "1-a.md"), issueFile("open"));
    await writeFile(join(dir, "2-b.md"), issueFile("closed"));
    await writeFile(join(dir, "3-c.md"), issueFile("open"));
    reads.dirs.length = 0;

    const states = await source.getIssueStates(["1", "2", "3", "4", "5"]);

    expect(reads.dirs.filter((p) => p === dir)).toHaveLength(1);
    expect([...states.entries()]).toEqual([
      ["1", "open"],
      ["2", "closed"],
      ["3", "open"],
      ["4", "missing"],
      ["5", "missing"],
    ]);
  });
});
