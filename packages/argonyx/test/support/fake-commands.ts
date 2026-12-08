import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type { ProcessResult, ProcessRunner, ProcessSpec } from "../../src/gates/process.js";

/**
 * A scripted stand-in for the process runner, so unit tests never start a real process. A gate's
 * command text is a tiny script: `fake-gate <mode> [arg]`.
 *
 *   ok             exit 0, prints "all good"
 *   fail [text]    exit 3, prints the text (default "boom")
 *   write <path>   writes the file (relative to the working directory), exit 0
 *   sleep          never finishes: the runner reports a timeout, as a killed process would
 *   env            prints HOME, MARKER (ARGONYX_TEST_MARKER) and CI from the environment it got
 *   noisy <n>      prints n "y" characters
 *
 * Real process behavior (kill trees, shells, background output) is covered by
 * `test-integration/gates.test.ts`.
 */
export const fake = (...words: string[]): string => `fake-gate ${words.join(" ")}`;

export function fakeCommands(): ProcessRunner & { calls: ProcessSpec[] } {
  const calls: ProcessSpec[] = [];
  const run = async (spec: ProcessSpec): Promise<ProcessResult> => {
    calls.push(spec);
    const text = [...spec.args].reverse().find((a) => a.includes("fake-gate")) ?? "";
    const words = text
      .slice(text.indexOf("fake-gate") + "fake-gate".length)
      .trim()
      .split(/\s+/)
      .map((w) => w.replace(/^"|"$/g, ""));
    const [mode = "", ...rest] = words;
    const done = (exitCode: number, output: string): ProcessResult => ({
      exitCode,
      timedOut: false,
      aborted: false,
      output,
      durationMs: 1,
    });
    switch (mode) {
      case "ok":
        return done(0, "all good\n");
      case "fail":
        return done(3, `${rest.join(" ") || "boom"}\n`);
      case "write": {
        const target = rest[0] ?? "";
        const path = isAbsolute(target) ? target : join(spec.cwd, target);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, "changed\n");
        return done(0, "");
      }
      case "sleep":
        return { exitCode: null, timedOut: true, aborted: false, output: "", durationMs: 1 };
      case "env":
        return done(
          0,
          `HOME=${spec.env.HOME ?? ""}\nMARKER=${spec.env.ARGONYX_TEST_MARKER ?? ""}\nCI=${spec.env.CI ?? ""}\n`,
        );
      case "noisy":
        return done(0, "y".repeat(Number(rest[0])));
      default:
        return done(127, `unknown fake-gate mode: ${mode}\n`);
    }
  };
  return Object.assign(run, { calls });
}
