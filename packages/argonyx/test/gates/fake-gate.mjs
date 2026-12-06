// A cross-platform stand-in for a project's gate command. Usage: node fake-gate.mjs <mode> [arg]
import { mkdirSync, writeFileSync } from "node:fs";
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
  case "append":
    writeFileSync(arg, "x\n", { flag: "a" });
    break;
  case "noisy":
    console.log("y".repeat(Number(arg)));
    break;
}
