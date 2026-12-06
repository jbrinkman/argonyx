import { expect, test } from "vitest";
import { gateEnv } from "../../src/gates/env.js";
import { matchesAny } from "../../src/gates/globs.js";
import { NO_DEFAULT_SHELL, resolveShell } from "../../src/gates/shell.js";

test("[helpers] the gate environment is the parent environment with the real HOME plus CI and GIT_TERMINAL_PROMPT defaults", () => {
  const parent = { HOME: "/home/real", PATH: "/bin", NPM_TOKEN: "kept", EMPTY: "" };
  const env = gateEnv(parent);
  expect(env).toEqual({ ...parent, CI: "1", GIT_TERMINAL_PROMPT: "0" });
});

test("[helpers] CI and GIT_TERMINAL_PROMPT already set are not overridden", () => {
  const env = gateEnv({ CI: "false", GIT_TERMINAL_PROMPT: "1" });
  expect(env.CI).toBe("false");
  expect(env.GIT_TERMINAL_PROMPT).toBe("1");
});

test("[helpers] the default shell runs sh -ec, and bash, pwsh, and cmd use their documented forms", () => {
  const always = () => true;
  expect(resolveShell(undefined, "echo hi", always)).toEqual({
    ok: true,
    file: "sh",
    args: ["-ec", "echo hi"],
    label: "sh",
    verbatim: false,
  });
  expect(resolveShell("sh", "x", always)).toMatchObject({ args: ["-ec", "x"] });
  expect(resolveShell("bash", "x", always)).toMatchObject({ file: "bash", args: ["-ec", "x"] });
  expect(resolveShell("pwsh", "x", always)).toMatchObject({
    file: "pwsh",
    args: ["-NoProfile", "-NonInteractive", "-Command", "x"],
  });
  // With /s, cmd strips the outer quotes, so the script runs as written; the arguments are passed
  // verbatim because Node's own quoting (backslash-escaped quotes) is not cmd's.
  expect(resolveShell("cmd", 'node "C:\\my dir\\x.js"', always)).toMatchObject({
    file: "cmd",
    args: ["/d", "/s", "/c", '"node "C:\\my dir\\x.js""'],
    verbatim: true,
  });
  expect(resolveShell("sh", "x", always)).toMatchObject({ verbatim: false });
  expect(resolveShell("pwsh", "x", always)).toMatchObject({ verbatim: false });
});

test("[helpers] an unknown shell value is rejected", () => {
  const r = resolveShell("fish", "x", () => true);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toContain("fish");
});

test("[helpers] a missing sh with no shell set gives the no-default-shell message", () => {
  const r = resolveShell(undefined, "x", () => false);
  expect(r).toEqual({ ok: false, error: NO_DEFAULT_SHELL });
  expect(NO_DEFAULT_SHELL).toBe("no default shell; set `shell:` on the gate");
});

test("[helpers] globs match with dotfiles and either path separator", () => {
  expect(matchesAny("src/a/b.ts", ["src/**"])).toBe(true);
  expect(matchesAny("src\\a\\b.ts", ["src/**"])).toBe(true);
  expect(matchesAny(".github/ci.yml", [".github/**"])).toBe(true);
  expect(matchesAny("docs/x.md", ["src/**", "*.ts"])).toBe(false);
});
