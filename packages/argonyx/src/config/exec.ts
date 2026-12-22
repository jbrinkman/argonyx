import { execFile } from "node:child_process";
import type { ExecFn } from "../providers/registry.js";

/**
 * The production `ExecFn`: `execFile` with an argument array and no shell. A non-zero exit is a
 * result, not a throw. `env` is the parent environment the child inherits; a call's own `env`
 * entries are added on top of it. Nothing here reads the process environment.
 */
export function nodeExec(options: { env: Readonly<Record<string, string | undefined>> }): ExecFn {
  return (file, args, opts = {}) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        file,
        [...args],
        {
          ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
          env: { ...options.env, ...opts.env },
          ...(opts.timeoutMs === undefined ? {} : { timeout: opts.timeoutMs }),
          maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          if (error && typeof (error as { code?: unknown }).code !== "number") {
            reject(error);
            return;
          }
          const code = error ? ((error as { code?: number }).code ?? 1) : 0;
          resolve({ stdout, stderr, code });
        },
      );
      if (opts.input !== undefined) child.stdin?.end(opts.input);
    });
}
