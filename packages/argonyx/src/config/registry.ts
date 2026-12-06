import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import Type, { type TSchema } from "typebox";
import Value from "typebox/value";
import { parse, stringify } from "yaml";
import { isRecord } from "./shape.js";

/** A provider identity block: its kind plus provider-specific, non-secret settings. */
export type ProviderBlock = { kind: string } & Record<string, unknown>;

export interface ProjectRecord {
  project_id: string;
  name: string;
  alias: string;
  issue_source: ProviderBlock;
  code_host: ProviderBlock;
}

export interface ProjectPaths {
  path: string;
  provider_paths?: Record<string, string>;
}

const BlockSchema = Type.Object(
  { kind: Type.String({ minLength: 1 }) },
  { additionalProperties: true },
);
const RecordSchema = Type.Object(
  {
    project_id: Type.String({ minLength: 1 }),
    name: Type.String({ minLength: 1 }),
    alias: Type.String({ pattern: "^[a-z][a-z0-9]{1,7}$" }),
    issue_source: BlockSchema,
    code_host: BlockSchema,
  },
  { additionalProperties: true },
);
const PathsSchema = Type.Object(
  {
    projects: Type.Record(
      Type.String(),
      Type.Object(
        {
          path: Type.String({ minLength: 1 }),
          provider_paths: Type.Optional(Type.Record(Type.String(), Type.String())),
        },
        { additionalProperties: true },
      ),
    ),
  },
  { additionalProperties: true },
);

const CREDENTIAL_KEY = /token|secret|passw(or)?d|api[_-]?key|credential|private[_-]?key|auth/i;

/** Dotted paths of any key that looks like a credential or a reference to one (spec 08 D5). */
export function findCredentialKeys(value: unknown, at = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => findCredentialKeys(v, `${at}[${i}]`));
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const here = at === "" ? key : `${at}.${key}`;
    return [...(CREDENTIAL_KEY.test(key) ? [here] : []), ...findCredentialKeys(child, here)];
  });
}

/** Atomic: a temporary file in the same directory, then a rename. */
export async function writeFileAtomic(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(temp, text);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function schemaErrors(schema: TSchema, value: unknown, label: string): string[] {
  return [...Value.Errors(schema, value)].map((e) => {
    const at = e.instancePath.split("/").filter(Boolean).join(".");
    return `${label}${at === "" ? "" : `: ${at}`}: ${e.message}`;
  });
}

export const PROJECTS_FILE = "projects.yaml";

type DocResult = { doc: Record<string, unknown>; error?: undefined } | { error: string };

/** Invalid syntax or a wrong top-level shape is an expected outcome for a hand-edited file. */
async function readProjectsDoc(configRepo: string): Promise<DocResult> {
  const text = await readOptional(join(configRepo, PROJECTS_FILE));
  if (text === undefined || text.trim() === "") return { doc: { projects: [] } };
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (error) {
    return { error: `${PROJECTS_FILE}: invalid YAML (${(error as Error).message.split("\n")[0]})` };
  }
  if (doc === null || doc === undefined) return { doc: { projects: [] } };
  if (!isRecord(doc)) return { error: `${PROJECTS_FILE}: must be a mapping` };
  return { doc };
}

export interface ProjectList {
  projects: ProjectRecord[];
  errors: string[];
}

export async function readProjectList(configRepo: string): Promise<ProjectList> {
  const read = await readProjectsDoc(configRepo);
  if (read.error !== undefined) return { projects: [], errors: [read.error] };
  const raw = read.doc.projects ?? [];
  if (!Array.isArray(raw))
    return { projects: [], errors: [`${PROJECTS_FILE}: projects must be a list`] };
  const projects: ProjectRecord[] = [];
  const errors: string[] = [];
  raw.forEach((entry, i) => {
    const problems = [
      ...schemaErrors(RecordSchema, entry, `${PROJECTS_FILE}: projects[${i}]`),
      ...findCredentialKeys(entry).map(
        (k) => `${PROJECTS_FILE}: projects[${i}].${k}: credentials are never stored`,
      ),
    ];
    if (problems.length > 0) errors.push(...problems);
    else projects.push(entry as ProjectRecord);
  });
  return { projects, errors };
}

/** Appends a record, preserving every unknown key already in the file. Refuses a credential key. */
export async function appendProjectRecord(
  configRepo: string,
  record: ProjectRecord,
): Promise<void> {
  const problems = [
    ...schemaErrors(RecordSchema, record, "project record"),
    ...findCredentialKeys(record).map((k) => `${k}: credentials are never stored`),
  ];
  if (problems.length > 0) throw new Error(problems.join("; "));
  const read = await readProjectsDoc(configRepo);
  if (read.error !== undefined) throw new Error(read.error);
  const { doc } = read;
  const projects = Array.isArray(doc.projects) ? doc.projects : [];
  await writeFileAtomic(
    join(configRepo, PROJECTS_FILE),
    stringify({ ...doc, projects: [...projects, record] }),
  );
}

export interface PathsDoc {
  projects: Record<string, ProjectPaths>;
}

export type PathsResult = PathsDoc & { errors: string[] };

/** A malformed file is an error value: `projects` is empty and `errors` says why. */
export async function readPathsFile(file: string): Promise<PathsResult> {
  const text = await readOptional(file);
  if (text === undefined || text.trim() === "") return { projects: {}, errors: [] };
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (error) {
    return {
      projects: {},
      errors: [`paths.json: invalid JSON (${(error as Error).message.split("\n")[0]})`],
    };
  }
  const problems = schemaErrors(PathsSchema, doc, "paths.json");
  if (problems.length > 0) return { projects: {}, errors: problems };
  return { ...(doc as PathsDoc), errors: [] };
}

/** Sets one project's entry, preserving unknown keys at every level. */
export async function writeProjectPaths(
  file: string,
  projectId: string,
  entry: ProjectPaths,
): Promise<void> {
  const problems = findCredentialKeys(entry);
  if (problems.length > 0) throw new Error(`${problems.join(", ")}: credentials are never stored`);
  const { errors, ...doc } = await readPathsFile(file);
  if (errors.length > 0) throw new Error(errors.join("; "));
  const existing = doc.projects[projectId];
  const next = { ...doc, projects: { ...doc.projects, [projectId]: { ...existing, ...entry } } };
  await writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
}
