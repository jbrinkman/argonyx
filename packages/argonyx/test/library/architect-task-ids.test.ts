import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LIBRARY_DIR } from "./support.js";

const TASK_ID_PATTERN = "^[a-z][a-z0-9]*(-[a-z0-9]+)*$";
const TASK_ID = new RegExp(TASK_ID_PATTERN);

describe("architect instructions state the task id format (spec architect-id-format, AC1)", () => {
  const instructions = readFileSync(join(LIBRARY_DIR, "agents", "architect", "agent.md"), "utf8");

  it("[AC1] the architect's instructions state the task id pattern and give an example id that matches it", () => {
    expect(instructions).toContain(TASK_ID_PATTERN);
    const backticked = [...instructions.matchAll(/`([^`\s]+)`/g)].map((m) => m[1] ?? "");
    const examples = backticked.filter((token) => TASK_ID.test(token) && token.includes("-"));
    expect(examples.length).toBeGreaterThan(0);
  });
});
