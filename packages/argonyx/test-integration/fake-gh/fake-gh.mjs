// A stateful stand-in for the `gh` CLI, for tests only. It implements exactly the commands and
// GraphQL operations the github provider issues, against a JSON state file named by
// FAKE_GH_STATE. FAKE_GH_FAIL="<kind>:<count>[:<id>]" makes the first <count> calls fail with a message
// the provider classifies as <kind>. Anything else exits 2 with a clear error.
import { readFileSync, writeFileSync } from "node:fs";

const statePath = process.env.FAKE_GH_STATE;
if (!statePath) die(2, "fake-gh: FAKE_GH_STATE is not set");
const args = process.argv.slice(2);

function die(code, message) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

const state = JSON.parse(readFileSync(statePath, "utf8"));
let dirty = false;
const save = () => {
  dirty = true;
};
function flush() {
  if (dirty) writeFileSync(statePath, JSON.stringify(state, null, 2));
}
const now = () => new Date().toISOString();

// ---- failure injection -------------------------------------------------------------------
const FAILURES = {
  transient: "gh: Bad Gateway (HTTP 502)",
  rate_limited: "gh: API rate limit exceeded (HTTP 403)\nRetry-After: 30",
  unauthorized: "To get started with GitHub CLI, please run:  gh auth login",
  unavailable: "GraphQL: Could not resolve to a Repository with the name 'o/r'.",
  not_found: "GraphQL: Could not resolve to an Issue with the number of 1.",
};
if (process.env.FAKE_GH_FAIL) {
  // "<kind>:<count>[:<arming id>]". The counter is keyed by the whole value, so arming again
  // with a new id starts a fresh count without touching the state file first.
  const [kind, countText] = process.env.FAKE_GH_FAIL.split(":");
  const count = Number(countText ?? "1");
  const message = FAILURES[kind];
  if (message === undefined) die(2, `fake-gh: unknown failure kind ${kind}`);
  state.failureCalls = state.failureCalls ?? {};
  const used = state.failureCalls[process.env.FAKE_GH_FAIL] ?? 0;
  if (used < count) {
    state.failureCalls[process.env.FAKE_GH_FAIL] = used + 1;
    writeFileSync(statePath, JSON.stringify(state, null, 2));
    die(1, message);
  }
}

// ---- argument helpers --------------------------------------------------------------------
function flagValues(name) {
  const values = [];
  for (let i = 0; i < args.length; i++) if (args[i] === name) values.push(args[i + 1] ?? "");
  return values;
}
const flag = (name) => flagValues(name)[0];
const has = (name) => args.includes(name);
const slug = `${state.owner}/${state.repo}`;

function requireRepo(value) {
  if (value !== slug)
    die(1, `GraphQL: Could not resolve to a Repository with the name '${value}'.`);
}
function missingIssue(n) {
  return `GraphQL: Could not resolve to an Issue with the number of ${n}.`;
}
function issueOr404(n) {
  const issue = state.issues[String(n)];
  if (!issue) die(1, "gh: Not Found (HTTP 404)");
  return issue;
}
function touch(issue) {
  issue.updatedAt = now();
}
function labelNodes(issue) {
  return { nodes: issue.labels.map((name) => ({ name })) };
}
function restComment(c) {
  return {
    id: c.id,
    body: c.body,
    created_at: c.createdAt,
    user: c.author ? { login: c.author } : null,
  };
}
function out(value) {
  process.stdout.write(typeof value === "string" ? value : `${JSON.stringify(value)}\n`);
}
const PAGE = state.pageSize ?? 100;
function paged(list, after, size) {
  const start = after ? Number(after) : 0;
  const slice = list.slice(start, start + size);
  const end = start + slice.length;
  return {
    nodes: slice,
    pageInfo: { hasNextPage: end < list.length, endCursor: end < list.length ? String(end) : null },
  };
}

// ---- gh subcommands ----------------------------------------------------------------------
function repoView() {
  requireRepo(args[2]);
  const fields = (flag("--json") ?? "").split(",");
  const all = {
    name: state.repo,
    defaultBranchRef: { name: state.defaultBranch },
    viewerPermission: state.viewerPermission,
  };
  const picked = Object.fromEntries(fields.map((f) => [f, all[f]]));
  const jq = flag("--jq");
  if (jq === ".defaultBranchRef.name") return out(`${state.defaultBranch}\n`);
  if (jq !== undefined) die(2, `fake-gh: unsupported --jq ${jq}`);
  out(picked);
}

function labelCreate() {
  requireRepo(flag("--repo"));
  const name = args[2];
  state.labels[name] = { color: flag("--color"), description: flag("--description") };
  save();
}

function issueEdit() {
  requireRepo(flag("--repo"));
  const n = args[2];
  const issue = state.issues[n];
  if (!issue) die(1, missingIssue(n));
  for (const name of flagValues("--add-label")) {
    if (!state.labels[name]) die(1, `could not add label: '${name}' not found`);
  }
  for (const name of flagValues("--remove-label")) {
    if (!state.labels[name]) die(1, `could not remove label: '${name}' not found`);
  }
  for (const name of flagValues("--add-label")) {
    if (!issue.labels.includes(name)) {
      issue.labels.push(name);
      issue.timeline.push({
        type: "LabeledEvent",
        label: name,
        createdAt: now(),
        actor: "argonyx-bot",
      });
      touch(issue);
    }
  }
  for (const name of flagValues("--remove-label")) {
    if (issue.labels.includes(name)) {
      issue.labels = issue.labels.filter((l) => l !== name);
      issue.timeline.push({
        type: "UnlabeledEvent",
        label: name,
        createdAt: now(),
        actor: "argonyx-bot",
      });
      touch(issue);
    }
  }
  if (flag("--body-file") === "-") {
    issue.body = readStdin();
    touch(issue);
  }
  save();
}

function prList() {
  requireRepo(flag("--repo"));
  const head = flag("--head");
  const prs = state.prs
    .filter((p) => p.headRefName === head)
    .sort((a, b) => b.number - a.number)
    .slice(0, Number(flag("--limit") ?? "30"))
    .map((p) => ({ number: p.number, url: p.url, state: p.state, headRefName: p.headRefName }));
  out(prs);
}

function prCreate() {
  requireRepo(flag("--repo"));
  const head = flag("--head");
  if (!state.branches.includes(head))
    die(1, `pull request create failed: Head sha can't be blank (branch ${head} is not pushed)`);
  if (!state.branches.includes(flag("--base")))
    die(1, "pull request create failed: base branch not found");
  if (state.prs.some((p) => p.headRefName === head && p.state === "OPEN"))
    die(1, `a pull request for branch "${head}" already exists`);
  readStdin();
  const number = state.nextNumber++;
  const url = `https://github.com/${slug}/pull/${number}`;
  state.prs.push({
    number,
    url,
    state: "OPEN",
    headRefName: head,
    base: flag("--base"),
    title: flag("--title"),
  });
  save();
  out(`${url}\n`);
}

// ---- gh api (REST) -----------------------------------------------------------------------
function api() {
  const path = args.find(
    (a, i) => i > 0 && !a.startsWith("-") && (a.startsWith("repos/") || a === "graphql"),
  );
  if (path === "graphql") return graphqlCall();
  const method = (flag("-X") ?? "GET").toUpperCase();
  const comments = new RegExp(`^repos/${slug}/issues/(\\d+)/comments$`).exec(path ?? "");
  if (comments && method === "POST") {
    const issue = issueOr404(comments[1]);
    const comment = {
      id: state.nextCommentId++,
      body: readStdin(),
      createdAt: now(),
      author: "argonyx-bot",
    };
    issue.comments.push(comment);
    touch(issue);
    save();
    return out(restComment(comment));
  }
  if (comments && method === "GET" && has("--paginate")) {
    const issue = issueOr404(comments[1]);
    if (flag("--jq") !== ".[]") die(2, `fake-gh: unsupported --jq ${flag("--jq")}`);
    return out(issue.comments.map((c) => `${JSON.stringify(restComment(c))}\n`).join(""));
  }
  if (path === `repos/${slug}/issues` && method === "POST") {
    const fields = Object.fromEntries(
      args.flatMap((a, i) =>
        (args[i - 1] === "-f" || args[i - 1] === "-F") && !a.startsWith("labels[]")
          ? [a.split(/=(.*)/s).slice(0, 2)]
          : [],
      ),
    );
    const body = fields.body === "@-" ? readStdin() : (fields.body ?? "");
    const labels = args
      .filter((a) => a.startsWith("labels[]="))
      .map((a) => a.slice("labels[]=".length));
    const number = state.nextNumber++;
    const at = now();
    for (const name of labels)
      state.labels[name] = state.labels[name] ?? { color: "ededed", description: "" };
    state.issues[String(number)] = {
      number,
      title: fields.title ?? "",
      body,
      state: "OPEN",
      createdAt: at,
      updatedAt: at,
      labels,
      comments: [],
      timeline: [],
    };
    save();
    return out({ number });
  }
  die(2, `fake-gh: unsupported api call: ${args.join(" ")}`);
}

// ---- gh api graphql ----------------------------------------------------------------------
function variables() {
  const vars = {};
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === "-f" || args[i] === "-F") && !(args[i + 1] ?? "").startsWith("query=")) {
      const [name, ...rest] = (args[i + 1] ?? "").split("=");
      const value = rest.join("=");
      vars[name] =
        args[i] === "-F" && /^-?\d+$/.test(value)
          ? Number(value)
          : args[i] === "-F" && (value === "true" || value === "false")
            ? value === "true"
            : value;
    }
  }
  return vars;
}

function graphqlFail(data, errors) {
  process.stdout.write(`${JSON.stringify({ data, errors })}\n`);
  die(1, `gh: ${errors[0].message}`);
}

function graphqlCall() {
  const query = (args.find((a) => a.startsWith("query=")) ?? "").slice("query=".length);
  const operation = /^\s*query\s+(\w+)/.exec(query)?.[1];
  const vars = variables();
  if (`${vars.owner}/${vars.repo}` !== slug) {
    const message = `Could not resolve to a Repository with the name '${vars.owner}/${vars.repo}'.`;
    return graphqlFail({ repository: null }, [
      { type: "NOT_FOUND", path: ["repository"], message },
    ]);
  }
  const wrap = (repository) => out({ data: { repository } });
  if (operation === "ListAdmittable") {
    const open = Object.values(state.issues)
      .filter((i) => i.state === "OPEN")
      .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
    const connection = (label, after) => {
      const matching = open.filter((i) => i.labels.includes(label));
      const page = paged(matching, after, PAGE);
      page.nodes = page.nodes.map((i) => ({
        number: i.number,
        title: i.title,
        updatedAt: i.updatedAt,
        labels: labelNodes(i),
      }));
      return page;
    };
    const repository = {};
    if (vars.wantTriggered) repository.triggered = connection(vars.trigger, vars.afterTriggered);
    if (vars.wantNeedsHuman)
      repository.needsHuman = connection(vars.needsHuman, vars.afterNeedsHuman);
    return wrap(repository);
  }
  if (operation === "GetIssue") {
    const issue = state.issues[String(vars.n)];
    if (!issue)
      return graphqlFail({ repository: { issue: null } }, [
        { type: "NOT_FOUND", path: ["repository", "issue"], message: missingIssue(vars.n) },
      ]);
    const comments = paged(issue.comments, vars.after, PAGE);
    comments.nodes = comments.nodes.map((c) => ({
      databaseId: c.id,
      body: c.body,
      createdAt: c.createdAt,
      author: c.author ? { login: c.author } : null,
    }));
    const labeled = issue.timeline.filter((e) => e.type === "LabeledEvent").slice(-50);
    return wrap({
      issue: {
        number: issue.number,
        title: issue.title,
        body: issue.body,
        author: issue.author ? { login: issue.author } : null,
        state: issue.state,
        createdAt: issue.createdAt,
        updatedAt: issue.updatedAt,
        labels: labelNodes(issue),
        comments,
        timelineItems: {
          nodes: labeled.map((e) => ({ createdAt: e.createdAt, label: { name: e.label } })),
        },
      },
    });
  }
  if (operation === "IssueStates") {
    const repository = {};
    const errors = [];
    for (const m of query.matchAll(/i(\d+): issue\(number: (\d+)\)/g)) {
      const issue = state.issues[m[2]];
      repository[`i${m[1]}`] = issue ? { state: issue.state } : null;
      if (!issue)
        errors.push({
          type: "NOT_FOUND",
          path: ["repository", `i${m[1]}`],
          message: missingIssue(m[2]),
        });
    }
    return errors.length > 0 ? graphqlFail(repository && { repository }, errors) : wrap(repository);
  }
  if (operation === "MarkerTimeline") {
    const issue = state.issues[String(vars.n)];
    if (!issue)
      return graphqlFail({ repository: { issue: null } }, [
        { type: "NOT_FOUND", path: ["repository", "issue"], message: missingIssue(vars.n) },
      ]);
    const page = paged(issue.timeline, vars.after, PAGE);
    page.nodes = page.nodes.map((e) => ({
      __typename: e.type,
      createdAt: e.createdAt,
      actor: e.actor ? { login: e.actor } : null,
      label: { name: e.label },
    }));
    return wrap({ issue: { timelineItems: page } });
  }
  die(2, `fake-gh: unsupported GraphQL operation ${operation}`);
}

// ---- dispatch ----------------------------------------------------------------------------
const command = `${args[0]} ${args[1]}`;
const handlers = {
  "repo view": repoView,
  "label create": labelCreate,
  "issue edit": issueEdit,
  "pr list": prList,
  "pr create": prCreate,
};
if (args[0] === "api") api();
else if (handlers[command]) handlers[command]();
else die(2, `fake-gh: unsupported command: ${args.slice(0, 2).join(" ")}`);
flush();
