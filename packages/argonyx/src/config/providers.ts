import { registerBuiltinProviders } from "../providers/builtin.js";
import {
  type ProviderContext,
  type ResolveResult,
  resolveCodeHost,
  resolveIssueSource,
} from "../providers/registry.js";
import type { CodeHost, IssueSource } from "../providers/types.js";
import type { ProjectSettings } from "./project-settings.js";
import type { ProjectPaths, ProjectRecord } from "./registry.js";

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
 * `paths.json`. Core code never reads provider-specific keys: identity blocks and tuning are
 * merged and handed to the provider's own config schema.
 */
export function resolveProjectProviders(
  record: ProjectRecord,
  settings: Pick<ProjectSettings, "labels" | "providers">,
  paths: ProjectPaths | undefined,
  base: ProviderContextBase,
): ResolveResult<ProjectProviders> {
  registerBuiltinProviders();
  if (!paths) {
    return {
      ok: false,
      errors: [`project ${record.alias} has no path on this machine (paths.json)`],
    };
  }
  const labels = Object.keys(settings.labels).length > 0 ? { labels: settings.labels } : {};
  const issueConfig = {
    ...withoutKind(record.issue_source),
    ...labels,
    ...settings.providers.issue_source,
  };
  const hostConfig = { ...withoutKind(record.code_host), ...settings.providers.code_host };
  const issueLocal = paths.provider_paths?.issue_source;
  const hostLocal = paths.provider_paths?.code_host ?? issueLocal;
  const context = (localPath: string | undefined): ProviderContext => ({
    ...base,
    projectId: record.project_id,
    repoPath: paths.path,
    ...(localPath === undefined ? {} : { localPath }),
  });
  const issueSource = resolveIssueSource(
    record.issue_source.kind,
    context(issueLocal),
    issueConfig,
  );
  const codeHost = resolveCodeHost(record.code_host.kind, context(hostLocal), hostConfig);
  const errors = [
    ...(issueSource.ok ? [] : issueSource.errors.map((e) => `issue_source: ${e}`)),
    ...(codeHost.ok ? [] : codeHost.errors.map((e) => `code_host: ${e}`)),
  ];
  if (!issueSource.ok || !codeHost.ok) return { ok: false, errors };
  return { ok: true, value: { issueSource: issueSource.value, codeHost: codeHost.value } };
}
