import type { Static, TObject } from "typebox";
import Value from "typebox/value";
import type { Git } from "../git/types.js";
import type { Logger } from "../logger.js";
import type { CodeHost, IssueSource } from "./types.js";

export interface ExecResult {
  stdout: string;
  stderr: string;
  code: number;
}

export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  input?: string;
  env?: Record<string, string>;
  /** Bytes of stdout and stderr to buffer; maps to `execFile`'s `maxBuffer`. Node's default is 1 MiB. */
  maxBuffer?: number;
}

/** An injected `execFile` wrapper. Providers never spawn through a shell; tests can fake it. */
export type ExecFn = (
  file: string,
  args: readonly string[],
  opts?: ExecOptions,
) => Promise<ExecResult>;

export interface ProviderContext {
  projectId: string;
  /** The registered checkout. */
  repoPath: string;
  /** The user data directory. */
  dataDir: string;
  /**
   * The project's issue source, for a code host that shares its storage. Holds only the source's
   * kind and merged raw config; core code never reads its keys.
   */
  peer?: { kind: string; config: Record<string, unknown> };
  logger: Logger;
  /** For `gh` and other external tools. Git goes through `git`. */
  exec: ExecFn;
  git: Git;
}

export interface ProviderModule<TConfig = unknown> {
  readonly kind: string;
  /** Validated by the registry before create. */
  readonly configSchema: TObject;
  createIssueSource?(ctx: ProviderContext, config: TConfig): IssueSource;
  createCodeHost?(ctx: ProviderContext, config: TConfig): CodeHost;
}

export type ResolveResult<T> = { ok: true; value: T } | { ok: false; errors: string[] };

const modules = new Map<string, ProviderModule<never>>();

export function registerProvider<TSchema extends TObject>(
  module: ProviderModule<Static<TSchema>> & { configSchema: TSchema },
): void;
export function registerProvider(module: ProviderModule<unknown>): void;
export function registerProvider(module: ProviderModule<never>): void {
  if (modules.has(module.kind)) throw new Error(`provider "${module.kind}" is already registered`);
  modules.set(module.kind, module);
}

/** For tests. */
export function clearProviders(): void {
  modules.clear();
}

export function registeredProviderKinds(): string[] {
  return [...modules.keys()].sort();
}

function configErrors(module: ProviderModule<never>, raw: unknown): string[] {
  const errors: string[] = [];
  for (const error of Value.Errors(module.configSchema, raw)) {
    const params = error.params as {
      requiredProperties?: string[];
      additionalProperties?: string[];
    };
    const at =
      error.instancePath === "" ? "" : error.instancePath.split("/").filter(Boolean).join(".");
    if (error.keyword === "required") {
      for (const name of params.requiredProperties ?? [])
        errors.push(`${at === "" ? "" : `${at}.`}${name}: is required`);
    } else if (error.keyword === "additionalProperties") {
      for (const name of params.additionalProperties ?? [])
        errors.push(`${at === "" ? "" : `${at}.`}${name}: is not allowed`);
    } else {
      errors.push(`${at === "" ? "config" : at}: ${error.message}`);
    }
  }
  return errors;
}

function resolve<T>(
  role: "issue source" | "code host",
  kind: string,
  rawConfig: unknown,
  create: (module: ProviderModule<never>, config: never) => T | undefined,
): ResolveResult<T> {
  const module = modules.get(kind);
  if (!module) {
    const known = registeredProviderKinds();
    return {
      ok: false,
      errors: [
        `unknown provider kind "${kind}" (registered: ${known.length === 0 ? "none" : known.join(", ")})`,
      ],
    };
  }
  const errors = configErrors(module, rawConfig);
  if (errors.length > 0) return { ok: false, errors };
  const value = create(module, rawConfig as never);
  if (value === undefined)
    return { ok: false, errors: [`provider "${kind}" does not provide a ${role}`] };
  return { ok: true, value };
}

export function resolveIssueSource(
  kind: string,
  ctx: ProviderContext,
  rawConfig: unknown,
): ResolveResult<IssueSource> {
  return resolve("issue source", kind, rawConfig, (m, c) => m.createIssueSource?.(ctx, c));
}

export function resolveCodeHost(
  kind: string,
  ctx: ProviderContext,
  rawConfig: unknown,
): ResolveResult<CodeHost> {
  return resolve("code host", kind, rawConfig, (m, c) => m.createCodeHost?.(ctx, c));
}
