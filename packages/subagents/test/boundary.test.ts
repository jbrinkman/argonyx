import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const ALLOWED = [/^@earendil-works\//, /^typebox$/];

test("dependencies are limited to the Pi SDK packages", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  const names = Object.keys(pkg.dependencies ?? {});
  const bad = names.filter((n) => !ALLOWED.some((re) => re.test(n)));
  expect(bad).toEqual([]);
});
