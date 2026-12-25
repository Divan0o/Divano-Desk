import { NodeSqlite, NodeCrypto, NodeFS, NodePath } from "./platform.ts";
import { assertSafeStoreFile, badFolder, directory, invalid, need } from "./guards.ts";
import { migrationV1 } from "./migration.ts";

export class BotStore {
  readonly listeners = new Set<() => void>();
  private dirty = false;
  readonly db: NodeSqlite.DatabaseSync;
  readonly root: string;
  readonly epoch: string;
  constructor(home: string, clock = Date.now, build = "") {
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
        "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;",
      );
      this.epoch = this.tx(() => {
        const version = db.prepare("PRAGMA user_version").get()?.user_version;
        if (version === 0) {
          db.exec(migrationV1);
          const epoch = NodeCrypto.randomUUID();
          db.prepare(
            "INSERT INTO daemon_events(daemon_epoch,entity_type,entity_id,event_kind,payload_json,created_at) VALUES (?,'database',?,'created','{}',?)",
          ).run(epoch, epoch, clock());
        }
        need(version === 0 || version === 1, "任务库版本不兼容，已停止写入。");
        if (!this.get("SELECT 1 FROM pragma_table_info('job_runs') WHERE name='scope_json'"))
          db.exec("ALTER TABLE job_runs ADD COLUMN scope_json TEXT NOT NULL DEFAULT '{}'");
        const epoch = db
          .prepare("SELECT daemon_epoch FROM daemon_events ORDER BY seq DESC LIMIT 1")
          .get()?.daemon_epoch;
        need(typeof epoch === "string", invalid);
        if (!build) return epoch;
        need(/^[a-f0-9]{64}$/u.test(build), invalid);
        const previous = this.get<{ entity_id: string }>(
          "SELECT entity_id FROM daemon_events WHERE entity_type='runtime' ORDER BY seq DESC LIMIT 1",
        );
        if (previous?.entity_id === build) return epoch;
        const rotated = NodeCrypto.randomUUID();
        this.run("DELETE FROM daemon_events");
        this.run(
          "INSERT INTO daemon_events(daemon_epoch,entity_type,entity_id,event_kind,payload_json,created_at) VALUES(?,'runtime',?,'opened','{}',?)",
          rotated,
          build,
          clock(),
        );
        return rotated;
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
    need(this.db.isTransaction, invalid);
    this.dirty = true;
    this.run(
      "INSERT INTO daemon_events(daemon_epoch,entity_type,entity_id,event_kind,payload_json,created_at) VALUES(?,?,?,?,'{}',?)",
      this.epoch,
      entity,
      id,
      kind,
      now,
    );
    this.run(
      "DELETE FROM daemon_events WHERE entity_type!='runtime' AND seq <= last_insert_rowid()-1024",
    );
  }
  cursor() {
    const row = this.get<{ seq: number }>("SELECT max(seq) seq FROM daemon_events");
    need(row && Number.isSafeInteger(row.seq), invalid);
    return { daemon_epoch: this.epoch, cursor_seq: row.seq };
  }
  events({ daemon_epoch, after_seq }: { daemon_epoch: string; after_seq: number }) {
    const head = this.cursor();
    const events = this.all<{
      seq: number;
      entity_type: string;
      entity_id: string;
      event_kind: string;
    }>(
      "SELECT seq,entity_type,entity_id,event_kind FROM daemon_events WHERE daemon_epoch=? AND seq>? ORDER BY seq",
      this.epoch,
      after_seq,
    );
    const reset =
      daemon_epoch !== this.epoch ||
      !Number.isSafeInteger(after_seq) ||
      after_seq < 0 ||
      head.cursor_seq - after_seq !== events.length;
    return { ...head, resync_required: reset, events: reset ? [] : events };
  }
  checkpoint() {
    const row = this.get<{ busy: number; log: number }>("PRAGMA wal_checkpoint(TRUNCATE)");
    need(row?.busy === 0 && row.log === 0, "任务库同步未完成。");
  }
}
