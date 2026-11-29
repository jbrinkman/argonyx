import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentRunSpec, RunHooks } from "../src/index.js";
import { createFakeRun, type FakeRun, type FakeTurn } from "../src/testing/index.js";

export const SCHEMA = {
  type: "object",
  properties: { verdict: { type: "string" }, score: { type: "number" } },
  required: ["verdict"],
  additionalProperties: false,
};

export function tempDir(prefix = "argonyx-test-"): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export function writeTree(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}

export function submit(args: Record<string, unknown>): FakeTurn {
  return { toolCalls: [{ name: "submit_result", arguments: args }] };
}

export async function fakeRun(script: FakeTurn[]): Promise<FakeRun> {
  return createFakeRun(script);
}

export function baseSpec(fake: FakeRun, overrides: Partial<AgentRunSpec> = {}): AgentRunSpec {
  return {
    name: "test-agent",
    cwd: tempDir(),
    model: fake.model,
    promptAppend: "You are a test agent.",
    tools: [],
    extensions: [{ factory: fake.extension }],
    contextFiles: "none",
    task: "do the thing",
    resultSchema: SCHEMA,
    limits: { stepTimeoutMs: 10_000 },
    ...overrides,
  };
}

export const noHooks: RunHooks = {};
