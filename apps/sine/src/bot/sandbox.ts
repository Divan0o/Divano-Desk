import { NodeChildProcess, NodeFS, NodePath, NodeOS } from "./platform.ts";
import { invalid, need } from "./guards.ts";

export type Check = "test" | "build" | "lint";
const commands = { test: ["test.mjs"], build: ["build.mjs"], lint: ["--check", "index.js"] };
const launcher = "/usr/bin/sandbox-exec";
const runtime = process.execPath;
const denied = "隔离检查未通过，请核对后重试。";

// No profile interpolation of user paths. Only the pinned Node binary can
// exec. The loader's system library rules do not grant general file access.
function profile(dir: string, args: string[]) {
  const parents: string[] = [];
  let parent = NodePath.dirname(dir);
  while (parent !== "/") {
    const name = "P" + parents.length;
    args.push("-D" + name + "=" + parent);
    parents.push('(literal (param "' + name + '"))');
    parent = NodePath.dirname(parent);
  }
  return [
    "(version 1)",
    "(deny default)",
    '(import "dyld-support.sb")',
    "(allow process-fork)",
    '(allow process-exec (literal (param "NODE")))',
    '(allow file-read* (subpath "/System/Library") (subpath "/usr/lib") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random") (literal (param "NODE")))',
    '(allow file-map-executable (literal (param "NODE")) (subpath "/System/Library") (subpath "/usr/lib"))',
    '(allow file-read* file-write* (subpath (param "ROOT")))',
    '(deny file-read* file-write* (subpath (param "GIT")) (regex #"/(?i:\\.git|soul\\.md|memory\\.md|runlog\\.md)(/|$)"))',
    "(deny network*)",
    '(allow file-read-metadata (literal "/") (literal "/dev") (literal "/usr") (literal "/System") ' +
      parents.join(" ") +
      ")",
    "(allow sysctl-read)",
  ].join("\n");
}
function invocation(root: string, argv: string[]) {
  need(
    NodeOS.platform() === "darwin" &&
      NodeFS.realpathSync.native(root) === root &&
      NodeFS.realpathSync.native(runtime) === runtime &&
      NodeFS.statSync(launcher).uid === 0,
    denied,
  );
  const st = NodeFS.lstatSync(root);
  need(st.isDirectory() && (st.mode & 0o777) === 0o700 && st.uid === process.getuid?.(), denied);
  const flags = ["-DROOT=" + root, "-DNODE=" + runtime, "-DGIT=" + NodePath.join(root, ".git")];
  const policy = profile(root, flags);
  return [...flags, "-p", policy, runtime, ...argv];
}
const env = { PATH: "/nonexistent" };
// Executed as fixed code, never loaded from the worktree. Both generations
// must see kernel denial, not a missing file, a refused port or a missing tool.
const probe = String.raw`
const fs=require("node:fs"),cp=require("node:child_process");
function denied(op){try{op()}catch(e){if(e.code==="EPERM"||e.code==="EACCES")return}process.exit(41)}
if(Object.keys(process.env).some(k=>k!=="PATH"&&k!=="__CF_USER_TEXT_ENCODING")||process.env.PATH!=="/nonexistent")process.exit(42);
denied(()=>fs.readFileSync("/etc/passwd"));
denied(()=>fs.openSync(process.execPath,"r+"));
if(cp.spawnSync("/usr/bin/true").error?.code!=="EPERM")process.exit(43);
if(!process.argv[1]){
  const r=cp.spawnSync(process.execPath,["-e",process._eval,"child"],{timeout:3000});
  if(r.status!==0||String(r.stdout)!=="ok")process.exit(44);
}
const c=require("node:net").connect(9,"127.0.0.1");
c.on("connect",()=>process.exit(45));
c.on("error",e=>{if(e.code!=="EPERM"&&e.code!=="EACCES")process.exit(46);process.stdout.write("ok")});
`;
export class Seatbelt {
  private running = new Map<string, () => void>();
  async available(root: string, id: string) {
    try {
      return await this.launch(root, id, ["-e", probe], true);
    } catch {
      return false;
    }
  }
  async run(root: string, id: string, check: Check) {
    need(Object.hasOwn(commands, check), invalid);
    const args = commands[check];
    const st = NodeFS.lstatSync(NodePath.join(root, args.at(-1)!));
    need(st.isFile() && st.nlink === 1, denied);
    return this.launch(root, id, args, false);
  }
  stop(id: string) {
    this.running.get(id)?.();
  }
  close() {
    for (const stop of this.running.values()) stop();
  }
  private launch(root: string, id: string, argv: string[], testing: boolean): Promise<boolean> {
    need(!this.running.has(id), invalid);
    const flags = invocation(root, argv);
    const child = NodeChildProcess.spawn(launcher, flags, {
      cwd: root,
      env,
      shell: false,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return new Promise((resolve) => {
      let result = "",
        cancelled = false;
      const group = () => {
        if (child.pid)
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            /* Already reaped. */
          }
      };
      const cancel = () => {
        cancelled = true;
        group();
      };
      this.running.set(id, cancel);
      const timer = AbortSignal.timeout(testing ? 6000 : 60000);
      timer.addEventListener("abort", cancel, { once: true });
      child.stdout.on("data", (buf) => {
        if (testing && result.length < 16) result += String(buf);
      });
      child.stderr.resume();
      child.once("error", () => {
        cancelled = true;
      });
      child.once("exit", group);
      child.once("close", (code) => {
        timer.removeEventListener("abort", cancel);
        this.running.delete(id);
        resolve(!cancelled && code === 0 && (!testing || result === "ok"));
      });
    });
  }
}
