import { FakeGit } from "../support/fake-git.js";
import { gitContract } from "../support/git-contract.js";

gitContract("FakeGit", () => new FakeGit());
