import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ProviderErrorKind } from "../../src/providers/errors.js";
import { GithubCodeHost } from "../../src/providers/github/host.js";
import { DEFAULT_LABELS } from "../../src/providers/github/labels.js";
import { GithubIssueSource } from "../../src/providers/github/source.js";
import type { ExecFn } from "../../src/providers/registry.js";
import type { Marker } from "../../src/providers/types.js";
import type { CodeHostFixture } from "../../test/support/providers/code-host-contract.js";
import {
  fakeLogger,
  makeTempDir,
  removeDir,
  sleep,
} from "../../test/support/providers/file-support.js";
import type { IssueSourceFixture } from "../../test/support/providers/issue-source-contract.js";

export const FAKE_GH_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "fake-gh",
  "fake-gh.mjs",
);

/** The fake's timestamps have millisecond resolution; this is longer than one tick. */
const TICK_MS = 20;

export interface FakeIssue {
  number: number;
  title: string;
  body: string;
  author?: string;
  state: "OPEN" | "CLOSED";
  createdAt: string;
  updatedAt: string;
  labels: string[];
  comments: Array<{ id: number; body: string; createdAt: string; author: string }>;
  timeline: Array<{ type: string; label: string; createdAt: string; actor: string }>;
}

export interface FakeGhState {
  owner: string;
  repo: string;
  defaultBranch: string;
  viewerPermission: string;
  pageSize?: number;
  failureCalls?: Record<string, number>;
  nextNumber: number;
  nextCommentId: number;
  labels: Record<string, { color: string; description: string }>;
  issues: Record<string, FakeIssue>;
  branches: string[];
  prs: Array<{ number: number; url: string; state: string; headRefName: string }>;
}

export function initialState(overrides: Partial<FakeGhState> = {}): FakeGhState {
  return {
    owner: "o",
    repo: "r",
    defaultBranch: "main",
    viewerPermission: "ADMIN",
    nextNumber: 1,
    nextCommentId: 1000,
    labels: {},
    issues: {},
    branches: ["main"],
    prs: [],
    ...overrides,
  };
}

export interface FakeGh {
  /** An `ExecFn` that maps `gh` to the fake script. */
  exec: ExecFn;
  statePath: string;
  readState(): Promise<FakeGhState>;
  writeState(state: FakeGhState): Promise<void>;
  /** Arms `FAKE_GH_FAIL` so the next `count` gh calls fail as `kind`. Synchronous. */
  failNext(kind: ProviderErrorKind, count?: number): void;
  teardown(): Promise<void>;
}

/** Runs `node fake-gh.mjs` for every `gh` call, passing stdin and no shell. */
export async function createFakeGh(overrides: Partial<FakeGhState> = {}): Promise<FakeGh> {
  const root = await makeTempDir("argonyx-fake-gh-");
  const statePath = join(root, "state.json");
  await writeFile(statePath, JSON.stringify(initialState(overrides)));
  let failSpec: string | undefined;
  let armings = 0;

  const exec: ExecFn = (file, args, opts = {}) =>
    new Promise((resolve, reject) => {
      if (file !== "gh") {
        reject(Object.assign(new Error(`unexpected binary ${file}`), { code: "ENOENT" }));
        return;
      }
      const env: Record<string, string | undefined> = {
        ...process.env,
        ...opts.env,
        FAKE_GH_STATE: statePath,
        FAKE_GH_FAIL: failSpec,
      };
      const child = execFile(
        process.execPath,
        [FAKE_GH_PATH, ...args],
        { env, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error && typeof (error as { code?: unknown }).code !== "number") {
            reject(error);
            return;
          }
          resolve({ stdout, stderr, code: error ? ((error as { code?: number }).code ?? 1) : 0 });
        },
      );
      child.stdin?.end(opts.input ?? "");
    });

  const readState = async () => JSON.parse(await readFile(statePath, "utf8")) as FakeGhState;
  const writeState = (state: FakeGhState) => writeFile(statePath, JSON.stringify(state, null, 2));
  return {
    exec,
    statePath,
    readState,
    writeState,
    failNext(kind, count = 1) {
      armings += 1;
      failSpec = `${kind}:${count}:${armings}`;
    },
    teardown: () => removeDir(root),
  };
}

const bot = "alice";

/** What a person does on GitHub, applied to the state file directly. */
function humanActions(fake: FakeGh): IssueSourceFixture["human"] {
  async function addLabel(key: string, label: string): Promise<void> {
    const state = await fake.readState();
    const issue = state.issues[key];
    if (!issue) throw new Error(`no issue ${key}`);
    const at = new Date().toISOString();
    state.labels[label] ??= { color: "ededed", description: "" };
    if (!issue.labels.includes(label)) {
      issue.labels.push(label);
      issue.timeline.push({ type: "LabeledEvent", label, createdAt: at, actor: bot });
      issue.updatedAt = at;
    }
    await fake.writeState(state);
  }
  return {
    async createIssue(i) {
      const state = await fake.readState();
      const number = state.nextNumber++;
      const at = new Date().toISOString();
      state.issues[String(number)] = {
        number,
        title: i.title,
        body: i.body,
        ...(i.author === undefined ? {} : { author: i.author }),
        state: "OPEN",
        createdAt: at,
        updatedAt: at,
        labels: [],
        comments: [],
        timeline: [],
      };
      await fake.writeState(state);
      for (const label of i.labels ?? []) await addLabel(String(number), label);
      for (const marker of i.markers ?? []) await addLabel(String(number), DEFAULT_LABELS[marker]);
      return String(number);
    },
    addMarker: (key, marker: Marker) => addLabel(key, DEFAULT_LABELS[marker]),
    async removeMarker(key, marker) {
      const state = await fake.readState();
      const issue = state.issues[key];
      if (!issue) throw new Error(`no issue ${key}`);
      const at = new Date().toISOString();
      issue.labels = issue.labels.filter((l) => l !== DEFAULT_LABELS[marker]);
      issue.timeline.push({
        type: "UnlabeledEvent",
        label: DEFAULT_LABELS[marker],
        createdAt: at,
        actor: bot,
      });
      issue.updatedAt = at;
      await fake.writeState(state);
    },
    async close(key) {
      const state = await fake.readState();
      const issue = state.issues[key];
      if (!issue) throw new Error(`no issue ${key}`);
      issue.state = "CLOSED";
      issue.updatedAt = new Date().toISOString();
      await fake.writeState(state);
    },
    async comment(key, body) {
      const state = await fake.readState();
      const issue = state.issues[key];
      if (!issue) throw new Error(`no issue ${key}`);
      const at = new Date().toISOString();
      issue.comments.push({ id: state.nextCommentId++, body, createdAt: at, author: bot });
      issue.updatedAt = at;
      await fake.writeState(state);
    },
  };
}

export async function createGithubIssueSourceFixture(
  overrides: Partial<FakeGhState> = {},
): Promise<IssueSourceFixture> {
  const fake = await createFakeGh(overrides);
  const source = new GithubIssueSource({
    exec: fake.exec,
    logger: fakeLogger().logger,
    owner: "o",
    repo: "r",
  });
  return {
    source,
    human: humanActions(fake),
    failNext: (kind) => fake.failNext(kind),
    advanceTime: () => sleep(TICK_MS),
    teardown: () => fake.teardown(),
  };
}

export async function createGithubCodeHostFixture(): Promise<CodeHostFixture> {
  const fake = await createFakeGh();
  const host = new GithubCodeHost({
    exec: fake.exec,
    logger: fakeLogger().logger,
    owner: "o",
    repo: "r",
  });
  return {
    host,
    human: {
      async makeBranchWithCommit(name) {
        const state = await fake.readState();
        if (!state.branches.includes(name)) state.branches.push(name);
        await fake.writeState(state);
      },
    },
    failNext: (kind) => fake.failNext(kind),
    teardown: () => fake.teardown(),
  };
}
