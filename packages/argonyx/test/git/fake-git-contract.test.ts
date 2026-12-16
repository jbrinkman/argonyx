import { FakeGit } from "../support/fake-git.js";
import { gitContract } from "../support/git-contract.js";

gitContract(
  "FakeGit",
  () => new FakeGit(),
  {
    attachOrigin: (git, root) => {
      (git as FakeGit).repoAt(root).addRemote("origin", "file:///origin.git", []);
    },
    breakOrigin: (git, root) => {
      (git as FakeGit).repoAt(root).setReachable("origin", false);
    },
  },
  {
    dropUnreachable: (git) => {
      (git as FakeGit).discardUnpinnedTrees();
    },
  },
);
