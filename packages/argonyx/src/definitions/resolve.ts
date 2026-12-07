import { parse as parseYaml } from "yaml";
import { contentHash, librarySetHash, statusHash } from "./hash.js";
import {
  type AgentDoc,
  type Issue,
  type Layer,
  type Parsed,
  type Provenance,
  parseAgentFrontMatter,
  parseSkillFrontMatter,
  parseWorkflow,
  type SkillDoc,
  type Step,
  type WorkflowDoc,
} from "./schemas.js";
import {
  type DefinitionFile,
  type DefinitionKind,
  type DefinitionSource,
  KIND_DIRECTORY,
} from "./sources.js";

/** The built-in library schema version this Argonyx build expects (spec 04 D10). */
export const EXPECTED_LIBRARY_SCHEMA_VERSION = 1;

export type AgentDef = AgentDoc & { prompt: string; provenance: Provenance };
export type SkillDef = SkillDoc & { body: string; provenance: Provenance };
export type WorkflowDef = WorkflowDoc & { provenance: Provenance };

export interface DefinitionSet {
  agents: Map<string, AgentDef>;
  skills: Map<string, SkillDef>;
  workflows: Map<string, WorkflowDef>;
  /** The user library's commit, when it was read through git. */
  libraryCommitSha?: string;
  builtInLibraryHash: string;
}

export interface LoadProblem extends Issue {
  layer: Layer;
  /** A fatal problem means the run must not start. */
  fatal?: boolean;
}

export interface LoadReport {
  problems: LoadProblem[];
  warnings: LoadProblem[];
}

export interface LoadOptions {
  project?: DefinitionSource;
  user?: DefinitionSource;
  builtIn: DefinitionSource;
  expectedLibrarySchemaVersion: number;
}

const LAYERS_CLOSEST_FIRST: Layer[] = ["project", "user", "built_in"];
const MAIN_FILE: Record<DefinitionKind, string> = {
  agent: "agent.md",
  skill: "SKILL.md",
  workflow: "workflow.yaml",
};
const KINDS: DefinitionKind[] = ["agent", "skill", "workflow"];

interface Candidate {
  kind: DefinitionKind;
  layer: Layer;
  name: string;
  files: DefinitionFile[];
  locator: string;
  commitSha?: string;
  doc: AgentDoc | SkillDoc | WorkflowDoc;
  text: string; // prompt, skill body, or ""
}

function text(file: DefinitionFile): string {
  // Strip a leading UTF-8 BOM (common from Windows editors) so front matter and YAML still match.
  return Buffer.from(file.bytes).toString("utf8").replace(/^﻿/, "");
}

/** Splits `---\n<yaml>\n---\n<body>`; undefined when the document has no front matter. */
function splitFrontMatter(source: string): { yaml: string; body: string } | undefined {
  const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n([\s\S]*))?$/.exec(source);
  if (!match) return undefined;
  return { yaml: match[1] as string, body: match[2] ?? "" };
}

function yamlOf(source: string): { ok: true; value: unknown } | { ok: false; message: string } {
  try {
    return { ok: true, value: parseYaml(source) };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error ? (error.message.split("\n")[0] ?? "invalid YAML") : "invalid YAML",
    };
  }
}

async function readLayer(
  layer: Layer,
  source: DefinitionSource,
  report: LoadReport,
): Promise<{ candidates: Candidate[]; commitSha?: string }> {
  const commitSha = source.commitSha ? await source.commitSha() : undefined;
  const candidates: Candidate[] = [];
  const problem = (
    code: string,
    message: string,
    locator: string,
    into: LoadProblem[] = report.problems,
  ) => {
    into.push({ code, message, locator: `${layer}:${locator}`, layer });
  };
  const adopt = <T>(parsed: Parsed<T>, locator: string): T | undefined => {
    for (const w of parsed.warnings)
      problem(w.code, w.message, w.locator ? `${locator}#${w.locator}` : locator, report.warnings);
    if (parsed.ok) return parsed.value;
    for (const e of parsed.errors)
      problem(e.code, e.message, e.locator ? `${locator}#${e.locator}` : locator);
    return undefined;
  };

  /** A definition's name must equal its directory name, so overrides and provenance stay predictable. */
  const matchesDirectory = (name: string, dirName: string, locator: string): boolean => {
    if (name === dirName) return true;
    problem(
      "name_directory_mismatch",
      `name "${name}" must match its directory "${dirName}"`,
      locator,
    );
    return false;
  };

  for (const kind of KINDS) {
    for (const dirName of await source.list(kind)) {
      const dirPath = `${KIND_DIRECTORY[kind]}/${dirName}`;
      const files = await source.readDir(kind, dirName);
      const main = files.find((f) => f.path === MAIN_FILE[kind]);
      const locator = source.locator(dirPath);
      const fileLocator = source.locator(`${dirPath}/${MAIN_FILE[kind]}`);
      if (!main) {
        problem("missing_file", `${dirPath} has no ${MAIN_FILE[kind]}`, locator);
        continue;
      }
      const base = { kind, layer, files, locator, ...(commitSha ? { commitSha } : {}) };
      if (kind === "workflow") {
        const yaml = yamlOf(text(main));
        if (!yaml.ok) {
          problem("invalid_yaml", yaml.message, fileLocator);
          continue;
        }
        const doc = adopt(parseWorkflow(yaml.value), fileLocator);
        if (doc && matchesDirectory(doc.name, dirName, fileLocator))
          candidates.push({ ...base, name: doc.name, doc, text: "" });
        continue;
      }
      const split = splitFrontMatter(text(main));
      if (!split) {
        problem(
          "missing_front_matter",
          `${MAIN_FILE[kind]} must start with YAML front matter between --- lines`,
          fileLocator,
        );
        continue;
      }
      const yaml = yamlOf(split.yaml);
      if (!yaml.ok) {
        problem("invalid_yaml", yaml.message, fileLocator);
        continue;
      }
      const doc =
        kind === "agent"
          ? adopt(parseAgentFrontMatter(yaml.value), fileLocator)
          : adopt(parseSkillFrontMatter(yaml.value), fileLocator);
      if (doc && matchesDirectory(doc.name, dirName, fileLocator))
        candidates.push({ ...base, name: doc.name, doc, text: split.body });
    }
  }
  return { candidates, ...(commitSha ? { commitSha } : {}) };
}

async function checkLibraryVersion(
  builtIn: DefinitionSource,
  expected: number,
  report: LoadReport,
): Promise<boolean> {
  const locator = builtIn.locator("library.yaml");
  const bytes = await builtIn.readRootFile("library.yaml");
  const fatal = (code: string, message: string) => {
    report.problems.push({
      code,
      message,
      locator: `built_in:${locator}`,
      layer: "built_in",
      fatal: true,
    });
    return false;
  };
  if (!bytes)
    return fatal(
      "library_invalid",
      "the built-in library has no library.yaml with a schema_version",
    );
  const yaml = yamlOf(Buffer.from(bytes).toString("utf8"));
  const version =
    yaml.ok && typeof yaml.value === "object" && yaml.value !== null
      ? (yaml.value as Record<string, unknown>).schema_version
      : undefined;
  if (typeof version !== "number")
    return fatal("library_invalid", "library.yaml must contain a numeric schema_version");
  if (version !== expected) {
    return fatal(
      "library_version_mismatch",
      `the built-in library has schema_version ${version} but this Argonyx expects ${expected}; restart Argonyx after an update`,
    );
  }
  return true;
}

function stepAgents(steps: Step[], out: Set<string>): void {
  for (const step of steps) {
    if (step.kind === "agent") out.add(step.agent);
    else if (step.kind === "plan") {
      out.add(step.plan.planner);
      for (const r of step.plan.reviewers) out.add(r);
    } else if (step.kind === "execute_plan") {
      for (const policy of Object.values(step.policies ?? {})) {
        if (policy.review) out.add(policy.review.agent);
        if (policy.diagnostic) out.add(policy.diagnostic.agent);
      }
    } else if (step.kind === "loop") stepAgents(step.steps, out);
  }
}

/** The agents a workflow references: steps, planners, reviewers, review and diagnostic agents. */
export function workflowAgentNames(doc: WorkflowDoc): string[] {
  const names = new Set<string>();
  stepAgents(doc.steps, names);
  for (const policy of Object.values(doc.policies ?? {})) {
    if (policy.review) names.add(policy.review.agent);
    if (policy.diagnostic) names.add(policy.diagnostic.agent);
  }
  return [...names].sort();
}

export async function loadDefinitions(
  options: LoadOptions,
): Promise<{ set: DefinitionSet; report: LoadReport }> {
  const report: LoadReport = { problems: [], warnings: [] };
  const sources: Partial<Record<Layer, DefinitionSource>> = {
    ...(options.project ? { project: options.project } : {}),
    ...(options.user ? { user: options.user } : {}),
  };
  const libraryOk = await checkLibraryVersion(
    options.builtIn,
    options.expectedLibrarySchemaVersion,
    report,
  );
  if (libraryOk) sources.built_in = options.builtIn;

  const winners = new Map<string, Candidate>();
  let libraryCommitSha: string | undefined;
  for (const layer of LAYERS_CLOSEST_FIRST) {
    const source = sources[layer];
    if (!source) continue;
    const { candidates, commitSha } = await readLayer(layer, source, report);
    if (layer === "user" && commitSha) libraryCommitSha = commitSha;
    const seen = new Set<string>();
    for (const candidate of candidates) {
      const key = `${candidate.kind}:${candidate.name}`;
      if (seen.has(key)) {
        report.problems.push({
          code: "duplicate_name",
          message: `more than one ${candidate.kind} named "${candidate.name}" in this layer`,
          locator: `${layer}:${candidate.locator}`,
          layer,
        });
        continue;
      }
      seen.add(key);
      if (!winners.has(key)) winners.set(key, candidate);
    }
  }

  const set = buildSet(winners, report);
  set.builtInLibraryHash = librarySetHash(await options.builtIn.allFiles());
  if (libraryCommitSha) set.libraryCommitSha = libraryCommitSha;
  return { set, report };
}

function references(candidate: Candidate, winners: Map<string, Candidate>): string[] {
  const keys: string[] = [];
  if (candidate.kind === "agent") {
    for (const skill of (candidate.doc as AgentDoc).skills) keys.push(`skill:${skill}`);
  } else if (candidate.kind === "workflow") {
    for (const agent of workflowAgentNames(candidate.doc as WorkflowDoc)) {
      keys.push(`agent:${agent}`);
      const def = winners.get(`agent:${agent}`);
      if (def) for (const skill of (def.doc as AgentDoc).skills) keys.push(`skill:${skill}`);
    }
  }
  return [...new Set(keys)].filter((key) => winners.has(key));
}

function buildSet(winners: Map<string, Candidate>, report: LoadReport): DefinitionSet {
  const content = new Map<string, string>();
  for (const [key, c] of winners) content.set(key, contentHash(c.files));

  const status = new Map<string, string>();
  const visiting = new Set<string>();
  const statusOf = (key: string): string => {
    const known = status.get(key);
    if (known) return known;
    const c = winners.get(key) as Candidate;
    if (visiting.has(key)) {
      report.problems.push({
        code: "definition_cycle",
        message: `${key} references itself through other definitions`,
        locator: `${c.layer}:${c.locator}`,
        layer: c.layer,
      });
      return content.get(key) as string;
    }
    visiting.add(key);
    const refs = references(c, winners).map((refKey) => {
      const [kind, ...rest] = refKey.split(":");
      return {
        kind: kind as "skill" | "agent",
        name: rest.join(":"),
        statusHash: statusOf(refKey),
      };
    });
    visiting.delete(key);
    const hash = statusHash({
      contentHash: content.get(key) as string,
      files: c.files,
      references: refs,
    });
    status.set(key, hash);
    return hash;
  };

  const set: DefinitionSet = {
    agents: new Map(),
    skills: new Map(),
    workflows: new Map(),
    builtInLibraryHash: "",
  };
  for (const [key, c] of [...winners].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const provenance: Provenance = {
      layer: c.layer,
      locator: c.locator,
      contentHash: content.get(key) as string,
      statusHash: statusOf(key),
      ...(c.commitSha ? { commitSha: c.commitSha } : {}),
    };
    if (c.kind === "agent")
      set.agents.set(c.name, { ...(c.doc as AgentDoc), prompt: c.text, provenance });
    else if (c.kind === "skill")
      set.skills.set(c.name, { ...(c.doc as SkillDoc), body: c.text, provenance });
    else set.workflows.set(c.name, { ...(c.doc as WorkflowDoc), provenance });
  }
  return set;
}

/** The planner's catalog: plannable agents, sorted by name. */
export function plannableAgents(set: DefinitionSet): Array<{ name: string; description: string }> {
  return [...set.agents.values()]
    .filter((agent) => agent.plannable)
    .map((agent) => ({ name: agent.name, description: agent.description }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
