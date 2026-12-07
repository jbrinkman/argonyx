import { runCodeHostContract } from "../../test/support/providers/code-host-contract.js";
import { runIssueSourceContract } from "../../test/support/providers/issue-source-contract.js";
import {
  createGithubCodeHostFixture,
  createGithubIssueSourceFixture,
} from "../support/github-fixture.js";

// The spec 05 suites, unchanged, run against the github provider over the stateful fake gh.
runIssueSourceContract("github provider (fake gh)", () => createGithubIssueSourceFixture());
runCodeHostContract("github provider (fake gh)", () => createGithubCodeHostFixture());
