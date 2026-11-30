import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../db/helpers.js";

export const RESULT_SCHEMA = [
  "result:",
  "  type: object",
  "  properties:",
  "    status:",
  "      type: string",
  "      enum: [pass, fail]",
  "  required: [status]",
].join("\n");

export function put(root: string, rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

export interface AgentOptions {
  tier?: string;
  tools?: string;
  skills?: string[];
  plannable?: boolean;
  extra?: string;
  prompt?: string;
}

export function agentMd(name: string, options: AgentOptions = {}): string {
  const lines = ["---", `name: ${name}`, `description: ${name} agent`];
  if (options.tier !== "none") lines.push(`tier: ${options.tier ?? "mid"}`);
  if (options.tools !== "none") lines.push(`tools: ${options.tools ?? "[read]"}`);
  if (options.skills) lines.push(`skills: [${options.skills.join(", ")}]`);
  if (options.plannable !== undefined) lines.push(`plannable: ${options.plannable}`);
  lines.push(RESULT_SCHEMA);
  if (options.extra) lines.push(options.extra);
  lines.push("---", options.prompt ?? `You are ${name}.`, "");
  return lines.join("\n");
}

export function skillMd(name: string, body = "Skill body."): string {
  return ["---", `name: ${name}`, `description: ${name} skill`, "---", body, ""].join("\n");
}

export function libraryYaml(version = 1): string {
  return `schema_version: ${version}\n`;
}

export function layerDir(): string {
  return tempDir();
}
