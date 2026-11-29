import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { name: "argonyx", include: ["test/**/*.test.ts"] },
});
