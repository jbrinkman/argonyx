import { runCodeHostContract } from "../../support/providers/code-host-contract.js";
import {
  createGithubCodeHostFixture,
  createGithubIssueSourceFixture,
} from "../../support/providers/github-fixture.js";
import { runIssueSourceContract } from "../../support/providers/issue-source-contract.js";

// The spec 05 suites, unchanged, run against the github provider over the stateful fake gh.
runIssueSourceContract("github provider (fake gh)", () => createGithubIssueSourceFixture());
runCodeHostContract("github provider (fake gh)", () => createGithubCodeHostFixture());
