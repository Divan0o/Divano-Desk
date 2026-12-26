import { NodeFS, NodePath } from "./platform.ts";
import { readIsolated, privateDirectoryId } from "./files.ts";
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
    this.identity = privateDirectoryId(this.root);
    this.clock = clock;
  }
  start(onError: () => void) {
    // Directory watches use FSEvents on macOS. Never recurse into subdirectories.
    need(privateDirectoryId(this.root) === this.identity, invalid);
    this.watcher = NodeFS.watch(this.root, { recursive: false, persistent: false }, (_, leaf) => {
      if (leaf) this.changed(leaf);
    });
    this.watcher.on("error", onError);
  }
  changed(name: string) {
    if (!/^[^./\\][^/\\]*\.(?:md|txt)$/iu.test(name)) return;
    this.pending.set(name, { due: this.clock() + 3000 });
  }
  restore(pending: Set<string>) {
    if (!pending.size) return;
    need(privateDirectoryId(this.root) === this.identity, invalid);
    for (const leaf of NodeFS.readdirSync(this.root)) {
      if (pending.delete(hash(leaf))) this.changed(leaf);
      if (!pending.size) break;
    }
  }
  poll(
    ready: (digest: string, body: string, key: string) => boolean,
    rejected: (key: string) => void,
  ) {
    for (const [name, sample] of this.pending) {
      if (this.clock() < sample.due) continue;
      const key = hash(name);
      try {
        const path = NodePath.join(this.root, name);
        need(privateDirectoryId(this.root) === this.identity, invalid);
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
        need(privateDirectoryId(this.root) === this.identity, invalid);
        if (ready(hash(body), body, key)) this.pending.delete(name);
        else sample.due = this.clock() + 1000;
      } catch {
        this.pending.delete(name);
        rejected(key);
      }
    }
  }
  close() {
    this.watcher?.close();
    this.pending.clear();
  }
}
