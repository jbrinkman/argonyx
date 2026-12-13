import { Document, isMap, isSeq, parseDocument, type YAMLSeq } from "yaml";
import { MARKERS, type Marker } from "../types.js";

/**
 * The file provider's issue file format (see docs/providers/file.md): YAML front matter, a
 * Markdown body, and an optional trailing `## Comments` section. Parsing and serializing never
 * throw for bad input; a malformed file is reported as a typed problem.
 */

export const COMMENTS_HEADING = "## Comments";

export type FormatProblemKind =
  | "no_front_matter"
  | "bad_yaml"
  | "missing_title"
  | "invalid_state"
  | "invalid_marker";

export interface FormatProblem {
  kind: FormatProblemKind;
  message: string;
}

export interface FileComment {
  id: string;
  createdAt: string;
  author?: string;
  body: string;
}

/**
 * A parsed issue file. The known fields are plain mutable properties; the YAML document behind
 * them is private to this module, so unknown keys and YAML comments survive {@link serializeIssueFile}.
 */
export interface ParsedIssue {
  title: string;
  state: "open" | "closed";
  labels: string[];
  markers: Set<Marker>;
  type?: string;
  /** The issue's author from the optional `author` front matter key, when present. */
  author?: string;
  createdAt?: string;
  updatedAt?: string;
  body: string;
  comments: FileComment[];
  doc: Document;
}

export type ParseResult = { ok: true; issue: ParsedIssue } | { ok: false; problem: FormatProblem };

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const COMMENT_HEADER = /^### Comment (\S+) · (\S+)(?: · (.*))?$/;
/** Lines in comment text that would be read as structure; escaped with a leading backslash. */
const STRUCTURAL = /^(\\*)(### Comment \S+ · \S+(?: · .*)?|## Comments\s*)$/;

function escapeCommentText(text: string): string {
  return text
    .split("\n")
    .map((line) => (STRUCTURAL.test(line) ? `\\${line}` : line))
    .join("\n");
}

function unescapeCommentText(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const match = STRUCTURAL.exec(line);
      return match?.[1] ? line.slice(1) : line;
    })
    .join("\n");
}

/** A body line that would be read as the comments heading; escaped with a leading backslash. */
const BODY_STRUCTURAL = /^(\\*)(## Comments\s*)$/;

/** Applies `fn` to each line outside fenced code blocks, using the same fence rules as the scan. */
function mapOutsideFences(lines: readonly string[], fn: (line: string) => string): string[] {
  let fence: { char: string; length: number } | null = null;
  return lines.map((line) => {
    const match = FENCE.exec(line);
    if (fence) {
      if (
        match?.[1] !== undefined &&
        match[1][0] === fence.char &&
        match[1].length >= fence.length &&
        (match[2] ?? "").trim() === ""
      )
        fence = null;
      return line;
    }
    if (match?.[1] !== undefined) {
      fence = { char: match[1][0] ?? "`", length: match[1].length };
      return line;
    }
    return fn(line);
  });
}

function escapeBody(lines: readonly string[]): string[] {
  return mapOutsideFences(lines, (line) => (BODY_STRUCTURAL.test(line) ? `\\${line}` : line));
}

function unescapeBody(lines: readonly string[]): string[] {
  return mapOutsideFences(lines, (line) =>
    BODY_STRUCTURAL.exec(line)?.[1] ? line.slice(1) : line,
  );
}

function problem(kind: FormatProblemKind, message: string): ParseResult {
  return { ok: false, problem: { kind, message } };
}

function normalize(text: string): string {
  return (text.startsWith("\uFEFF") ? text.slice(1) : text).replaceAll("\r\n", "\n");
}

/** Splits `---` delimited front matter from the rest. Returns `null` when there is none. */
export function splitFrontMatter(text: string): { frontMatter: string; rest: string } | null {
  const normalized = normalize(text);
  if (!normalized.startsWith("---\n")) return null;
  const lines = normalized.slice(4).split("\n");
  const end = lines.indexOf("---");
  if (end === -1) return null;
  return {
    frontMatter: lines.slice(0, end).join("\n"),
    rest: lines.slice(end + 1).join("\n"),
  };
}

interface FenceScan {
  /** Index of the last `## Comments` line outside a fenced code block, or -1. */
  heading: number;
  /** The fence still open at the end, if any. */
  openFence: string | null;
}

function scanFences(lines: readonly string[]): FenceScan {
  let found = -1;
  let fence: { char: string; length: number } | null = null;
  for (const [index, line] of lines.entries()) {
    const match = FENCE.exec(line);
    if (fence) {
      if (
        match?.[1] !== undefined &&
        match[1][0] === fence.char &&
        match[1].length >= fence.length &&
        (match[2] ?? "").trim() === ""
      )
        fence = null;
      continue;
    }
    if (match?.[1] !== undefined) {
      fence = { char: match[1][0] ?? "`", length: match[1].length };
      continue;
    }
    if (line.trimEnd() === COMMENTS_HEADING) found = index;
  }
  return { heading: found, openFence: fence ? fence.char.repeat(fence.length) : null };
}

function trimBlock(text: string): string {
  return text.replace(/^\n+/, "").replace(/\s+$/, "");
}

function parseComments(lines: readonly string[]): FileComment[] {
  const comments: FileComment[] = [];
  let current: { header: RegExpExecArray; lines: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    const author = current.header[3]?.trim();
    comments.push({
      id: current.header[1] ?? "",
      createdAt: current.header[2] ?? "",
      ...(author ? { author } : {}),
      body: unescapeCommentText(trimBlock(current.lines.join("\n"))),
    });
  };
  for (const line of lines) {
    const header = COMMENT_HEADER.exec(line);
    if (header) {
      flush();
      current = { header, lines: [] };
    } else current?.lines.push(line);
  }
  flush();
  return comments;
}

export function parseIssueFile(text: string): ParseResult {
  const split = splitFrontMatter(text);
  if (!split) return problem("no_front_matter", "missing or unterminated front matter");

  const doc = parseDocument(split.frontMatter);
  if (doc.errors.length > 0)
    return problem("bad_yaml", `front matter is not valid YAML: ${doc.errors[0]?.message ?? ""}`);
  if (!isMap(doc.contents)) return problem("bad_yaml", "front matter is not a mapping");

  const fields = doc.toJS() as Record<string, unknown>;
  const title = fields.title;
  if (typeof title !== "string" || title.trim() === "")
    return problem("missing_title", "front matter lacks a title");

  const state = fields.state ?? "open";
  if (state !== "open" && state !== "closed")
    return problem("invalid_state", `state must be open or closed, got ${JSON.stringify(state)}`);

  const markers = new Set<Marker>();
  const rawMarkers = fields.markers ?? [];
  if (!Array.isArray(rawMarkers))
    return problem("invalid_marker", "markers must be a list of marker names");
  for (const value of rawMarkers) {
    if (typeof value !== "string" || !(MARKERS as readonly string[]).includes(value))
      return problem("invalid_marker", `unknown marker ${JSON.stringify(value)}`);
    markers.add(value as Marker);
  }

  const lines = split.rest.split("\n");
  const headingAt = scanFences(lines).heading;
  const bodyLines = unescapeBody(headingAt === -1 ? lines : lines.slice(0, headingAt));
  const issue: ParsedIssue = {
    title,
    state,
    labels: Array.isArray(fields.labels)
      ? fields.labels.filter((l) => l !== null && typeof l !== "object").map(String)
      : [],
    markers,
    body: trimBlock(bodyLines.join("\n")),
    comments: headingAt === -1 ? [] : parseComments(lines.slice(headingAt + 1)),
    doc,
  };
  if (typeof fields.type === "string") issue.type = fields.type;
  if (typeof fields.author === "string" && fields.author.trim() !== "")
    issue.author = fields.author.trim();
  if (fields.created_at != null) issue.createdAt = String(fields.created_at);
  if (fields.updated_at != null) issue.updatedAt = String(fields.updated_at);
  return { ok: true, issue };
}

function flowSeq(doc: Document, values: readonly string[]): YAMLSeq {
  const seq = doc.createNode(values) as YAMLSeq;
  seq.flow = true;
  return seq;
}

/** Writes `value` into the document only when it differs, keeping the node's style and comments. */
function sync(doc: Document, key: string, value: unknown): void {
  const current: unknown = doc.toJS()[key];
  if (JSON.stringify(current) === JSON.stringify(value)) return;
  const node = doc.get(key, true);
  if (Array.isArray(value) && isSeq(node)) node.items = doc.createNode(value).items;
  else if (Array.isArray(value)) doc.set(key, flowSeq(doc, value as string[]));
  else doc.set(key, value);
}

export function serializeIssueFile(issue: ParsedIssue): string {
  const { doc } = issue;
  sync(doc, "title", issue.title);
  if (issue.state !== "open" || doc.has("state")) sync(doc, "state", issue.state);
  if (issue.labels.length > 0 || doc.has("labels")) sync(doc, "labels", issue.labels);
  const markers = MARKERS.filter((m) => issue.markers.has(m));
  const current = new Set(((doc.toJS().markers as unknown[] | undefined) ?? []) as string[]);
  const same = current.size === markers.length && markers.every((m) => current.has(m));
  if (!same) sync(doc, "markers", markers);
  if (issue.createdAt !== undefined) sync(doc, "created_at", issue.createdAt);
  if (issue.updatedAt !== undefined) sync(doc, "updated_at", issue.updatedAt);

  const frontMatter = doc.toString({ lineWidth: 0, flowCollectionPadding: false });
  let out = `---\n${frontMatter.endsWith("\n") ? frontMatter : `${frontMatter}\n`}---\n`;
  let body = issue.body;
  if (issue.comments.length > 0) {
    // An unterminated fence in the body would swallow the comments heading on the next read.
    const open = scanFences(body.split("\n")).openFence;
    if (open) body += `\n${open}`;
  }
  if (body !== "") out += `${escapeBody(body.split("\n")).join("\n")}\n`;
  if (issue.comments.length > 0) {
    out += `\n${COMMENTS_HEADING}\n\n`;
    out += issue.comments
      .map(
        (c) =>
          `### Comment ${c.id} · ${c.createdAt}${c.author ? ` · ${c.author}` : ""}\n${escapeCommentText(c.body)}\n`,
      )
      .join("\n");
  }
  return out;
}

export interface NewIssueFields {
  title: string;
  body: string;
  labels?: readonly string[];
  now: string;
}

/** A new open issue with no markers and no comments. */
export function newIssueFile(fields: NewIssueFields): ParsedIssue {
  const doc = new Document({});
  doc.set("title", fields.title);
  doc.set("state", "open");
  doc.set("labels", flowSeq(doc, fields.labels ?? []));
  doc.set("markers", flowSeq(doc, []));
  doc.set("created_at", fields.now);
  doc.set("updated_at", fields.now);
  return {
    title: fields.title,
    state: "open",
    labels: [...(fields.labels ?? [])],
    markers: new Set(),
    createdAt: fields.now,
    updatedAt: fields.now,
    body: fields.body.replace(/^\n+/, "").replace(/\s+$/, ""),
    comments: [],
    doc,
  };
}

/** Lowercase kebab-case slug of a title, for the file name only. */
export function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return slug === "" ? "issue" : slug;
}
