import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileIssueSource } from "../../../src/providers/file/source.js";
import { fakeLogger, makeTempDir, removeDir, sleep } from "../../support/providers/file-support.js";

let root: string;
let dir: string;
let source: FileIssueSource;

const file = (markers: string) =>
  `---\ntitle: T\nmarkers: [${markers}]\ncreated_at: 2020-01-01T00:00:00Z\n---\nb\n`;
const epoch = new Date(0).toISOString();

beforeEach(async () => {
  root = await makeTempDir();
  dir = join(root, "issues");
  await mkdir(dir, { recursive: true });
  source = new FileIssueSource({ dir, logger: fakeLogger().logger });
});
afterEach(() => removeDir(root));

describe("observed marker events", () => {
  it("a human adding then removing a marker, observed in between, yields ordered events with no actor", async () => {
    await writeFile(join(dir, "1-t.md"), file(""));
    await source.getIssue("1");
    await sleep(15);
    await writeFile(join(dir, "1-t.md"), file("trigger"));
    await source.listAdmittable();
    await sleep(15);
    await writeFile(join(dir, "1-t.md"), file(""));
    await source.getIssueStates(["1"]);
    const events = await source.markerEvents("1", epoch);
    expect(events.map((e) => `${e.marker}:${e.change}`)).toEqual([
      "trigger:added",
      "trigger:removed",
    ]);
    for (const e of events) expect(e.actor).toBeUndefined();
    expect(Date.parse(events[0]?.at ?? "")).toBeLessThan(Date.parse(events[1]?.at ?? ""));
  });

  it("setMarker records an added event with actor argonyx at write time", async () => {
    await writeFile(join(dir, "1-t.md"), file(""));
    const before = Date.now();
    await source.setMarker("1", "running");
    const events = await source.markerEvents("1", epoch);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ marker: "running", change: "added", actor: "argonyx" });
    expect(Date.parse(events[0]?.at ?? "")).toBeGreaterThanOrEqual(before);
  });

  it("clearMarker records a removed event with actor argonyx", async () => {
    await writeFile(join(dir, "1-t.md"), file("failed"));
    await source.clearMarker("1", "failed");
    const events = await source.markerEvents("1", epoch);
    expect(events.map((e) => `${e.marker}:${e.change}:${e.actor ?? ""}`)).toEqual([
      "failed:added:",
      "failed:removed:argonyx",
    ]);
  });

  it("a human edit pending before our write is not attributed to argonyx", async () => {
    await writeFile(join(dir, "1-t.md"), file(""));
    await source.getIssue("1");
    await writeFile(join(dir, "1-t.md"), file("trigger"));
    await source.setMarker("1", "running");
    const events = await source.markerEvents("1", epoch);
    expect(events.find((e) => e.marker === "trigger")?.actor).toBeUndefined();
    expect(events.find((e) => e.marker === "running")?.actor).toBe("argonyx");
  });

  it("a newly seen issue records added events for its current markers at observation time", async () => {
    await writeFile(join(dir, "1-t.md"), file("trigger, needs-human"));
    const before = Date.now();
    const events = await source.markerEvents("1", epoch);
    expect(events.map((e) => e.marker).sort()).toEqual(["needs-human", "trigger"]);
    for (const e of events) expect(Date.parse(e.at)).toBeGreaterThanOrEqual(before);
  });

  it("markerEvents honors since and returns oldest first", async () => {
    await writeFile(join(dir, "1-t.md"), file(""));
    await source.getIssue("1");
    await sleep(15);
    await source.setMarker("1", "trigger");
    await sleep(15);
    const mid = new Date().toISOString();
    await sleep(15);
    await source.clearMarker("1", "trigger");
    expect((await source.markerEvents("1", mid)).map((e) => `${e.marker}:${e.change}`)).toEqual([
      "trigger:removed",
    ]);
    expect((await source.markerEvents("1", epoch)).map((e) => e.change)).toEqual([
      "added",
      "removed",
    ]);
  });

  it("stores snapshots and events under .observed", async () => {
    await writeFile(join(dir, "1-t.md"), file(""));
    await source.setMarker("1", "trigger");
    const snapshot = JSON.parse(await readFile(join(dir, ".observed", "1.json"), "utf8"));
    expect(snapshot.markers).toEqual(["trigger"]);
    const lines = (await readFile(join(dir, ".observed", "1.events.jsonl"), "utf8"))
      .trim()
      .split("\n");
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({
      marker: "trigger",
      change: "added",
      actor: "argonyx",
    });
  });

  it("triggerAppliedAt is the latest trigger added event, else the file's created_at", async () => {
    await writeFile(join(dir, "1-t.md"), file(""));
    expect((await source.getIssue("1"))?.triggerAppliedAt).toBe("2020-01-01T00:00:00Z");
    await sleep(15);
    await source.setMarker("1", "trigger");
    const first = (await source.markerEvents("1", epoch)).find((e) => e.marker === "trigger")?.at;
    expect((await source.getIssue("1"))?.triggerAppliedAt).toBe(first);
    await sleep(15);
    await source.clearMarker("1", "trigger");
    await sleep(15);
    await source.setMarker("1", "trigger");
    const latest = (await source.markerEvents("1", epoch))
      .filter((e) => e.marker === "trigger" && e.change === "added")
      .at(-1)?.at;
    expect(latest).not.toBe(first);
    expect((await source.getIssue("1"))?.triggerAppliedAt).toBe(latest);
  });
});
