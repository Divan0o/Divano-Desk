import { NodeSqlite, NodeCrypto, NodeFS, NodePath } from "./platform.ts";
import { assertSafeStoreFile, badFolder, directory, invalid, need } from "./guards.ts";
import { migrationV1 } from "./migration.ts";

export class BotStore {
  readonly listeners = new Set<() => void>();
  private dirty = false;
  readonly db: NodeSqlite.DatabaseSync;
  readonly root: string;
  readonly epoch: string;
  constructor(home: string, clock = Date.now) {
    this.root = directory(home, "sine-daemon");
    const file = NodePath.join(this.root, "sine-daemon.sqlite");
    const checkFiles = () => {
      for (const path of [file, file + "-wal", file + "-shm", file + "-journal"]) {
        const stat = assertSafeStoreFile(path, badFolder);
        if (stat) {
          need(stat.uid === process.getuid?.(), badFolder);
          if ((stat.mode & 0o7777) !== 0o600) NodeFS.chmodSync(path, 0o600);
        }
      }
    };
    checkFiles();
    if (!assertSafeStoreFile(file, badFolder)) NodeFS.closeSync(NodeFS.openSync(file, "wx", 0o600));
    const db = (this.db = new NodeSqlite.DatabaseSync(file));
    try {
      db.exec(
        "PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;",
      );
      this.epoch = this.tx(() => {
        const version = db.prepare("PRAGMA user_version").get()?.user_version;
        if (version === 0) {
          db.exec(migrationV1);
          const epoch = NodeCrypto.randomUUID();
          db.prepare(
            "INSERT INTO daemon_events(daemon_epoch,entity_type,entity_id,event_kind,payload_json,created_at) VALUES (?,'database',?,'created','{}',?)",
          ).run(epoch, epoch, clock());
          return epoch;
        }
        need(version === 1, "任务库版本不兼容，已停止写入。");
        const epoch = db
          .prepare("SELECT daemon_epoch FROM daemon_events ORDER BY seq DESC LIMIT 1")
          .get()?.daemon_epoch;
        need(typeof epoch === "string", invalid);
        return epoch;
      });
      checkFiles();
    } catch (error) {
      db.close();
      throw error;
    }
  }
  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    this.dirty = false;
    let result: T;
    try {
      result = fn();
      need(!(result instanceof Promise), invalid);
      this.db.exec("COMMIT");
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
    // Notification failure after commit cannot roll back a durable approval.
    if (this.dirty)
      for (const listener of this.listeners) {
        try {
          listener();
        } catch {
          this.listeners.delete(listener);
        }
      }
    return result;
  }
  get<T>(sql: string, ...args: NodeSqlite.SQLInputValue[]) {
    return this.db.prepare(sql).get(...args) as T | undefined;
  }
  all<T>(sql: string, ...args: NodeSqlite.SQLInputValue[]) {
    return this.db.prepare(sql).all(...args) as T[];
  }
  run(sql: string, ...args: NodeSqlite.SQLInputValue[]) {
    return this.db.prepare(sql).run(...args).changes;
  }
  event(entity: string, id: string, kind: string, now: number) {
    this.dirty = true;
    this.run(
      "INSERT INTO daemon_events(daemon_epoch,entity_type,entity_id,event_kind,payload_json,created_at) VALUES(?,?,?,?,'{}',?)",
      this.epoch,
      entity,
      id,
      kind,
      now,
    );
  }
}
