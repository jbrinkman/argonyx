import { runCodeHostContract } from "../../support/providers/code-host-contract.js";
import {
  createFileIssueSourceFixture,
  createLocalCodeHostFixture,
} from "../../support/providers/file-fixture.js";
import { runIssueSourceContract } from "../../support/providers/issue-source-contract.js";

// The spec 05 suites, unchanged, run against the second implementation.
runIssueSourceContract("file provider", () => createFileIssueSourceFixture());
runCodeHostContract("local provider", () => createLocalCodeHostFixture());
