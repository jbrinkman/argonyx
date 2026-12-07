import { expect, test } from "vitest";
import { buildCatalog } from "../../src/plan/catalog.js";
import { agent, harness } from "../support/engine/harness.js";

const WF = "name: t\nsteps:\n  - id: a\n    agent: zed\n";
const set = (extra: Record<string, object> = {}) =>
  harness({
    workflow: WF,
    agents: {
      zed: { plannable: true, description: "does z", tools: ["read"], tier: "high" },
      alpha: { plannable: true, description: "does a", tools: ["read", "bash"] },
      hidden: { plannable: false, description: "not offered" },
      ...extra,
    },
  }).deps.definitions;

test("[catalog] only plannable agents appear, sorted by name, with description, tools, and tier", () => {
  const text = buildCatalog(set());
  expect(text).toBe(
    "- alpha: does a (tools: read, bash; tier: mid)\n- zed: does z (tools: read; tier: high)",
  );
  expect(text).not.toContain("hidden");
});

test("[catalog] a newly added plannable agent appears with no workflow change", () => {
  const definitions = set();
  expect(buildCatalog(definitions)).not.toContain("mid-agent");
  definitions.agents.set("mid-agent", agent("mid-agent", { plannable: true, description: "m" }));
  expect(buildCatalog(definitions)).toContain("- mid-agent: m");
});
