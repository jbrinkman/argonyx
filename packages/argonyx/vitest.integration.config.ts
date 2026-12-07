import { defineConfig } from "vitest/config";

/**
 * The integration suite: real external tools against local stand-ins (a temporary repository, a
 * bare remote). It is not part of `pnpm test`; `pnpm test:integration` runs it, and CI runs it on a
 * nightly schedule and on demand.
 */
export default defineConfig({
  test: {
    name: "argonyx-integration",
    include: ["test-integration/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
