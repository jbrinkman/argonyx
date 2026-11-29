import { expect, test } from "vitest";
import { runAgent } from "../src/index.js";
import { tempDir } from "./helpers.js";

// Spike 3: a real provider extension (for example claude-cli) loaded through `extensions`.
// Gated: `pnpm test` never starts it. A failure only affects the non-certifying CLI path.
const enabled = process.env.ARGONYX_TEST_PI_PROVIDER === "1";
const extensionPath = process.env.ARGONYX_TEST_PI_EXTENSION;
const model = process.env.ARGONYX_TEST_PI_MODEL;

test.skipIf(!enabled || !extensionPath || !model)(
  "[spikes] a real provider extension runs one trivial prompt (skipped unless ARGONYX_TEST_PI_PROVIDER=1, ARGONYX_TEST_PI_EXTENSION=<path>, ARGONYX_TEST_PI_MODEL=<provider/id>)",
  async () => {
    const result = await runAgent(
      {
        name: "real-provider",
        cwd: tempDir(),
        model: model as string,
        promptAppend: "Answer briefly.",
        tools: [],
        extensions: [{ path: extensionPath as string }],
        contextFiles: "none",
        task: "Reply with verdict 'ok' by calling submit_result.",
        resultSchema: {
          type: "object",
          properties: { verdict: { type: "string" } },
          required: ["verdict"],
        },
        limits: { stepTimeoutMs: 120_000 },
      },
      {},
      new AbortController().signal,
    );
    expect(result.status).toBe("completed");
  },
  180_000,
);
