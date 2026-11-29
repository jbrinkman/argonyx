import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, test } from "vitest";
import { runAgent } from "../src/index.js";
import { baseSpec, fakeRun, submit, tempDir, writeTree } from "./helpers.js";

const EXT = (tool: string) => `
export default function (pi) {
  pi.registerTool({
    name: "${tool}",
    label: "${tool}",
    description: "${tool}",
    parameters: { type: "object", properties: {} },
    async execute() { return { content: [{ type: "text", text: "x" }], details: undefined }; },
  });
}
`;
const SKILL = (name: string) =>
  `---\nname: ${name}\ndescription: Marker skill ${name} that must not leak.\n---\n# ${name}\n`;

interface Machine {
  home: string;
  agentDir: string;
  parent: string;
  worktree: string;
}

let machine: Machine;
const saved = { HOME: process.env.HOME, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR };

/** A fake developer machine: user-level and project-level Pi setup plus AGENTS.md at three levels. */
function buildMachine(): Machine {
  const home = tempDir("argonyx-home-");
  const agentDir = join(home, ".pi", "agent");
  const parent = tempDir("argonyx-parent-");
  const worktree = join(parent, "repo");
  mkdirSync(worktree, { recursive: true });
  writeTree(agentDir, {
    "AGENTS.md": "USER-GLOBAL-RULES",
    "extensions/leak.ts": EXT("leak_global"),
    "skills/leak-global/SKILL.md": SKILL("leak-global"),
    "prompts/leak.md": "LEAK-PROMPT",
  });
  writeTree(parent, { "AGENTS.md": "PARENT-DIR-RULES" });
  writeTree(worktree, {
    "AGENTS.md": "WORKTREE-RULES",
    ".pi/extensions/leak.ts": EXT("leak_project"),
    ".pi/skills/leak-project/SKILL.md": SKILL("leak-project"),
    ".pi/settings.json": "{}",
  });
  process.env.HOME = home;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  return { home, agentDir, parent, worktree };
}

function snapshot(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .map((e) => {
      const p = join(e.parentPath, e.name);
      return `${p}:${e.isFile() ? statSync(p).mtimeMs + readFileSync(p, "utf8") : "dir"}`;
    })
    .sort();
}

beforeEach(() => {
  machine = buildMachine();
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const go = (spec: ReturnType<typeof baseSpec>, fake: Awaited<ReturnType<typeof fakeRun>>) =>
  runAgent(spec, {}, new AbortController().signal, { modelRuntime: fake.modelRuntime });

test("[isolation] control: Pi's default discovery does see the fake machine setup", async () => {
  const loader = new DefaultResourceLoader({
    cwd: machine.worktree,
    agentDir: machine.agentDir,
    settingsManager: SettingsManager.inMemory({}),
  });
  await loader.reload();
  const tools = loader.getExtensions().extensions.flatMap((e) => [...e.tools.keys()]);
  expect(tools).toEqual(expect.arrayContaining(["leak_global", "leak_project"]));
  expect(loader.getSkills().skills.map((s) => s.name)).toEqual(
    expect.arrayContaining(["leak-global", "leak-project"]),
  );
  const agents = loader
    .getAgentsFiles()
    .agentsFiles.map((f) => f.content)
    .join("\n");
  expect(agents).toContain("USER-GLOBAL-RULES");
  expect(agents).toContain("PARENT-DIR-RULES");
});

test("[isolation] no extension, skill, or user or parent context file reaches the session; worktree AGENTS.md does", async () => {
  const fake = await fakeRun([submit({ verdict: "v" })]);
  // Name the leak tools in the allowlist, so a loaded extension would be active and visible.
  const spec = baseSpec(fake, {
    cwd: machine.worktree,
    tools: ["read", "leak_global", "leak_project"],
    contextFiles: "project",
  });
  const result = await go(spec, fake);
  expect(result.status).toBe("completed");
  const request = fake.requests[0];
  expect(request?.toolNames).not.toContain("leak_global");
  expect(request?.toolNames).not.toContain("leak_project");
  const prompt = request?.systemPrompt ?? "";
  expect(prompt).toContain("WORKTREE-RULES");
  for (const marker of [
    "USER-GLOBAL-RULES",
    "PARENT-DIR-RULES",
    "leak-global",
    "leak-project",
    "LEAK-PROMPT",
  ]) {
    expect(prompt).not.toContain(marker);
  }
});

test("[isolation] contextFiles none loads no AGENTS.md at all", async () => {
  const fake = await fakeRun([submit({ verdict: "v" })]);
  const result = await go(baseSpec(fake, { cwd: machine.worktree, contextFiles: "none" }), fake);
  expect(result.status).toBe("completed");
  const prompt = fake.requests[0]?.systemPrompt ?? "";
  for (const marker of ["WORKTREE-RULES", "PARENT-DIR-RULES", "USER-GLOBAL-RULES"]) {
    expect(prompt).not.toContain(marker);
  }
});

test("[isolation] the tool list is exactly spec.tools plus submit_result", async () => {
  for (const tools of [[], ["read"], ["read", "bash", "grep"]]) {
    const fake = await fakeRun([submit({ verdict: "v" })]);
    await go(baseSpec(fake, { cwd: machine.worktree, tools }), fake);
    expect([...(fake.requests[0]?.toolNames ?? [])].sort()).toEqual(
      [...tools, "submit_result"].sort(),
    );
  }
});

test("[isolation] the agent body is appended after Pi's base prompt", async () => {
  const fake = await fakeRun([submit({ verdict: "v" })]);
  await go(baseSpec(fake, { cwd: machine.worktree, promptAppend: "AGENT-BODY-MARKER" }), fake);
  const prompt = fake.requests[0]?.systemPrompt ?? "";
  const base = prompt.indexOf("You are a coding assistant running inside pi");
  const body = prompt.indexOf("AGENT-BODY-MARKER");
  expect(base).toBeGreaterThanOrEqual(0);
  expect(body).toBeGreaterThan(base);
});

test("[isolation] explicit extensions and skills are loaded, and only those", async () => {
  const fake = await fakeRun([submit({ verdict: "v" })]);
  const extra = tempDir("argonyx-extra-");
  writeTree(extra, {
    "skills/explicit/SKILL.md": SKILL("explicit-skill"),
    "ext.ts": EXT("explicit_tool"),
  });
  const spec = baseSpec(fake, {
    cwd: machine.worktree,
    tools: ["read", "explicit_tool"],
    extensions: [{ factory: fake.extension }, { path: join(extra, "ext.ts") }],
    skills: [join(extra, "skills", "explicit")],
  });
  await go(spec, fake);
  const request = fake.requests[0];
  expect(request?.toolNames).toContain("explicit_tool");
  expect(request?.toolNames).not.toContain("leak_project");
  expect(request?.systemPrompt).toContain("explicit-skill");
  expect(request?.systemPrompt).not.toContain("leak-global");
});

test("[isolation] nothing is read from or written to the real Pi directory", async () => {
  const before = snapshot(machine.home);
  const fake = await fakeRun([submit({ verdict: "v" })]);
  await go(
    baseSpec(fake, { cwd: machine.worktree, tools: ["read"], contextFiles: "project" }),
    fake,
  );
  expect(snapshot(machine.home)).toEqual(before);
});
