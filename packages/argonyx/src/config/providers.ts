import { registerBuiltinProviders } from "../providers/builtin.js";
import {
  type ProviderContext,
  type ResolveResult,
  resolveCodeHost,
  resolveIssueSource,
} from "../providers/registry.js";
import type { CodeHost, IssueSource } from "../providers/types.js";
import type { ProjectSettings } from "./project-settings.js";
import type { ProjectRecord } from "./registry.js";

export interface ProjectProviders {
  issueSource: IssueSource;
  codeHost: CodeHost;
}

/** The fields of a `ProviderContext` that do not come from the project's own record. */
export type ProviderContextBase = Pick<ProviderContext, "dataDir" | "logger" | "exec" | "git">;

function withoutKind(block: { kind: string } & Record<string, unknown>): Record<string, unknown> {
  const { kind: _kind, ...rest } = block;
  return rest;
}

/**
 * Builds both providers for a project from its record, its default-branch settings, and
 * repository path. Core code never reads provider-specific keys: identity blocks and tuning are
 * merged and handed to the provider's own config schema.
 */
export function resolveProjectProviders(
  record: ProjectRecord,
  settings: Pick<ProjectSettings, "labels" | "providers">,
  base: ProviderContextBase,
): ResolveResult<ProjectProviders> {
  registerBuiltinProviders();
  const labels = Object.keys(settings.labels).length > 0 ? { labels: settings.labels } : {};
  const issueConfig = {
    ...withoutKind(record.issue_source),
    ...labels,
    ...settings.providers.issue_source,
  };
  const hostConfig = { ...withoutKind(record.code_host), ...settings.providers.code_host };
  const context: ProviderContext = {
    ...base,
    projectId: record.project_id,
    repoPath: record.path,
    peer: { kind: record.issue_source.kind, config: issueConfig },
  };
  const issueSource = resolveIssueSource(record.issue_source.kind, context, issueConfig);
  const codeHost = resolveCodeHost(record.code_host.kind, context, hostConfig);
  const errors = [
    ...(issueSource.ok ? [] : issueSource.errors.map((e) => `issue_source: ${e}`)),
    ...(codeHost.ok ? [] : codeHost.errors.map((e) => `code_host: ${e}`)),
  ];
  if (!issueSource.ok || !codeHost.ok) return { ok: false, errors };
  return { ok: true, value: { issueSource: issueSource.value, codeHost: codeHost.value } };
}
