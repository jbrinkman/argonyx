import { expect, test } from "vitest";
import { PACKAGE_NAME } from "../src/index.js";

test("exports the package name", () => {
  expect(PACKAGE_NAME).toBe("@argonyx/subagents");
});
