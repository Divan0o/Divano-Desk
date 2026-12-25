import { NodeChildProcess, NodeFS, NodePath } from "./platform.ts";
import { hash, invalid, need, text } from "./guards.ts";

export type Projects = {
  resolve: (
    repo: string,
  ) => Promise<{ root: string | null; branch: string | null; head: string | null }>;
  baseline: (cwd: string, id: string, head: string) => Promise<void>;
  snapshot: (cwd: string, id: string) => Promise<string>;
};
export type Base = { repo: string; branch: string; head: string };
export type Change = Base & { patchHash: string; commit: string };
const limit = 60_000;
// Git plumbing has fixed verbs, no project commands, hooks, external diff
// programs, inherited credentials, shell, network transports or submodules.
function git(cwd: string, ...args: string[]) {
  const bytes = NodeChildProcess.execFileSync(
    "/usr/bin/git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.untrackedCache=false",
      "-c",
      "submodule.recurse=false",
      "-c",
      "protocol.allow=never",
      "-c",
      "commit.gpgSign=false",
      "-c",
      "user.name=Sine",
      "-c",
      "user.email=bot@localhost.invalid",
      ...args,
    ],
    {
      cwd,
      timeout: 10000,
      maxBuffer: 131072,
      stdio: ["ignore", "pipe", "ignore"],
      env: {
        PATH: "/usr/bin:/bin",
        LC_ALL: "C",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_REPLACE_OBJECTS: "1",
      },
    },
  );
  return new TextDecoder("utf8", { fatal: true }).decode(bytes);
}
export function validateTarget(repo: string) {
  need(
    NodePath.isAbsolute(repo) &&
      NodeFS.realpathSync.native(repo) === repo &&
      NodeFS.lstatSync(NodePath.join(repo, ".git")).isDirectory(),
    invalid,
  );
  text(NodePath.basename(repo), 160);
}
function safeRepository(repo: string) {
  validateTarget(repo);
  const config = git(repo, "config", "--local", "--no-includes", "--name-only", "--list");
  need(
    !/^(?:include|hook\.|core\.(?:fsmonitor|worktree|attributesfile|hookspath)|filter\.|diff\..*\.(?:command|textconv)|extensions\.worktreeconfig)/imu.test(
      config,
    ),
    invalid,
  );
  need(git(repo, "rev-parse", "--show-toplevel").trim() === repo, invalid);
}
function clean(base: Base) {
  safeRepository(base.repo);
  need(
    git(base.repo, "symbolic-ref", "--short", "HEAD").trim() === base.branch &&
      git(base.repo, "rev-parse", "HEAD").trim() === base.head &&
      !git(base.repo, "status", "--porcelain=v1", "--untracked-files=normal"),
    invalid,
  );
}
export async function checkout(
  projects: Projects,
  repo: string,
  cwd: string,
  id: string,
): Promise<Base> {
  safeRepository(repo);
  const { root, branch, head } = await projects.resolve(repo);
  need(root === repo && branch && head && /^[a-f0-9]{40,64}$/u.test(head), invalid);
  text(branch, 160);
  const base = { repo, branch, head };
  clean(base);
  // Normal interactive checkout may invoke repository hooks. Keep these
  // operations separate from the interactive checkout and its layout scripts.
  git(repo, "worktree", "add", "--no-track", "--no-checkout", "-b", "sine/" + id, cwd, head);
  git(cwd, "restore", "--source=HEAD", "--staged", "--worktree", "--", ".");
  await projects.baseline(cwd, id, head);
  return base;
}
function patch(cwd: string, base: Base, commit: string) {
  const files = git(
    cwd,
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--name-only",
    "-z",
    base.head,
    commit,
    "--",
  );
  for (const name of files.split("\0").filter(Boolean)) {
    need(
      !/(^|\/)(?:\.git(?:modules|attributes)?|\.env[^/]*|soul\.md|memory\.md|runlog\.md)(\/|$)/iu.test(
        name,
      ),
      invalid,
    );
    text(name, 512);
  }
  const diff = git(
    cwd,
    "-c",
    "diff.suppressBlankEmpty=false",
    "diff",
    "--patch",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--submodule=short",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    base.head,
    commit,
    "--",
  );
  need(
    Buffer.byteLength(diff) <= limit &&
      !/^(?:Binary files|GIT binary patch|(?:new file|deleted file|old|new) mode (?:120000|160000))/mu.test(
        diff,
      ),
    invalid,
  );
  return diff;
}
export function preview(base: Base, diff: string) {
  // Only Git metadata is rendered symbolically. Preserve every hunk and
  // refuse the entire approval on unsafe content, never offer a partial patch.
  const body = diff
    .split("\n")
    .map((line) => {
      if (/^index [a-f0-9]+\.\.[a-f0-9]+( 100[0-7]{3})?$/u.test(line)) return "";
      if (line === "--- /dev/null" || line === "+++ /dev/null")
        return line.slice(0, 4) + "（空文件）";
      return line
        .replace(/^(new file|deleted file|old|new) mode 100([0-7]{3})$/u, "$1 mode $2")
        .replaceAll("\t", "⇥")
        .replace(/^ $/u, "␣");
    })
    .join("\n");
  return text(
    "合并到 " + NodePath.basename(base.repo) + " · " + base.branch + "\n" + body,
    65536,
    true,
  );
}
export async function review(projects: Projects, base: Base, cwd: string, id: string) {
  clean(base);
  need(
    git(cwd, "rev-parse", "HEAD").trim() === base.head &&
      git(cwd, "symbolic-ref", "--short", "HEAD").trim() === "sine/" + id,
    invalid,
  );
  const checkpoint = await projects.snapshot(cwd, id);
  git(cwd, "add", "-A", "--", ".");
  const tree = git(cwd, "write-tree").trim();
  const diff = patch(cwd, base, tree);
  need(diff === checkpoint, invalid);
  if (!diff) return null;
  const commit = git(
    cwd,
    "commit-tree",
    tree,
    "-p",
    base.head,
    "-m",
    "Sine: approved task changes",
  ).trim();
  git(cwd, "update-ref", "refs/heads/sine/" + id, commit, base.head);
  return { change: { ...base, commit, patchHash: hash(diff) }, preview: preview(base, diff) };
}
export function merge(change: Change, cwd: string, id: string) {
  clean(change);
  need(
    git(cwd, "rev-parse", "HEAD").trim() === change.commit &&
      git(cwd, "symbolic-ref", "--short", "HEAD").trim() === "sine/" + id &&
      !git(cwd, "status", "--porcelain=v1") &&
      hash(patch(change.repo, change, change.commit)) === change.patchHash,
    invalid,
  );
  git(change.repo, "merge", "--ff-only", "--no-edit", "--no-overwrite-ignore", change.commit);
  need(git(change.repo, "rev-parse", "HEAD").trim() === change.commit, invalid);
}
