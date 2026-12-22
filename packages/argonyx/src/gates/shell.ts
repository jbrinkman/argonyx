import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

export const NO_DEFAULT_SHELL = "no default shell; set `shell:` on the gate";

export const SHELLS = ["sh", "bash", "pwsh", "cmd"] as const;

export type ShellResolution =
  | { ok: true; file: string; args: string[]; label: string; verbatim: boolean }
  | { ok: false; error: string };

/** The environment and platform a PATH lookup reads. Passed in: this module reads neither. */
export interface PathLookup {
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
}

/** True when an executable called `name` is on the PATH of `lookup.env`. */
export function onPath(name: string, lookup: PathLookup): boolean {
  const dirs = (lookup.env.PATH ?? "").split(delimiter).filter((d) => d !== "");
  const exts = lookup.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      try {
        accessSync(join(dir, name + ext), constants.X_OK);
        return true;
      } catch {}
    }
  }
  return false;
}

/** Maps a gate's `shell` value and script to the command the engine runs. */
export function resolveShell(
  shell: string | undefined,
  script: string,
  has: (name: string) => boolean,
): ShellResolution {
  switch (shell ?? "sh") {
    case "sh":
      if (shell === undefined && !has("sh")) return { ok: false, error: NO_DEFAULT_SHELL };
      return { ok: true, file: "sh", args: ["-ec", script], label: "sh", verbatim: false };
    case "bash":
      return { ok: true, file: "bash", args: ["-ec", script], label: "bash", verbatim: false };
    case "pwsh":
      return {
        ok: true,
        file: "pwsh",
        args: ["-NoProfile", "-NonInteractive", "-Command", script],
        label: "pwsh",
        verbatim: false,
      };
    case "cmd":
      // `/s` makes cmd strip the outer quotes, so the script runs as written. The arguments go to
      // the process verbatim: Node's default Windows quoting escapes quotes in a way cmd ignores.
      return {
        ok: true,
        file: "cmd",
        args: ["/d", "/s", "/c", `"${script}"`],
        label: "cmd",
        verbatim: true,
      };
    default:
      return {
        ok: false,
        error: `unknown shell "${shell}"; use one of ${SHELLS.join(", ")}`,
      };
  }
}
