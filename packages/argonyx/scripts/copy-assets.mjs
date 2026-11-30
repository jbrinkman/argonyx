// tsc does not copy non-TypeScript files. The SQL migrations are read at runtime from dist.
import { cpSync } from "node:fs";

const root = new URL("../", import.meta.url);
cpSync(new URL("src/db/migrations/", root), new URL("dist/db/migrations/", root), {
  recursive: true,
});
