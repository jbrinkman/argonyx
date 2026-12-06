import { open } from "node:fs/promises";
import { join } from "node:path";
import type { Guard } from "../engine/guards.js";
import type { ExecFn } from "../providers/registry.js";
import { changedByStep } from "./changes.js";

const SNIFF_BYTES = 8000;

async function isBinary(root: string, rel: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(join(root, rel), "r");
    const buffer = Buffer.alloc(SNIFF_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, SNIFF_BYTES, 0);
    return buffer.subarray(0, bytesRead).includes(0);
  } catch {
    return false; // deleted, or a directory: nothing was added
  } finally {
    await handle?.close();
  }
}

/** Post guard: a NUL byte in the first 8000 bytes of an added or modified file marks it binary. */
export function noBinariesGuard(exec: ExecFn): Guard {
  return {
    name: "no_binaries",
    async evaluate(input) {
      const changed = await changedByStep(input, exec);
      if (!changed.ok) return { outcome: "fail", reason: changed.reason };
      const binaries: string[] = [];
      for (const path of changed.paths) {
        if (await isBinary(input.worktreePath, path)) binaries.push(path);
      }
      if (binaries.length === 0) return { outcome: "pass", reason: "no binary files added" };
      return {
        outcome: "retry",
        reason: `binary files are not allowed; remove them: ${binaries.join(", ")}`,
        evidence: { binaries },
      };
    },
  };
}
