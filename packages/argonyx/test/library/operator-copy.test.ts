import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type DefinitionFile,
  type DefinitionKind,
  type DefinitionSource,
  EXPECTED_LIBRARY_SCHEMA_VERSION,
  FsSource,
  loadDefinitions,
} from "../../src/definitions/index.js";
import { LIBRARY_DIR, validateWithRealNames } from "./support.js";

const WORKFLOW_FILE = "workflow.yaml";
const WORKFLOW_DIR = "issue-to-pr";

/** The built-in workflow as an operator copy would hold it, from the shipped file. */
const BUILT_IN_WORKFLOW = new FsSource(LIBRARY_DIR);

async function builtInWorkflowText(): Promise<string> {
  const files = await BUILT_IN_WORKFLOW.readDir("workflow", WORKFLOW_DIR);
  const file = files.find((f) => f.path === WORKFLOW_FILE);
  if (!file) throw new Error("no built-in issue-to-pr workflow");
  return new TextDecoder().decode(file.bytes);
}

/** Wraps the built-in source and replaces one workflow file's bytes, as a copy in the config folder. */
function copySource(workflowText: string): DefinitionSource {
  const base = BUILT_IN_WORKFLOW;
  return {
    list: (kind: DefinitionKind) => base.list(kind),
    async readDir(kind, name) {
      const files = await base.readDir(kind, name);
      if (kind !== "workflow" || name !== WORKFLOW_DIR) return files;
      return files.map(
        (f): DefinitionFile =>
          f.path === WORKFLOW_FILE
            ? { path: f.path, bytes: new TextEncoder().encode(workflowText) }
            : f,
      );
    },
    readRootFile: (path) => base.readRootFile(path),
    allFiles: () => base.allFiles(),
    locator: (path) => join("copy", path),
  };
}

/**
 * An operator copy that still steps at plan-approval. The step is added before `execute`, and the
 * punch-out is declared at the end of the file, where `punch_outs` sits.
 */
function copyWithPlanApproval(declared: boolean): Promise<string> {
  return builtInWorkflowText().then((text) => {
    const step = [
      "  - id: approve-plan",
      // A "$" + "{{" join keeps the expression text out of a template-looking string.
      `    if: ${"$"}{{ steps.plan.result.risk == 'high' }}`,
      "    punch_out: plan-approval",
      "  - id: execute",
    ].join("\n");
    const withStep = text.replace("  - id: execute\n", `${step}\n`);
    if (withStep === text) throw new Error("fixture anchor not found");
    const declaration = [
      "  plan-approval:",
      "    message: High-risk plan. Remove the needs-human label to approve building.",
      "",
    ].join("\n");
    return declared ? `${withStep.trimEnd()}\n${declaration}` : withStep;
  });
}

describe("an operator copy of issue-to-pr that still names plan-approval (CN3)", () => {
  it("[CN3] a copy that still declares plan-approval in its own punch_outs loads and validates", async () => {
    const text = await copyWithPlanApproval(true);
    const loaded = await loadDefinitions({
      builtIn: BUILT_IN_WORKFLOW,
      user: copySource(text),
      expectedLibrarySchemaVersion: EXPECTED_LIBRARY_SCHEMA_VERSION,
    });
    expect(loaded.report.problems).toEqual([]);
    const workflow = loaded.set.workflows.get("issue-to-pr");
    expect(workflow).toBeDefined();
    expect(Object.keys(workflow?.punchOuts ?? {})).toContain("plan-approval");
    const errors = validateWithRealNames(loaded).errors.map((e) => e.message);
    expect(errors).toEqual([]);
  });

  it("[CN3] a copy that names plan-approval without declaring it yields a validation finding naming the punch-out", async () => {
    const text = await copyWithPlanApproval(false);
    const loaded = await loadDefinitions({
      builtIn: BUILT_IN_WORKFLOW,
      user: copySource(text),
      expectedLibrarySchemaVersion: EXPECTED_LIBRARY_SCHEMA_VERSION,
    });
    const messages = validateWithRealNames(loaded).errors.map((e) => e.message);
    expect(messages).toContain('punch-out "plan-approval" is not declared in punch_outs');
  });
});
