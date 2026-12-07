import { expect, test } from "vitest";
import { orderTasks } from "../../../src/plan/order.js";
import type { PlanTask } from "../../../src/plan/schemas.js";

const t = (id: string, dependencies: string[] = []): PlanTask => ({
  id,
  agent: "builder",
  description: id,
  dependencies,
  acceptance_criteria: ["x"],
  scope: ["src/**"],
});

const ids = (tasks: PlanTask[]) => tasks.map((x) => x.id);

test("[ordering-and-policies] the same plan always yields the same order, ties broken by plan position", () => {
  const plan = [t("d", ["b", "c"]), t("c", ["a"]), t("b", ["a"]), t("a")];
  expect(ids(orderTasks(plan))).toEqual(["a", "c", "b", "d"]);
  expect(ids(orderTasks(plan))).toEqual(ids(orderTasks(plan)));
});

test("[ordering-and-policies] independent tasks keep their plan order", () => {
  expect(ids(orderTasks([t("z"), t("y"), t("x")]))).toEqual(["z", "y", "x"]);
});

test("[ordering-and-policies] completed tasks are skipped and still satisfy dependencies", () => {
  const plan = [t("a"), t("b", ["a"]), t("c", ["b"])];
  expect(ids(orderTasks(plan, new Set(["a", "b"])))).toEqual(["c"]);
});

test("[ordering-and-policies] an unknown or cyclic dependency does not loop or drop tasks", () => {
  expect(ids(orderTasks([t("a", ["ghost"]), t("b", ["c"]), t("c", ["b"])])).sort()).toEqual([
    "a",
    "b",
    "c",
  ]);
});
