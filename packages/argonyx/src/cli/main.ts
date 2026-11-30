import { readFileSync } from "node:fs";
import { Command } from "commander";
import { registerExport } from "./export.js";
import { registerValidate } from "./validate.js";

export function packageVersion(): string {
  const url = new URL("../../package.json", import.meta.url);
  const pkg = JSON.parse(readFileSync(url, "utf8")) as { version: string };
  return pkg.version;
}

export function buildProgram(
  write: (line: string) => void = console.log,
  options: { builtInDir?: string } = {},
): Command {
  const program = new Command("argonyx").description("Argonyx workflow runner");
  program
    .command("version")
    .description("print the Argonyx version")
    .action(() => {
      write(packageVersion());
    });
  registerExport(program, { write });
  registerValidate(program, {
    write,
    ...(options.builtInDir ? { builtInDir: options.builtInDir } : {}),
  });
  return program;
}

export async function main(argv: string[]): Promise<void> {
  await buildProgram().parseAsync(argv);
}
