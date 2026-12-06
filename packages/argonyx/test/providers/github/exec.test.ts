import { describe, expect, it, vi } from "vitest";
import { isProviderErrorKind } from "../../../src/providers/errors.js";
import { runGh } from "../../../src/providers/github/exec.js";
import type { ExecFn, ExecOptions } from "../../../src/providers/registry.js";
import { fakeLogger } from "../../support/providers/file-support.js";

function recordingExec(result = { stdout: "ok", stderr: "", code: 0 }) {
  const calls: Array<{ file: string; args: readonly string[]; opts: ExecOptions | undefined }> = [];
  const exec: ExecFn = async (file, args, opts) => {
    calls.push({ file, args, opts });
    return result;
  };
  return { exec, calls };
}

describe("runGh", () => {
  it("calls gh with an argument array, a timeout, stdin, and a prompt-free environment", async () => {
    const { exec, calls } = recordingExec();
    const { logger } = fakeLogger();
    const result = await runGh({ exec, logger }, ["issue", "edit", "5"], {
      stdin: "the body",
      timeoutMs: 1234,
    });
    expect(result).toEqual({ stdout: "ok", stderr: "", code: 0 });
    const call = calls[0];
    expect(call?.file).toBe("gh");
    expect(call?.args).toEqual(["issue", "edit", "5"]);
    expect(call?.opts?.input).toBe("the body");
    expect(call?.opts?.timeoutMs).toBe(1234);
    expect(call?.opts?.env?.GH_PROMPT_DISABLED).toBe("1");
    expect(call?.opts?.env?.NO_COLOR).toBe("1");
  });

  it("defaults the timeout to 60 seconds and omits stdin when none is given", async () => {
    const { exec, calls } = recordingExec();
    await runGh({ exec, logger: fakeLogger().logger }, ["repo", "view"]);
    expect(calls[0]?.opts?.timeoutMs).toBe(60_000);
    expect(calls[0]?.opts?.input).toBeUndefined();
  });

  it("passes a 16 MiB output buffer limit so a large page does not overflow (review comment)", async () => {
    const { exec, calls } = recordingExec();
    await runGh({ exec, logger: fakeLogger().logger }, ["api", "graphql"]);
    expect(calls[0]?.opts?.maxBuffer).toBe(16 * 1024 * 1024);
  });

  it("turns a missing gh binary into ProviderError unavailable", async () => {
    const exec: ExecFn = async () => {
      throw Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
    };
    const error = await runGh({ exec, logger: fakeLogger().logger }, ["repo", "view"]).catch(
      (e: unknown) => e,
    );
    expect(isProviderErrorKind(error, "unavailable")).toBe(true);
    expect((error as Error).message).toContain("gh is not installed or not on PATH");
  });

  it("turns another spawn failure into a transient ProviderError", async () => {
    const exec: ExecFn = async () => {
      throw new Error("spawn exploded");
    };
    const error = await runGh({ exec, logger: fakeLogger().logger }, ["repo", "view"]).catch(
      (e: unknown) => e,
    );
    expect(isProviderErrorKind(error, "transient")).toBe(true);
  });

  it("logs the subcommand and exit code only, never a body or a token", async () => {
    const { exec } = recordingExec({ stdout: "ghp_secretsecretsecretsecret", stderr: "", code: 0 });
    const fake = fakeLogger();
    const debug = vi.fn();
    const logger = { ...fake.logger, debug, info: debug, warn: debug } as typeof fake.logger;
    await runGh({ exec, logger }, ["api", "graphql", "-f", "query=query X { a }"], {
      stdin: "SECRET BODY TEXT",
    });
    await runGh({ exec, logger }, ["api", "repos/o/r/issues/5/comments", "-X", "POST"], {
      stdin: "SECRET BODY TEXT",
    });
    await runGh({ exec, logger }, ["issue", "edit", "5", "--repo", "o/r"]);
    const logged = JSON.stringify(debug.mock.calls);
    expect(logged).not.toContain("SECRET BODY TEXT");
    expect(logged).not.toContain("ghp_");
    expect(logged).not.toContain("query X");
    expect(logged).toContain("api graphql");
    expect(logged).toContain("issue edit");
    expect(logged).toContain('"code":0');
  });
});
