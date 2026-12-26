import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeTest from "node:test";
import { startTrial } from "../apps/sine/src/bot/harness.ts";
import { migrationV2 } from "../apps/sine/src/bot/migration.ts";
import { getTrial } from "../apps/sine/src/bot/projections.ts";
import { fixture, approveLive } from "./bot-fixture.mjs";

NodeTest.test(
  "upgrade a populated v2 twice, retaining the deterministic report, evidence, approval and cursor",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      { s } = e;
    const request = {
      botId: f.botId,
      generation: 1,
      once: true,
      key: NodeCrypto.randomUUID(),
      draft: "- 发布\n- 发布",
    };
    const id = startTrial(e, request);
    await Promise.all(e.active.values());
    const original = getTrial(s, id);
    await approveLive(e, s.get("SELECT root_job_id FROM harness_trials").root_job_id);
    // Recreate the exact v2 table in a disposable database with real v2-shaped receipts.
    s.db.exec(
      "DROP INDEX trial_status; DROP INDEX trial_bot_recent; ALTER TABLE harness_trials RENAME TO source_trials",
    );
    s.db.exec(migrationV2.slice(migrationV2.indexOf("CREATE TABLE harness_trials")));
    const columns = s
      .all("PRAGMA table_info(harness_trials)")
      .map((c) => c.name)
      .join(",");
    s.db.exec(
      "INSERT INTO harness_trials SELECT " +
        columns +
        " FROM source_trials; DROP TABLE source_trials",
    );
    const tables = ["bots", "job_runs", "action_executions", "approval_tickets", "daemon_events"];
    const before = tables.map((name) => s.all("SELECT * FROM " + name));
    const legacy = s.get("SELECT * FROM harness_trials");
    NodeAssert.equal(s.get("PRAGMA user_version").user_version, 2);
    for (let i = 0; i < 2; i++) {
      await f.restart();
      const store = f.engine().s;
      NodeAssert.equal(store.get("PRAGMA user_version").user_version, 3);
      NodeAssert.equal(store.get("PRAGMA foreign_keys").foreign_keys, 1);
      NodeAssert.deepEqual(store.all("PRAGMA foreign_key_check"), []);
      NodeAssert.deepEqual(
        tables.map((name) => store.all("SELECT * FROM " + name)),
        before,
      );
      NodeAssert.deepEqual(store.get("SELECT " + columns + " FROM harness_trials"), legacy);
      NodeAssert.equal(store.get("SELECT engine FROM harness_trials").engine, "deterministic");
      NodeAssert.throws(() => store.run("UPDATE harness_trials SET engine='other'"), /CHECK/);
      NodeAssert.deepEqual(getTrial(store, id).variants, original.variants);
      NodeAssert.equal(startTrial(f.engine(), request), id);
    }
    const job = f.run();
    NodeAssert.ok(f.ticket().prompt.includes("Ref →"));
    NodeAssert.ok(JSON.parse(f.job(job).scope_json).experience.fileSha256);
    await approveLive(f.engine(), job);
    NodeAssert.equal(f.sent.length, 1);
  },
);
