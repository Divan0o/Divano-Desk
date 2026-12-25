import { NodeFS, NodePath } from "./platform.ts";
import { readIsolated } from "./files.ts";
import { need, invalid, hash } from "./guards.ts";

type Sample = { due: number; fingerprint?: string };
export class StableFiles {
  private pending = new Map<string, Sample>();
  private watcher?: NodeFS.FSWatcher;
  private readonly root: string;
  private readonly identity: string;
  private readonly clock: () => number;
  constructor(root: string, clock: () => number) {
    this.root = root;
    this.identity = this.pin();
    this.clock = clock;
  }
  private pin() {
    const st = NodeFS.lstatSync(this.root, { bigint: true });
    need(
      st.isDirectory() &&
        NodeFS.realpathSync.native(this.root) === this.root &&
        st.uid === BigInt(process.getuid?.() ?? -1) &&
        (st.mode & 0o777n) === 0o700n,
      invalid,
    );
    return st.dev + "-" + st.ino;
  }
  start(onError: () => void) {
    // Directory watches use FSEvents on macOS. Never recurse into subdirectories.
    need(this.pin() === this.identity, invalid);
    this.watcher = NodeFS.watch(this.root, { recursive: false, persistent: false }, (_, leaf) => {
      if (leaf) this.changed(leaf);
    });
    this.watcher.on("error", onError);
  }
  changed(name: string) {
    if (!/^[^./\\][^/\\]*\.(?:md|txt)$/iu.test(name)) return;
    this.pending.set(name, { due: this.clock() + 3000 });
  }
  poll(ready: (digest: string, body: string) => void) {
    for (const [name, sample] of this.pending) {
      if (this.clock() < sample.due) continue;
      try {
        const path = NodePath.join(this.root, name);
        need(this.pin() === this.identity, invalid);
        const st = NodeFS.lstatSync(path, { bigint: true });
        need(st.isFile() && st.nlink === 1n && st.size <= 16384n, invalid);
        const fingerprint = [st.dev, st.ino, st.mtimeNs, st.ctimeNs, st.size].join("-");
        if (sample.fingerprint !== fingerprint) {
          this.pending.set(name, {
            due: this.clock() + (sample.fingerprint ? 3000 : 500),
            fingerprint,
          });
          continue;
        }
        const body = readIsolated(this.root, name);
        need(this.pin() === this.identity, invalid);
        this.pending.delete(name);
        ready(hash(body), body);
      } catch {
        this.pending.delete(name);
      }
    }
  }
  close() {
    this.watcher?.close();
    this.pending.clear();
  }
}
