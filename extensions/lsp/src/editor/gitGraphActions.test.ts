import * as assert from "node:assert";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import * as act from "./gitGraphActions";
import { pullRequestUrl, refNameProblem } from "./gitGraphActions";

const scratch = mkdtempSync(join(tmpdir(), "poly-git-actions-"));
after(() => {
  // git writes its objects read-only, and on Windows rmSync refuses to delete a
  // read-only file.
  for (const entry of readdirSync(scratch, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) chmodSync(join(entry.parentPath, entry.name), 0o666);
  }
  rmSync(scratch, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/**
 * A remote and a clone of it, both fresh: `main`, a `topic` that forked from it,
 * and a branch and a tag at `topic` for each of `names`.
 */
function repositories(names: string[] = []) {
  const at = mkdtempSync(join(scratch, "r-"));
  const [origin, clone] = [join(at, "origin.git"), join(at, "clone")];
  const configure = (repo: string) => {
    git(repo, "config", "user.name", "Ada");
    git(repo, "config", "user.email", "ada@example.com");
    git(repo, "config", "commit.gpgsign", "false");
    git(repo, "config", "pull.rebase", "false");
    git(repo, "config", "pull.ff", "true");
  };
  const work = join(at, "work");
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  configure(work);
  const commit = (file: string) => {
    writeFileSync(join(work, file), `${file}\n`);
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", `Add ${file}`);
  };
  commit("base.txt");
  git(work, "checkout", "-q", "-b", "topic");
  commit("topic.txt");
  git(work, "checkout", "-q", "main");
  commit("main.txt");
  for (const name of names) {
    git(work, "update-ref", `refs/heads/${name}`, "topic");
    git(work, "update-ref", `refs/tags/${name}`, "topic");
  }
  execFileSync("git", ["clone", "-q", "--bare", work, origin]);
  execFileSync("git", ["clone", "-q", origin, clone]);
  configure(clone);
  return { origin, clone, run: act.gitIn("git", clone) };
}

const refs = (repo: string) => git(repo, "for-each-ref", "--format=%(refname)").split("\n");

test("a branch or tag name is refused exactly when git would refuse it", () => {
  // The dialog says why while the name is typed; a rule looser than git's
  // lets the name through to fail afterwards as an error toast, and a
  // stricter one refuses a name git takes. git itself is the reference.
  const names = [
    "main",
    "feature/login",
    "v1.0",
    "fix-1",
    "a.b",
    "中文",
    "x@y",
    "a{b}",
    "UPPER",
    "",
    " ",
    "a b",
    "a..b",
    "-x",
    "/x",
    "x/",
    ".x",
    "x.",
    "x/.y",
    "x.lock",
    "x.lock/y",
    "a@{b",
    "a//b",
    "a~b",
    "a^b",
    "a:b",
    "a?b",
    "a*b",
    "a[b",
    "a\\b",
    "a\tb",
    "a\x7fb",
  ];
  const accepts = (name: string) => {
    try {
      execFileSync("git", ["check-ref-format", "--branch", name], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };
  for (const name of names) {
    assert.strictEqual(refNameProblem(name) === undefined, accepts(name), JSON.stringify(name));
  }
  // `@` alone passes the check only because it is read as HEAD's name.
  assert.notStrictEqual(refNameProblem("@"), undefined);
});

test("a pull request opens on the three hosts that need no setup, from the branch asked for", () => {
  const remote = (url: string) => ({ name: "origin", url });
  // Every way a clone URL is written reaches the same project.
  for (
    const url of [
      "https://github.com/ada/engine.git",
      "git@github.com:ada/engine.git",
      "ssh://git@github.com/ada/engine",
      "https://ada@github.com/ada/engine/",
    ]
  ) {
    assert.strictEqual(
      pullRequestUrl(remote(url), "feature/login"),
      "https://github.com/ada/engine/compare/feature%2Flogin?expand=1",
      url,
    );
  }
  assert.strictEqual(
    pullRequestUrl(remote("git@gitlab.com:group/sub/engine.git"), "fix"),
    "https://gitlab.com/group/sub/engine/-/merge_requests/new?merge_request%5Bsource_branch%5D=fix",
  );
  assert.strictEqual(
    pullRequestUrl(remote("https://bitbucket.org/ada/engine.git"), "fix"),
    "https://bitbucket.org/ada/engine/pull-requests/new?source=fix",
  );
  // Anywhere else the menu item is not offered at all, rather than opening a guess.
  assert.strictEqual(pullRequestUrl(remote("https://git.example.com/ada/engine.git"), "fix"), undefined);
  assert.strictEqual(pullRequestUrl(remote("/srv/git/engine.git"), "fix"), undefined);
});

/** What git runs when it takes a name for an option: `--upload-pack` here only for a remote on this machine, `--exec` for any. */
const COMMAND = "touch${IFS}PWNED;git-upload-pack";
const OPTIONS = [`--upload-pack=${COMMAND}`, `--receive-pack=${COMMAND}`, "--exec=touch${IFS}PWNED", "--output=PWNED"];

test("regression_fb20261231b a branch or tag named like an option is only ever a name", async () => {
  // Whoever holds the remote names its branches and tags. One called
  // `--upload-pack=<command>` ran the command when it was pulled, and
  // `--exec=<command>` when a branch was rebased on it.
  const pushed = { setUpstream: true, force: "" as const };
  const actions: Record<string, (run: ReturnType<typeof act.gitIn>, name: string) => Promise<unknown>> = {
    checkoutBranch: (run, name) => act.checkoutBranch(run, name),
    checkoutRemoteBranch: (run, name) => act.checkoutRemoteBranch(run, name, "local"),
    createBranch: (run, name) => act.createBranch(run, "local", name, false),
    deleteBranch: (run, name) => act.deleteBranch(run, name, true),
    renameBranch: (run, name) => act.renameBranch(run, name, "local"),
    deleteRemoteBranch: (run, name) => act.deleteRemoteBranch(run, "origin", name),
    fetchIntoLocalBranch: (run, name) => act.fetchIntoLocalBranch(run, "origin", name, "local", false),
    pullBranch: (run, name) => act.pullBranch(run, "origin", name, "merge"),
    merge: (run, name) => act.merge(run, name, "branch", "no-ff"),
    rebase: (run, name) => act.rebase(run, name),
    addTag: (run, name) => act.addTag(run, "local", name, undefined),
    deleteTag: (run, name) => act.deleteTag(run, name, "origin"),
    pushTag: (run, name) => act.pushTag(run, "origin", name),
    pushBranch: (run, name) => act.pushBranch(run, "origin", name, pushed),
    archive: (run, name) => act.archive(run, name, "out.zip", "zip"),
  };
  const from = repositories(OPTIONS);
  for (const name of OPTIONS) git(from.clone, "update-ref", `refs/heads/${name}`, "origin/topic");
  // Something for a rebase to replay, or it never comes to `--exec`.
  git(from.clone, "branch", "-q", "--set-upstream-to=origin/topic");
  const ran: string[] = [];
  const wrong: string[] = [];
  for (const [action, perform] of Object.entries(actions)) {
    const at = mkdtempSync(join(scratch, "copy-"));
    const [origin, clone] = [join(at, "origin.git"), join(at, "clone")];
    cpSync(from.origin, origin, { recursive: true });
    cpSync(from.clone, clone, { recursive: true });
    git(clone, "remote", "set-url", "origin", origin);
    const before = [refs(origin), refs(clone)].join("\n");
    // Those git is given in full do what they say; the rest say why they do not, and change nothing.
    const done: Record<string, (name: string) => boolean> = {
      deleteRemoteBranch: (name) => !refs(origin).includes(`refs/heads/${name}`),
      fetchIntoLocalBranch: () => refs(clone).includes("refs/heads/local"),
      pullBranch: () => existsSync(join(clone, "topic.txt")),
      pushTag: (name) => refs(origin).includes(`refs/tags/${name}`),
      pushBranch: (name) => git(clone, "config", "--default", "", "--get", `branch.${name}.remote`) === "origin",
    };
    for (const name of OPTIONS) {
      const error = await perform(act.gitIn("git", clone), name).then(() => "", String);
      for (const place of [origin, clone]) {
        if (existsSync(join(place, "PWNED"))) ran.push(`${action} ${name}`);
        rmSync(join(place, "PWNED"), { force: true });
      }
      if (!(done[action]?.(name) ?? /starts with "-"/.test(error))) wrong.push(`${action} ${name}: ${error}`);
    }
    if (!done[action] && [refs(origin), refs(clone)].join("\n") !== before) {
      wrong.push(`${action} changed something first`);
    }
  }
  assert.deepEqual(ran, []);
  assert.deepEqual(wrong, []);
});

test("a pull, a push and a remote's deletions leave what git's short names left", async () => {
  // The names git reads from a remote are given in full. Its own words for
  // the merge, the upstream it records and the refs it moves must not show it.
  const { origin, clone, run } = repositories(["v1"]);
  const message = () => git(clone, "log", "-1", "--format=%B");
  for (const mode of ["merge", "no-ff", "squash"] as const) {
    await act.pullBranch(run, "origin", "topic", mode);
    const said = message();
    git(clone, "reset", "-q", "--hard", "origin/main");
    if (mode === "squash") {
      assert.equal(said, "Merge branch 'origin/topic'");
      continue;
    }
    git(clone, "pull", "-q", "origin", "topic", ...mode === "no-ff" ? ["--no-ff"] : []);
    assert.equal(said, message());
    assert.match(said, /^Merge branch 'topic' of /);
    git(clone, "reset", "-q", "--hard", "origin/main");
  }
  await act.merge(run, "origin/topic", "remote branch", "no-ff");
  assert.equal(message(), "Merge remote-tracking branch 'origin/topic'");
  git(clone, "reset", "-q", "--hard", "origin/main");

  git(clone, "branch", "-q", "--no-track", "mine");
  await act.pushBranch(run, "origin", "mine", { setUpstream: true, force: "force-with-lease" });
  assert.equal(git(clone, "rev-parse", "--abbrev-ref", "mine@{upstream}"), "origin/mine");
  assert.ok(refs(origin).includes("refs/heads/mine"));
  await act.deleteRemoteBranch(run, "origin", "mine");
  assert.ok(!refs(origin).includes("refs/heads/mine"));
  await act.fetchIntoLocalBranch(run, "origin", "topic", "copy", false);
  assert.equal(git(clone, "rev-parse", "copy"), git(clone, "rev-parse", "origin/topic"));

  // `v1` is a branch and a tag there, and only the one asked for is touched.
  git(clone, "tag", "-f", "v1", "main");
  await act.deleteTag(run, "v1", "origin");
  assert.deepEqual(refs(origin).filter((ref) => ref.endsWith("/v1")), ["refs/heads/v1"]);
  git(clone, "tag", "v1", "main");
  await act.pushTag(run, "origin", "v1");
  assert.deepEqual(refs(origin).filter((ref) => ref.endsWith("/v1")), ["refs/heads/v1", "refs/tags/v1"]);
});
