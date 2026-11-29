import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { name: "subagents", include: ["test/**/*.test.ts"] },
});
