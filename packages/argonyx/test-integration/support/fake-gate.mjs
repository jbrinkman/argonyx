// A cross-platform stand-in for a project's gate command. Usage: node fake-gate.mjs <mode> [arg]
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";

const [mode, arg] = process.argv.slice(2);
const write = (path, text) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
switch (mode) {
  case "ok":
    console.log("all good");
    break;
  case "fail":
    console.log(arg ?? "boom");
    process.exit(3);
    break;
  case "write":
    write(arg, "changed\n");
    break;
  case "sleep":
    setInterval(() => {}, 1000);
    break;
  case "env":
    console.log(`HOME=${process.env.HOME ?? ""}`);
    console.log(`MARKER=${process.env.ARGONYX_TEST_MARKER ?? ""}`);
    console.log(`CI=${process.env.CI ?? ""}`);
    break;
  case "bg":
    // Leaves a background process holding stdout, like `server & sleep 1; curl ...`.
    spawn(process.execPath, ["-e", "setTimeout(() => {}, 8000)"], {
      // Not the gate's directory: on Windows a process there would block the repo's cleanup.
      cwd: tmpdir(),
      stdio: "inherit",
      detached: true,
    }).unref();
    console.log("started");
    break;
  case "stubborn": {
    // A descendant in the gate's own process group that ignores SIGTERM, then the gate hangs.
    const child = spawn(
      process.execPath,
      ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
      { stdio: "inherit" },
    );
    writeFileSync(arg, String(child.pid));
    setInterval(() => {}, 1000);
    break;
  }
  case "append":
    writeFileSync(arg, "x\n", { flag: "a" });
    break;
  case "noisy":
    console.log("y".repeat(Number(arg)));
    break;
}
