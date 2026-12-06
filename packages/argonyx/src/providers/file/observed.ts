import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { MARKERS, type Marker, type MarkerEvent } from "../types.js";
import { errorCode, writeFileAtomic } from "./atomic.js";

interface Snapshot {
  markers: Marker[];
  state: "open" | "closed";
}

/**
 * Derives marker events by observation. A person editing an issue file leaves no history, so
 * each read or write compares the current markers with a snapshot and appends the differences.
 * Callers serialize access per issue key.
 */
export class Observer {
  private readonly root: string;
  private readonly now: () => Date;

  constructor(dir: string, now: () => Date = () => new Date()) {
    this.root = join(dir, ".observed");
    this.now = now;
  }

  private snapshotPath(key: string): string {
    return join(this.root, `${key}.json`);
  }

  private eventsPath(key: string): string {
    return join(this.root, `${key}.events.jsonl`);
  }

  private async readSnapshot(key: string): Promise<Snapshot | null> {
    try {
      const raw = JSON.parse(await readFile(this.snapshotPath(key), "utf8")) as Partial<Snapshot>;
      if (!Array.isArray(raw.markers)) return null;
      return {
        markers: raw.markers.filter((m): m is Marker => (MARKERS as readonly string[]).includes(m)),
        state: raw.state === "closed" ? "closed" : "open",
      };
    } catch (error) {
      if (errorCode(error) === "ENOENT" || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  /** Records the differences from the last snapshot as events, then rewrites the snapshot. */
  async observe(
    key: string,
    current: { markers: ReadonlySet<Marker>; state: "open" | "closed" },
    actor?: string,
  ): Promise<void> {
    const snapshot = await this.readSnapshot(key);
    const previous = new Set(snapshot?.markers ?? []);
    const at = this.now().toISOString();
    const events: MarkerEvent[] = [];
    for (const marker of MARKERS) {
      const was = previous.has(marker);
      const is = current.markers.has(marker);
      if (was === is) continue;
      events.push({ marker, change: is ? "added" : "removed", at, ...(actor ? { actor } : {}) });
    }
    const next = MARKERS.filter((m) => current.markers.has(m));
    if (events.length === 0 && snapshot?.state === current.state) return;
    await mkdir(this.root, { recursive: true });
    if (events.length > 0)
      await appendFile(
        this.eventsPath(key),
        events.map((e) => `${JSON.stringify(e)}\n`).join(""),
        "utf8",
      );
    await writeFileAtomic(
      this.snapshotPath(key),
      `${JSON.stringify({ markers: next, state: current.state })}\n`,
    );
  }

  /** Every recorded event, oldest first. */
  async events(key: string): Promise<MarkerEvent[]> {
    let text: string;
    try {
      text = await readFile(this.eventsPath(key), "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }
    const events: MarkerEvent[] = [];
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      try {
        events.push(JSON.parse(line) as MarkerEvent);
      } catch {
        // A torn line from a crash is ignored.
      }
    }
    return events;
  }
}
