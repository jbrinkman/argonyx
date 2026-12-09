import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "yaml";

export type Stack = "node-pnpm" | "node-npm" | "go" | "dotnet";

interface Step {
  name: string;
  run: string;
}
export interface GateTemplate {
  setup: Step[];
  gates: { after_each_task: Step[]; final: Step[] };
}

const TEMPLATES: Record<Stack, GateTemplate> = {
  "node-pnpm": {
    setup: [{ name: "install", run: "pnpm install --frozen-lockfile" }],
    gates: {
      after_each_task: [{ name: "build", run: "pnpm build" }],
      final: [{ name: "check", run: "pnpm check" }],
    },
  },
  "node-npm": {
    setup: [{ name: "install", run: "npm ci" }],
    gates: {
      after_each_task: [{ name: "build", run: "npm run build" }],
      final: [{ name: "test", run: "npm test" }],
    },
  },
  go: {
    setup: [{ name: "download", run: "go mod download" }],
    gates: {
      after_each_task: [{ name: "build", run: "go build ./..." }],
      final: [
        { name: "vet", run: "go vet ./..." },
        { name: "test", run: "go test ./... -count=1" },
      ],
    },
  },
  dotnet: {
    setup: [{ name: "restore", run: "dotnet restore" }],
    gates: {
      after_each_task: [{ name: "build", run: "dotnet build" }],
      final: [{ name: "test", run: "dotnet test" }],
    },
  },
};

export function templateFor(stack: Stack): GateTemplate {
  return structuredClone(TEMPLATES[stack]);
}

/**
 * Detects the stack from marker files in the repository root: `go.mod`, `package.json` (with a
 * `pnpm-lock.yaml` or `package-lock.json`), or any `*.csproj`. The first match in that order wins.
 */
export function detectStack(root: string): Stack | undefined {
  if (existsSync(join(root, "go.mod"))) return "go";
  if (existsSync(join(root, "package.json"))) {
    if (existsSync(join(root, "pnpm-lock.yaml"))) return "node-pnpm";
    if (existsSync(join(root, "package-lock.json"))) return "node-npm";
  }
  if (readdirSync(root).some((name) => name.endsWith(".csproj"))) return "dotnet";
  return undefined;
}

/** The text written to the project's settings file in the config folder. */
export function renderSuggestion(stack: Stack): string {
  const header =
    "# Suggested by `argonyx project add`. A starting point: review it. Argonyx reads this file\n" +
    "# when the watcher starts, so restart the watcher after you edit it.\n";
  return header + stringify(templateFor(stack));
}
