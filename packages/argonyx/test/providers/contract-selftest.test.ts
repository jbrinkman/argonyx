import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { codeHostCases, runCodeHostContract } from "../support/providers/code-host-contract.js";
import {
  issueSourceCases,
  runIssueSourceContract,
} from "../support/providers/issue-source-contract.js";
import {
  type CodeHostFlaw,
  createMemoryCodeHostFixture,
  createMemoryIssueSourceFixture,
  type IssueSourceFlaw,
} from "../support/providers/memory-fixture.js";

// The correct fixture passes both suites (spec 05 R7).
runIssueSourceContract("memory fixture", async () => createMemoryIssueSourceFixture());
runCodeHostContract("memory fixture", async () => createMemoryCodeHostFixture());

async function failingCases<F>(
  cases: Array<{ name: string; run(fx: F): Promise<void> }>,
  make: () => F,
): Promise<string[]> {
  const failed: string[] = [];
  for (const c of cases) {
    try {
      await c.run(make());
    } catch {
      failed.push(c.name);
    }
  }
  return failed;
}

const issueBroken: Array<[IssueSourceFlaw, string]> = [
  ["setMarkerNotIdempotent", "setMarker adds the marker and is idempotent"],
  [
    "listAdmittableIncludesClosed",
    "listAdmittable excludes closed issues and open issues with neither marker",
  ],
  [
    "listAdmittableIncludesPlain",
    "listAdmittable excludes closed issues and open issues with neither marker",
  ],
  ["getIssueThrowsWhenMissing", "getIssue returns null for an unknown key"],
  [
    "getIssueStatesMissingAsClosed",
    "getIssueStates returns open, closed, and missing for a mix in one call",
  ],
  ["clearMarkerClearsAll", "setMarker and clearMarker are independent across markers"],
  ["findCommentReturnsLast", "findComment finds by substring and returns the first match"],
  ["findCommentNeverNull", "findComment returns null when absent"],
  [
    "updateBodyClearsMarkers",
    "updateBody replaces the body with a later updatedAt, leaving markers, labels, and comments",
  ],
  ["updateBodyTouchesWhenSame", "updateBody with the same body twice is a no-op"],
  [
    "updateBodyKeepsUpdatedAt",
    "updateBody replaces the body with a later updatedAt, leaving markers, labels, and comments",
  ],
  [
    "createIssueAddsTrigger",
    "createIssue returns a key whose issue has the title, body, and labels and no marker",
  ],
  ["commentsReversed", "getIssue returns comments in order"],
  ["markerEventsIgnoreSince", "markerEvents honors since"],
  ["markerEventsNewestFirst", "markerEvents reports a human-made add and remove in order with at"],
  [
    "failNextSticky",
    "failNext('transient') makes an operation throw a transient ProviderError and the next call succeeds",
  ],
  ["missingIssueSilent", "operations on a missing issue throw not_found"],
  [
    "preflightAlwaysOk",
    "preflight returns { ok: false, reason } when the provider is unauthorized",
  ],
  ["postCommentNotStored", "postComment returns the comment and it appears in getIssue"],
];

const hostBroken: Array<[CodeHostFlaw, string]> = [
  [
    "findPullRequestAlwaysNull",
    "openPullRequest returns a pull request whose branch matches and findPullRequest then returns it",
  ],
  ["duplicatePullRequestAllowed", "opening a second PR for the same branch throws invalid"],
  ["closingReferenceWithoutKey", "closingReference is non-empty and contains the issue key"],
  ["defaultBranchEmpty", "defaultBranch returns a non-empty name"],
  [
    "branchMismatch",
    "openPullRequest returns a pull request whose branch matches and findPullRequest then returns it",
  ],
  [
    "preflightAlwaysOk",
    "preflight returns { ok: false, reason } when the provider is unauthorized",
  ],
  [
    "failNextSticky",
    "failNext('transient') makes an operation throw a transient ProviderError and the next call succeeds",
  ],
];

describe("contract suites reject broken IssueSource variants (spec 05 R7)", () => {
  it.each(issueBroken)("%s fails the named case", async (flaw, caseName) => {
    const failed = await failingCases(issueSourceCases(), () =>
      createMemoryIssueSourceFixture([flaw]),
    );
    expect(failed).toContain(caseName);
  });

  it("the correct fixture fails no case", async () => {
    expect(await failingCases(issueSourceCases(), () => createMemoryIssueSourceFixture())).toEqual(
      [],
    );
  });
});

describe("contract suites reject broken CodeHost variants (spec 05 R7)", () => {
  it.each(hostBroken)("%s fails the named case", async (flaw, caseName) => {
    const failed = await failingCases(codeHostCases(), () => createMemoryCodeHostFixture([flaw]));
    expect(failed).toContain(caseName);
  });

  it("the correct fixture fails no case", async () => {
    expect(await failingCases(codeHostCases(), () => createMemoryCodeHostFixture())).toEqual([]);
  });
});

describe("contract suite coverage (spec 05 R5, R6)", () => {
  it("every IssueSource case named in the design exists", () => {
    const names = issueSourceCases().map((c) => c.name);
    for (const part of [
      "preflight returns ok",
      "preflight returns { ok: false",
      "listAdmittable returns an open trigger issue and an open needs-human",
      "listAdmittable excludes closed",
      "getIssue returns title, body, state, markers, and attributes",
      "getIssue returns comments in order",
      "getIssue returns the author of the issue",
      "getIssue leaves the author unset",
      "getIssue returns null",
      "getIssueStates returns open, closed, and missing",
      "setMarker adds the marker and is idempotent",
      "clearMarker removes the marker and is idempotent",
      "independent",
      "postComment returns the comment",
      "findComment finds by substring",
      "findComment returns null",
      "updateBody replaces the body",
      "updateBody with the same body twice",
      "createIssue returns a key",
      "updatedAt moves forward",
      "markerEvents reports",
      "markerEvents honors since",
      "failNext('transient')",
      "operations on a missing issue throw not_found",
    ])
      expect(
        names.some((n) => n.includes(part)),
        part,
      ).toBe(true);
  });

  it("every CodeHost case named in the design exists", () => {
    const names = codeHostCases().map((c) => c.name);
    for (const part of [
      "defaultBranch returns a non-empty name",
      "findPullRequest is null before open",
      "openPullRequest returns a pull request",
      "second PR for the same branch throws invalid",
      "closingReference is non-empty",
      "requiresPush is a boolean",
      "preflight returns ok",
    ])
      expect(
        names.some((n) => n.includes(part)),
        part,
      ).toBe(true);
  });

  it("the suites import no concrete provider", () => {
    for (const f of ["issue-source-contract.ts", "code-host-contract.ts"]) {
      const text = readFileSync(new URL(`../support/providers/${f}`, import.meta.url), "utf8");
      expect(text).not.toMatch(/memory-fixture|providers\/(file|gh)/);
    }
  });

  it("the fixture file states that it is a test fixture and not an implementation", () => {
    const text = readFileSync(
      new URL("../support/providers/memory-fixture.ts", import.meta.url),
      "utf8",
    );
    expect(text).toMatch(/TEST FIXTURE ONLY/);
    expect(text).toMatch(/not an implementation/);
  });
});
