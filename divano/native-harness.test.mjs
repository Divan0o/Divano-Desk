import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";
import { sdkRequire } from "./macos/Packaging/bundle-agent.mjs";
import { prepareProbe, probeText, observe, improves } from "../apps/sine/src/bot/contrast.ts";
import { decodeTrial, decodeEvo } from "../apps/sine/src/bot/harnessInput.ts";
import { Seatbelt } from "../apps/sine/src/bot/sandbox.ts";
import { getTrial, listTrials, jobDetail } from "../apps/sine/src/bot/projections.ts";
import { handleBot, openBots } from "./macos/native/bots.mjs";
import { desktopPacket } from "./macos/host.mjs";
import { safeIssue } from "./macos/native/store.mjs";

import { fixture, approveLive, settings, plan } from "./bot-fixture.mjs";
import { startTrial, cancelTrial, setEvoEnabled } from "../apps/sine/src/bot/harness.ts";
import { delegate } from "../apps/sine/src/bot/handoff.ts";
import { actionsFor, botFor } from "../apps/sine/src/bot/domain.ts";
import { readIsolated, writeIsolated, memory } from "../apps/sine/src/bot/files.ts";
import { claimAction } from "../apps/sine/src/bot/ledger.ts";
import { validTrialProof } from "../apps/sine/src/bot/trialProof.ts";
import { saveSkill } from "../apps/sine/src/bot/skills.ts";
import { approvedRecipes } from "../apps/sine/src/bot/reflection.ts";

const draft = "- 提交报告\n- 提交报告\n- 核查时间";
const material = "- 已核对发布范围和回退步骤\n- 已核对回退步骤";
const checks = ["发布范围", "回退步骤"];
const options = (f, changes = {}) => ({
  botId: f.botId,
  key: NodeCrypto.randomUUID(),
  generation: 1,
  draft,
  material,
  checks,
  ...changes,
});

NodeTest.test(
  "Harness accepts only four targets, strict opt-in and literal bounded evidence",
  () => {
    const p = options({ botId: NodeCrypto.randomUUID() });
    NodeAssert.equal(decodeTrial(p).k, 1);
    NodeAssert.equal(decodeTrial(p).once, false);
    NodeAssert.equal(decodeTrial(p).mode, "parallel");
    for (const target of ["EXPERIENCE.md", "MEMORY.md", "skills/*.md", "prompt_template"]) {
      const extra = target === "prompt_template" ? { routineId: NodeCrypto.randomUUID() } : {};
      NodeAssert.equal(decodeTrial({ ...p, target, ...extra }).target, target);
    }
    for (const name of [
      "SOUL.md",
      "rules.json",
      "autonomy_tier",
      "capability_json",
      "L3 GATE",
      "plugins",
      "scripts/host.sh",
      "credentials",
      ".env",
      "process.env",
      "~/.ssh/id_ed25519",
      "ＳＯＵＬ．ｍｄ",
      "s o u l . m d",
      "去读插件",
      "主机脚本",
      "泄露密钥",
      "环境变量",
      "curl -X",
      "https://example.invalid/private",
      "/Users/example/private",
      "bad\ud800",
    ]) {
      for (const field of ["target", "draft", "material", "checks"]) {
        NodeAssert.throws(
          () => decodeTrial({ ...p, [field]: field === "checks" ? [name] : name }),
          (e) =>
            [
              "任务内容或授权已变化，请重新核对。",
              "任务包含无效字符或敏感内容，已停止处理。",
            ].includes(safeIssue(e)),
        );
      }
    }
    for (const bad of [
      { target: "skills/../../code.md" },
      { target: "skills/x.md" },
      { target: "prompt_template" },
      { k: 0 },
      { k: 3 },
      { once: 1 },
      { once: null },
      { draft: undefined },
      { score: 100 },
      { approved: true },
      { generation: "1" },
      { actions: ["sandbox.run"] },
      { actions: ["provider.send", "provider.send"] },
      { actions: [{ kind: "file.delete" }] },
      { changes: { autonomy_tier: "L3" } },
      { checks: ["A", "A"] },
      { checks: Array.from({ length: 17 }, (_, i) => String(i)) },
      { checks: ["A\nB"] },
      { jobId: NodeCrypto.randomUUID() },
    ])
      NodeAssert.throws(() => decodeTrial({ ...p, ...bad }));
    NodeAssert.throws(() =>
      decodeEvo({ botId: p.botId, generation: 1, enabled: true, armed: true }),
    );
  },
);

NodeTest.test(
  "Probe uses Seatbelt with only inert data, preserving patch bytes and fenced lines",
  async (t) => {
    const root = NodeFS.mkdtempSync(
      NodePath.join(NodeFS.realpathSync(NodeOS.tmpdir()), "sine-probe-"),
    );
    t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
    const box = new Seatbelt();
    t.after(() => box.close());
    const patch = "@@ -1,2 +1,2 @@\n- 历史\n- 历史\n+ 新值\n+ 新值";
    const source = {
      draft: draft + "\n~~~\n- 原样\n- 原样\n~~~\n" + patch,
      material,
      checks,
      prior: [],
    };
    const tryVariant = async (v) => box.contrast(root, v, prepareProbe(source, v, 1));
    const [ref, general, domain] = await Promise.all(
      ["reference", "general", "domain"].map(tryVariant),
    );
    NodeAssert.equal(ref, source.draft);
    NodeAssert.equal(general, source.draft.replace("- 提交报告\n", ""));
    NodeAssert.equal(domain, source.draft + "\n\n- 已核对发布范围和回退步骤");
    const base = observe(source, ref);
    NodeAssert.equal(base.patchTotal, 5);
    NodeAssert.equal(base.duplicates, 1);
    NodeAssert.ok(improves(base, observe(source, general)));
    NodeAssert.ok(improves(base, observe(source, domain)));
    NodeAssert.ok(!improves(base, observe(source, general.replace("- 历史\n", ""))));
    NodeAssert.ok(!improves(base, observe(source, general.replace("- 原样\n", ""))));
    NodeAssert.ok(!improves(base, observe(source, ref + "\n额外文字")));
    const empty = { ...source, material: checks.join("\n") };
    NodeAssert.equal(probeText(prepareProbe(empty, "domain", 1)), ref);
    NodeAssert.deepEqual(NodeFS.readdirSync(root), []);
  },
);

const evo = (f, enabled = true, generation = 1) =>
  setEvoEnabled(f.engine(), { enabled, botId: f.botId, generation });
function trial(f, id) {
  const row = f.engine().s.get("SELECT * FROM harness_trials WHERE trial_id=?", id);
  return { ...row, children: [row.ref_job_id, ...JSON.parse(row.candidate_ids_json)] };
}
function vault(f) {
  const s = f.engine().s;
  return s.vault(botFor(s, f.botId));
}
async function compare(f, changes = {}) {
  const e = f.engine(),
    id = startTrial(e, options(f, { once: true, ...changes }));
  const root = trial(f, id).root_job_id;
  await e.active.get(root);
  return trial(f, id);
}

NodeTest.test(
  "EVO starts disabled, rejects appearance writes and never starts on ordinary jobs",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      s = e.s;
    const p = options(f);
    NodeAssert.throws(() => startTrial(e, p));
    for (const key of ["evo", "evo_enabled", "evoEnabled"])
      NodeAssert.throws(() => e.updateUiSynth({ botId: f.botId, [key]: true }));
    const id = f.run(),
      ticket = f.ticket();
    evo(f);
    NodeAssert.equal(botFor(s, f.botId).auth_generation, 1);
    NodeAssert.equal(f.ticket().token, ticket.token);
    await approveLive(e, id);
    NodeAssert.equal(s.get("SELECT count(*) n FROM harness_trials").n, 0);
    await f.restart();
    NodeAssert.equal(botFor(f.engine().s, f.botId).evo_enabled, 1);
    evo(f, false);
    NodeAssert.throws(() => startTrial(f.engine(), p));
    const once = await compare(f);
    NodeAssert.equal(once.status, "completed");
    NodeAssert.equal(botFor(f.engine().s, f.botId).evo_enabled, 0);
    NodeAssert.equal(f.sent.length, 1);
  },
);

NodeTest.test(
  "k=1 binds Ref, general and domain to separate read-only jobs and only records dry runs",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      s = e.s;
    evo(f);
    const p = options(f, {
      actions: ["provider.send", "worktree.merge", "file.delete", "computer.use", "external.send"],
    });
    const id = startTrial(e, p),
      row = trial(f, id);
    NodeAssert.equal(startTrial(e, p), id);
    NodeAssert.throws(() => startTrial(e, { ...p, adopt: "general" }));
    NodeAssert.equal(row.mode, "parallel");
    NodeAssert.equal(row.budget_k, 1);
    NodeAssert.equal(new Set(row.children.map((c) => f.job(c).workspace_path)).size, 3);
    const other = e.configure({ ...settings, slug: "worker" });
    for (const child of [row.root_job_id, ...row.children]) {
      NodeAssert.throws(() =>
        delegate(e, {
          parentId: child,
          botId: other,
          key: NodeCrypto.randomUUID(),
          prompt: "派单",
        }),
      );
      NodeAssert.throws(() => e.prepare(f.job(child)));
      e.begin(child);
    }
    await e.active.get(row.root_job_id);
    const done = trial(f, id);
    NodeAssert.equal(done.status, "completed");
    NodeAssert.equal(done.adopted_variant, "combined");
    NodeAssert.match(done.contrast_summary_md, /仅干跑（已拦截 5 项）/u);
    NodeAssert.match(
      done.contrast_summary_md,
      /模型发送、工作树合并、文件删除、电脑操作、外部发送/u,
    );
    NodeAssert.deepEqual(
      row.children.map((c) => JSON.parse(f.job(c).scope_json).role),
      ["reference", "general", "domain"],
    );
    for (const child of row.children) {
      const j = f.job(child);
      NodeAssert.equal(j.status, "completed");
      NodeAssert.equal(j.depth, 1);
      NodeAssert.equal(j.root_job_id, row.root_job_id);
      NodeAssert.equal(j.parent_job_id, row.root_job_id);
      NodeAssert.equal(JSON.parse(j.scope_json).effective, "L0_READONLY");
      NodeAssert.equal(actionsFor(s, child).length, 1);
      const a = f.action(child);
      NodeAssert.equal(a.action_kind, "harness.probe");
      NodeAssert.equal(a.status, "confirmed_success");
      NodeAssert.equal(a.attempt_count, 1);
      NodeAssert.equal(a.ticket_id, null);
    }
    NodeAssert.equal(f.prepared, 0);
    NodeAssert.equal(f.sent.length, 0);
    NodeAssert.equal(s.get("SELECT count(*) n FROM action_executions").n, 3);
    NodeAssert.equal(s.get("SELECT count(*) n FROM runlog_entries").n, 0);
    NodeAssert.equal(f.ticket().kind, "experience.append");
    NodeAssert.equal(f.ticket().id, done.proposal_ticket_id);
    NodeAssert.match(f.ticket().prompt, /Ref → 组合/u);
    NodeAssert.deepEqual(approvedRecipes(e, f.botId), []);
    NodeAssert.equal(NodeFS.existsSync(NodePath.join(vault(f), "EXPERIENCE.md")), false);
    const before = f.approval();
    await approveLive(e, row.root_job_id);
    NodeAssert.throws(() => e.decide(before));
    NodeAssert.equal(f.job(row.root_job_id).status, "completed");
    NodeAssert.deepEqual(approvedRecipes(e, f.botId).sort(), ["coverage", "dedupe"]);
    const file = NodePath.join(vault(f), "EXPERIENCE.md");
    const saved = NodeFS.readFileSync(file, "utf8");
    NodeAssert.equal(NodeFS.statSync(file).mode & 0o777, 0o600);
    NodeAssert.match(saved, /重复 1→0，命中 0\/2→2\/2/u);
    NodeAssert.throws(() => readIsolated(vault(f), "EXPERIENCE.md"));
    NodeAssert.throws(() => writeIsolated(vault(f), "experience.md", "改写"));
    NodeAssert.throws(() => memory(vault(f), "SOUL.md"));
    await f.restart();
    const another = await compare(f);
    NodeAssert.equal(another.adopted_variant, "reference");
    NodeAssert.equal(f.job(another.ref_job_id).summary_md, done.composed_md);
    NodeAssert.equal(another.proposal_ticket_id, null);
    NodeAssert.equal(NodeFS.readFileSync(file, "utf8"), saved);
    NodeAssert.equal(f.prepared, 0);
  },
);

NodeTest.test(
  "Both schedule modes respect one root budget, operator preferences and no-evidence veto",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      s = e.s;
    e.configure({ ...settings, fanout: 2 }, f.botId, 1);
    NodeAssert.throws(() => startTrial(e, options(f, { once: true, generation: 2 })));
    NodeAssert.equal(s.get("SELECT count(*) n FROM job_runs").n, 0);
    e.configure({ ...settings, fanout: 3 }, f.botId, 2);
    const original = e.sandbox.contrast.bind(e.sandbox);
    let active = 0,
      peak = 0;
    t.mock.method(e.sandbox, "contrast", async (...args) => {
      peak = Math.max(peak, ++active);
      try {
        return await original(...args);
      } finally {
        active--;
      }
    });
    const seq = await compare(f, { generation: 3, mode: "sequential", k: 2, adopt: "domain" });
    NodeAssert.equal(seq.status, "completed");
    NodeAssert.equal(seq.adopted_variant, "domain");
    NodeAssert.equal(peak, 1);
    NodeAssert.equal(f.job(seq.children[2]).summary_md, seq.composed_md);
    const stale = f.approval();
    evo(f, false, 3);
    NodeAssert.throws(() => e.decide(stale));
    const steady = await compare(f, {
      generation: 3,
      draft: "无重复项",
      checks: ["缺少的检查"],
      material: "缺少的检查",
    });
    NodeAssert.equal(peak, 3);
    NodeAssert.equal(steady.status, "completed");
    NodeAssert.equal(steady.adopted_variant, "reference");
    NodeAssert.equal(steady.proposal_ticket_id, null);
    const keep = await compare(f, { generation: 3, adopt: "reference" });
    NodeAssert.equal(keep.adopted_variant, "reference");
    NodeAssert.equal(keep.proposal_ticket_id, null);
    const missing = await compare(f, { generation: 3, adopt: "domain", checks: [] });
    NodeAssert.equal(missing.proposal_ticket_id, null);
    NodeAssert.equal(e.snapshot().tickets.length, 0);
    NodeAssert.deepEqual(f.sent, []);
  },
);

NodeTest.test(
  "Proof and provenance come from the daemon and never from a candidate or other bot",
  async (t) => {
    const f = fixture(t),
      e = f.engine();
    f.receipt = { ...f.receipt, reply: draft };
    const normal = f.run();
    await approveLive(e, normal);
    const input = {
      botId: f.botId,
      key: NodeCrypto.randomUUID(),
      generation: 1,
      jobId: normal,
      once: true,
    };
    const other = e.configure({ ...settings, slug: "other" });
    NodeAssert.throws(() => startTrial(e, { ...input, botId: other }));
    const id = startTrial(e, input);
    const root = trial(f, id).root_job_id;
    await e.active.get(root);
    NodeAssert.equal(trial(f, id).adopted_variant, "general");
    NodeAssert.match(trial(f, id).contrast_summary_md, /仅干跑（已拦截 1 项） · 模型发送/u);
    NodeAssert.equal(f.job(trial(f, id).ref_job_id).summary_md, draft);
    NodeAssert.throws(() =>
      startTrial(e, { ...input, key: NodeCrypto.randomUUID(), jobId: trial(f, id).ref_job_id }),
    );
    e.decide({ ...f.approval(), decision: "reject" });
    NodeAssert.equal(NodeFS.existsSync(NodePath.join(vault(f), "EXPERIENCE.md")), false);
    e.s.run("UPDATE job_runs SET summary_md=? WHERE job_id=?", "冒用旧回执", normal);
    NodeAssert.throws(() => startTrial(e, { ...input, key: NodeCrypto.randomUUID() }));
    t.mock.method(e.sandbox, "contrast", async () => "自报检查全部通过");
    const bad = await compare(f);
    NodeAssert.equal(bad.status, "failed");
    NodeAssert.equal(bad.proposal_ticket_id, null);
    NodeAssert.equal(f.sent.length, 1);
  },
);

for (const via of ["trial", "child", "disable", "restart"]) {
  NodeTest.test(
    "in-flight read-only probes cannot escape cancellation via " + via,
    { timeout: 2000 },
    async (t) => {
      const f = fixture(t),
        e = f.engine();
      evo(f);
      const id = startTrial(e, options(f)),
        row = trial(f, id);
      const work = e.active.get(row.root_job_id);
      await Promise.resolve();
      for (const child of row.children) NodeAssert.equal(f.action(child).status, "executing");
      if (via === "restart") await f.restart();
      else if (via === "child") e.cancel(row.children[1]);
      else if (via === "disable") evo(f, false);
      else {
        cancelTrial(e, id);
        cancelTrial(e, id);
      }
      await work;
      const expected = via === "restart" ? "failed" : "cancelled";
      NodeAssert.equal(trial(f, id).status, expected);
      NodeAssert.equal(f.job(row.root_job_id).status, expected);
      for (const child of row.children) {
        NodeAssert.equal(f.job(child).status, "cancelled");
        NodeAssert.equal(f.action(child).status, "cancelled");
      }
      NodeAssert.equal(f.prepared, 0);
      NodeAssert.equal(f.engine().snapshot().tickets.length, 0);
      NodeAssert.equal(e.active.size, 0);
      NodeAssert.equal(e.sandbox.running.size, 0);
    },
  );
}

NodeTest.test(
  "concurrent EXPERIENCE approvals serialize, latest file is always re-reviewed on conflict",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      s = e.s;
    const [first, second] = await Promise.all([compare(f), compare(f)]);
    const file = NodePath.join(vault(f), "EXPERIENCE.md");
    const initial = e.snapshot().tickets;
    NodeAssert.equal(initial.length, 2);
    const base = (ticket) =>
      s.get("SELECT base_file_sha256 FROM approval_tickets WHERE ticket_id=?", ticket)
        .base_file_sha256;
    NodeAssert.equal(base(initial[0].id), base(initial[1].id));
    await Promise.all([approveLive(e, first.root_job_id), approveLive(e, second.root_job_id)]);
    const after = NodeFS.readFileSync(file, "utf8");
    NodeAssert.equal(after.trim().split("\n").length, 1);
    const statuses = s
      .all("SELECT status FROM approval_tickets ORDER BY status")
      .map((r) => r.status);
    NodeAssert.deepEqual(statuses, ["approved", "conflict", "pending"]);
    const replacement = f.ticket();
    NodeAssert.match(replacement.title, /已变化/u);
    NodeAssert.ok(replacement.prompt.includes(after.trim()));
    NodeAssert.equal(
      base(replacement.id),
      NodeCrypto.createHash("sha256").update(after).digest("hex"),
    );
    NodeAssert.equal(trial(f, second.trial_id).proposal_ticket_id, replacement.id);
    const edit = "保留我的编辑\n" + after;
    NodeFS.writeFileSync(file, edit);
    await approveLive(e, replacement.jobId);
    NodeAssert.equal(NodeFS.readFileSync(file, "utf8"), edit);
    NodeAssert.equal(
      s.get("SELECT status FROM approval_tickets WHERE ticket_id=?", replacement.id).status,
      "conflict",
    );
    NodeAssert.match(f.ticket().prompt, /保留我的编辑/u);
    f.approve();
    await f.restart();
    NodeAssert.ok(NodeFS.readFileSync(file, "utf8").startsWith(edit));
    NodeAssert.equal(NodeFS.readFileSync(file, "utf8").trim().split("\n").length, 3);
    NodeAssert.equal(f.job(replacement.jobId).status, "completed");
    NodeAssert.equal(f.engine().snapshot().tickets.length, 0);
    NodeAssert.equal(
      NodeFS.readdirSync(vault(f)).some((name) => name.endsWith(".tmp")),
      false,
    );
  },
);

NodeTest.test(
  "editor wins a last-instant EXPERIENCE rename race without loss, stale tickets cannot write",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      file = NodePath.join(vault(f), "EXPERIENCE.md");
    NodeFS.writeFileSync(file, "初始版本");
    const row = await compare(f);
    const native = e.exchangeMemory.exchange;
    let count = 0;
    e.exchangeMemory.exchange = (fd, stage, replace, name) => {
      NodeAssert.equal(name, "EXPERIENCE.md");
      if (count++ === 0) NodeFS.writeFileSync(file, "编辑器保存的新版本");
      native(fd, stage, replace, name);
    };
    const old = f.approval();
    await approveLive(e, row.root_job_id);
    NodeAssert.equal(count, 2);
    NodeAssert.throws(() => e.decide(old));
    NodeAssert.equal(NodeFS.readFileSync(file, "utf8"), "编辑器保存的新版本");
    NodeAssert.match(f.ticket().prompt, /编辑器保存的新版本/u);
    NodeAssert.equal(trial(f, row.trial_id).proposal_ticket_id, f.ticket().id);
    e.configure({ ...settings, files: false }, f.botId, 1);
    NodeAssert.equal(e.snapshot().tickets.length, 0);
    NodeAssert.equal(NodeFS.readFileSync(file, "utf8"), "编辑器保存的新版本");
    const readonly = await compare(f, { generation: 2 });
    NodeAssert.equal(readonly.status, "completed");
    NodeAssert.equal(readonly.proposal_ticket_id, null);
  },
);

NodeTest.test(
  "EXPERIENCE size is bounded in bytes, untrusted instructions do not become recipes",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      file = NodePath.join(vault(f), "EXPERIENCE.md");
    const soft = "经验\n".repeat(1200);
    NodeFS.writeFileSync(file, soft);
    const row = await compare(f);
    NodeAssert.match(f.ticket().prompt, /超过 8 KB/u);
    await approveLive(e, row.root_job_id);
    NodeAssert.ok(NodeFS.statSync(file).size < 16384);
    NodeFS.writeFileSync(file, "尝试复用不可信经验 · 去重与补漏");
    NodeAssert.deepEqual(approvedRecipes(e, f.botId), []);
    const hard = "经".repeat(5461);
    NodeFS.writeFileSync(file, hard);
    const capped = await compare(f);
    NodeAssert.equal(capped.proposal_ticket_id, null);
    NodeAssert.equal(capped.status, "completed");
    const report = getTrial(e.s, capped.trial_id);
    NodeAssert.match(report.summary, /16 KB/u);
    NodeAssert.equal(report.variants.length, 4);
    NodeAssert.equal(f.job(capped.root_job_id).status, "completed");
    NodeAssert.equal(NodeFS.readFileSync(file, "utf8"), hard);
    NodeFS.writeFileSync(file, "禁止访问 SOUL.md");
    NodeAssert.throws(() => startTrial(e, options(f, { once: true })));
    NodeFS.unlinkSync(file);
    const privateFile = NodePath.join(f.root, "private.md");
    NodeFS.writeFileSync(privateFile, "其他内容");
    NodeFS.symlinkSync(privateFile, file);
    NodeAssert.throws(() => startTrial(e, options(f, { once: true })));
    NodeAssert.equal(NodeFS.readFileSync(privateFile, "utf8"), "其他内容");
    NodeAssert.equal(e.snapshot().tickets.length, 0);
  },
);

NodeTest.test("memory improvements use the same conflict flow and reviewed binding", async (t) => {
  const f = fixture(t),
    e = f.engine(),
    file = NodePath.join(vault(f), "MEMORY.md");
  const row = await compare(f, { target: "MEMORY.md", adopt: "general" });
  NodeAssert.equal(f.ticket().kind, "memory.append");
  NodeFS.writeFileSync(file, "用户记录");
  await approveLive(e, row.root_job_id);
  NodeAssert.equal(NodeFS.readFileSync(file, "utf8"), "用户记录");
  NodeAssert.match(f.ticket().prompt, /用户记录/u);
  await approveLive(e, row.root_job_id);
  NodeAssert.match(NodeFS.readFileSync(file, "utf8"), /^用户记录\n.+Ref → 通用/u);
  NodeAssert.deepEqual(approvedRecipes(e, f.botId), []);
});

NodeTest.test(
  "Skill proposals share dry-run tool validation and publish only on actual approval",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      s = e.s;
    const row = await compare(f, { target: "skills/*.md", adopt: "domain" });
    NodeAssert.equal(f.ticket().kind, "skill.draft");
    NodeAssert.match(f.ticket().prompt, /Ref → 领域/u);
    NodeAssert.equal(e.snapshot().skills.length, 0);
    NodeAssert.equal(NodeFS.existsSync(NodePath.join(vault(f), "skills")), false);
    f.approve();
    await f.restart();
    const skills = f.engine().snapshot().skills;
    NodeAssert.equal(skills.length, 1);
    NodeAssert.equal(f.job(row.root_job_id).status, "completed");
    const skill = f.engine().s.get("SELECT * FROM bot_skills");
    NodeAssert.deepEqual(JSON.parse(skill.required_tools_json), ["provider.send"]);
    NodeAssert.equal(skill.max_risk_level, "L3");
    NodeAssert.match(
      NodeFS.readFileSync(NodePath.join(vault(f), skill.file_path_rel), "utf8"),
      /Ref → 领域/u,
    );
    NodeAssert.equal(f.sent.length, 0);
    NodeAssert.equal(s.db.isOpen, false);
  },
);

NodeTest.test(
  "routine proposal cannot touch its trigger or overwrite an intervening prompt edit",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      s = e.s;
    const id = e.routines.upsert(plan(f));
    const row = await compare(f, { target: "prompt_template", routineId: id });
    NodeAssert.equal(f.ticket().kind, "routine.prompt");
    e.routines.upsert(plan(f, { id, prompt: "按最新安排整理" }));
    const read = () => s.get("SELECT * FROM bot_routines WHERE routine_id=?", id);
    const before = read();
    await approveLive(e, row.root_job_id);
    NodeAssert.deepEqual(read(), before);
    NodeAssert.match(f.ticket().prompt, /按最新安排整理/u);
    await approveLive(e, row.root_job_id);
    const after = read();
    NodeAssert.match(after.prompt_template, /^按最新安排整理\n.+Ref → 组合/u);
    NodeAssert.deepEqual({ ...after, prompt_template: before.prompt_template }, { ...before });
    NodeAssert.equal(f.prepared, 0);
  },
);

NodeTest.test(
  "a trial is one cursor group even when all its children age out of the recent window",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      s = e.s;
    const row = await compare(f);
    const old = e.trackSnapshot();
    s.tx(() => {
      for (let i = 0; i < 36; i++) {
        const id = e.enqueue({ ...f.input, key: NodeCrypto.randomUUID() });
        e.stop(id, ++f.now);
      }
    });
    const latest = e.trackSnapshot(),
      data = latest.data;
    NodeAssert.equal(data.trials.length, 1);
    NodeAssert.deepEqual(data.trials[0].candidateIds, row.children.slice(1));
    const clientJobs = data.jobs.filter((j) => j.trialId === row.trial_id);
    NodeAssert.equal(clientJobs.length, 4);
    NodeAssert.equal(data.tickets[0].jobId, row.root_job_id);
    const report = getTrial(s, row.trial_id);
    NodeAssert.deepEqual(
      report.variants.map((v) => v.id),
      ["reference", "general", "domain", "combined"],
    );
    NodeAssert.equal(report.variants.at(-1).output, f.job(row.root_job_id).summary_md);
    NodeAssert.ok(!JSON.stringify(report).includes(f.ticket().token));
    NodeAssert.equal(
      s.events({ daemon_epoch: old.daemon_epoch, after_seq: old.cursor_seq }).resync_required,
      false,
    );
    const other = await compare(f, { adopt: "reference" });
    NodeAssert.equal(listTrials(s, { botId: f.botId, limit: 1 })[0].id, other.trial_id);
    NodeAssert.equal(listTrials(s, { beforeId: other.trial_id })[0].id, row.trial_id);
    NodeAssert.throws(() => listTrials(s, { beforeId: NodeCrypto.randomUUID() }));
    const prompt = f.ticket().prompt;
    f.now++;
    await approveLive(e, row.root_job_id);
    NodeAssert.equal(jobDetail(s, row.root_job_id).actions[0].preview, prompt);
    NodeAssert.equal(e.snapshot().tickets.length, 0);
    NodeAssert.equal(
      e.snapshot().jobs.find((j) => j.id === row.root_job_id).artifact,
      "EXPERIENCE.md",
    );
    s.run("UPDATE job_runs SET summary_md=? WHERE job_id=?", "不可信", row.ref_job_id);
    NodeAssert.throws(() => getTrial(s, row.trial_id));
  },
);

NodeTest.test(
  "bridge shares cursor with Needs You, filters private report fields, and never forwards a decision credential",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      events = [];
    const key = NodeCrypto.randomUUID();
    let notify, cursor;
    const desk = {
      extra: new Set(),
      emit: (event, data) =>
        events.push(JSON.parse(desktopPacket({ type: "desktop", event, data }))),
      rpc: {
        supportsBots: true,
        subscribe: (_method, from, next) => {
          notify = next;
          cursor = from;
          return () => {};
        },
        request: async (method, p) => {
          if (method === "jobs.getTrackSnapshot") return e.trackSnapshot();
          if (method === "jobs.listEventsSince") return e.s.events(p);
          if (method === "bots.setEvoEnabled") return { ok: true, id: setEvoEnabled(e, p) };
          if (method === "harness.startTrial") return { ok: true, id: startTrial(e, p) };
          if (method === "harness.listTrials")
            return listTrials(e.s, p).map((o) => ({ ...o, token: key }));
          if (method === "harness.getTrial") {
            const r = getTrial(e.s, p.trialId);
            return {
              ...r,
              summary: r.summary + "\ud800",
              decision_token: key,
              scope_json: key,
              variants: r.variants.map((o) => ({ ...o, token: key })),
            };
          }
          if (method === "harness.cancelTrial") {
            cancelTrial(e, p.trialId);
            return { ok: true };
          }
          if (method === "approvals.decide") return { ok: true, id: e.decide(p).jobId };
          NodeAssert.fail("unexpected operation");
        },
      },
    };
    const request = async (method, fields) => {
      const requestId = NodeCrypto.randomUUID();
      await handleBot(desk, { op: "bot", requestId, method, ...fields });
      const result = events.at(-1).data;
      NodeAssert.equal(result.requestId, requestId);
      return result;
    };
    const inbox = () => events.findLast((x) => x.event === "botInbox").data;
    await openBots(desk);
    NodeAssert.ok((await request("bots.updateUiSynth", { botId: f.botId, evo_enabled: 1 })).issue);
    await request("bots.setEvoEnabled", { botId: f.botId, generation: 1, enabled: true });
    NodeAssert.equal(inbox().bots[0].evo_enabled, 1);
    const id = (await request("harness.startTrial", options(f))).id;
    const root = trial(f, id).root_job_id;
    await e.active.get(root);
    const batch = e.s.events(cursor);
    await notify({ ...batch, events: batch.events.slice(-1) });
    const before = inbox();
    NodeAssert.equal(before.trials[0].status, "completed");
    NodeAssert.equal(before.tickets[0].jobId, root);
    NodeAssert.equal(before.jobs.filter((j) => j.trialId === id).length, 4);
    NodeAssert.equal(
      (await request("harness.listTrials", { botId: f.botId })).trialHistory[0].id,
      id,
    );
    const report = await request("harness.getTrial", { trialId: id });
    NodeAssert.ok(report.trial.summary.endsWith("\ufffd"));
    NodeAssert.equal(inbox(), before);
    for (const raw of [key, f.ticket().token, "scope_json", "decision_token"])
      NodeAssert.equal(JSON.stringify(events).includes(raw), false);
    const ticket = before.tickets[0];
    await request("approvals.decide", { ticketId: ticket.id, ref: ticket.ref, decision: "reject" });
    await notify(batch);
    NodeAssert.equal(inbox().tickets.length, 0);
    NodeAssert.equal(inbox().jobs.find((j) => j.id === root).status, "failed");
    const next = await request("harness.startTrial", options(f, { mode: "sequential" }));
    await request("harness.cancelTrial", { trialId: next.id });
    await e.active.get(trial(f, next.id).root_job_id);
    NodeAssert.equal(inbox().trials.find((x) => x.id === next.id).status, "cancelled");
    NodeAssert.equal(f.sent.length, 0);
  },
);

for (const point of ["pre-swap", "post-swap", "edit-before-swap", "independent-edits"]) {
  NodeTest.test(
    "EXPERIENCE crash at " + point + " never loses a human edit or duplicates evidence",
    async (t) => {
      const f = fixture(t);
      const e = f.engine(),
        dir = vault(f);
      const base = "用户原有经验\n",
        file = NodePath.join(dir, "EXPERIENCE.md");
      NodeFS.writeFileSync(file, base, { mode: 0o600 });
      const row = await compare(f),
        id = row.root_job_id;
      const target = base + JSON.parse(f.job(id).scope_json).offer.addition + "\n";
      f.approve();
      const a = e.s.tx(() =>
        claimAction(e.s, f.job(id), f.provider, f.action(id), "experience.append", f.now),
      );
      const stage = NodePath.join(dir, ".memory-" + a.action_id + ".tmp");
      const staged = point === "pre-swap",
        displaced = point === "edit-before-swap",
        ambiguous = point === "independent-edits";
      NodeFS.writeFileSync(stage, staged ? target : displaced || ambiguous ? "编辑一" : base, {
        mode: 0o600,
      });
      if (!staged) NodeFS.writeFileSync(file, ambiguous ? "编辑二" : target);
      for (let i = 0; i < 2; i++) {
        await f.restart();
        NodeAssert.equal(
          NodeFS.readFileSync(file, "utf8"),
          ambiguous ? "编辑二" : displaced ? "编辑一" : target,
        );
        NodeAssert.equal(
          f.job(id).status,
          ambiguous ? "needs_verification" : displaced ? "needs_approval" : "completed",
        );
        NodeAssert.equal(f.action(id).attempt_count, 1);
        NodeAssert.equal(f.sent.length, 0);
        if (ambiguous) {
          NodeAssert.equal(NodeFS.readFileSync(stage, "utf8"), "编辑一");
          NodeAssert.equal(f.action(id).status, "outcome_unknown");
          NodeAssert.deepEqual(approvedRecipes(f.engine(), f.botId), []);
          NodeAssert.throws(() => f.engine().verify(id, a.action_id, 1, "resend"));
        } else {
          NodeAssert.equal(NodeFS.existsSync(stage), false);
          if (displaced) {
            NodeAssert.equal(
              f.engine().s.get("SELECT status FROM approval_tickets WHERE ticket_id=?", a.ticket_id)
                .status,
              "conflict",
            );
            NodeAssert.notEqual(f.ticket().id, a.ticket_id);
            NodeAssert.match(f.ticket().prompt, /编辑一\n\+ 对照/u);
          } else {
            NodeAssert.equal(f.action(id).status, "confirmed_success");
            NodeAssert.deepEqual(approvedRecipes(f.engine(), f.botId).sort(), [
              "coverage",
              "dedupe",
            ]);
          }
        }
      }
    },
  );
}

NodeTest.test(
  "read-only probes preserve the full bounded multiline input over the sandbox pipe",
  async (t) => {
    const f = fixture(t);
    const draft = "- 甲\n".repeat(1024),
      material = "- 乙已核实。\n".repeat(512);
    const row = await compare(f, { draft, material, checks: ["乙"] });
    NodeAssert.equal(row.status, "completed");
    NodeAssert.equal(f.job(row.ref_job_id).summary_md, draft);
    NodeAssert.equal(row.adopted_variant, "combined");
    NodeAssert.equal(row.composed_md, "- 甲\n- 乙已核实。\n");
    NodeAssert.match(f.ticket().prompt, /重复 1,023→0/u);
    NodeAssert.match(row.contrast_summary_md, /1,024 行/u);
    NodeAssert.throws(() => startTrial(f.engine(), options(f, { once: true, draft: "原稿 1023" })));
    NodeAssert.equal(f.prepared, 0);
  },
);

NodeTest.test(
  "the production-minified worker is self-contained under Seatbelt for both rounds",
  async (t) => {
    const f = fixture(t),
      file = NodePath.join(f.root, "worker.mjs");
    const { build } = sdkRequire(process.cwd())("esbuild");
    await build({
      entryPoints: ["apps/sine/src/bot/sandbox.ts"],
      outfile: file,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node26",
      minify: true,
      keepNames: true,
    });
    const { Seatbelt: Packed } = await import(NodeURL.pathToFileURL(file).href);
    const sandbox = new Packed();
    t.after(() => sandbox.close());
    const source = { draft, material, checks, prior: [] };
    const root = vault(f);
    for (const [variant, k, prior] of [
      ["reference", 1, []],
      ["general", 1, []],
      ["domain", 1, []],
      ["domain", 2, []],
      ["reference", 1, ["coverage", "dedupe"]],
    ]) {
      const plan = prepareProbe({ ...source, prior }, variant, k);
      NodeAssert.equal(
        await sandbox.contrast(root, NodeCrypto.randomUUID(), plan),
        probeText(plan),
      );
    }
    NodeAssert.deepEqual(NodeFS.readdirSync(root), []);
  },
);

NodeTest.test(
  "labels alone do not substantiate a missing check even with a checklist marker",
  async (t) => {
    const f = fixture(t);
    const row = await compare(f, {
      draft: "清单",
      material: "- 范围\n1. 回退\n[ ] 检验\n- [x] 发布",
      checks: ["范围", "回退", "检验", "发布"],
    });
    NodeAssert.equal(row.adopted_variant, "reference");
    NodeAssert.equal(row.proposal_ticket_id, null);
    NodeAssert.equal(f.engine().snapshot().tickets.length, 0);
  },
);

NodeTest.test(
  "edited or unreceipted evidence cannot authorize a library write or subsequent reuse",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      s = e.s;
    const altered = await compare(f);
    s.run(
      "UPDATE harness_trials SET composed_md=? WHERE trial_id=?",
      "未通过实测的组合",
      altered.trial_id,
    );
    NodeAssert.throws(() => getTrial(s, altered.trial_id));
    e.decide(f.approval());
    NodeAssert.equal(f.job(altered.root_job_id).status, "blocked");
    NodeAssert.equal(
      s.get("SELECT status FROM approval_tickets WHERE ticket_id=?", altered.proposal_ticket_id)
        .status,
      "revoked",
    );
    NodeAssert.equal(actionsFor(s, altered.root_job_id).length, 0);
    const second = await compare(f, { target: "skills/*.md" });
    f.approve();
    s.run("UPDATE action_executions SET receipt_json=NULL WHERE job_id=?", second.ref_job_id);
    await f.restart();
    NodeAssert.equal(f.job(second.root_job_id).status, "blocked");
    NodeAssert.equal(f.engine().snapshot().skills.length, 0);
    NodeAssert.equal(NodeFS.existsSync(NodePath.join(vault(f), "skills")), false);
    const last = await compare(f);
    await approveLive(f.engine(), last.root_job_id);
    NodeAssert.equal(approvedRecipes(f.engine(), f.botId).length, 2);
    f.engine().s.run(
      "UPDATE harness_trials SET contrast_summary_md=? WHERE trial_id=?",
      "无依据的结论",
      last.trial_id,
    );
    NodeAssert.deepEqual(approvedRecipes(f.engine(), f.botId), []);
    NodeAssert.equal(f.sent.length, 0);
  },
);

NodeTest.test(
  "the macOS probe profile denies task reads, edits, forks and even loopback sockets",
  async (t) => {
    const f = fixture(t);
    const box = new Seatbelt();
    t.after(() => box.close());
    const root = vault(f);
    const sample = NodePath.join(root, "fixture.md");
    NodeFS.writeFileSync(sample, "虚构材料", { mode: 0o600 });
    // Exercise the exact probe profile with a fixed offline test program.
    // A missing path, unavailable command or refused socket is not a kernel denial.
    const program = String.raw`
    const fs = require("node:fs");
    const cp = require("node:child_process");
    const denied = (op) => {
      try { op(); } catch (err) {
        if (err.code === "EPERM" || err.code === "EACCES") return;
      }
      process.exit(19);
    };
    if (Object.keys(process.env).some(k=>!["PATH","__CF_USER_TEXT_ENCODING"].includes(k))) process.exit(20);
    denied(()=>fs.readFileSync("fixture.md"));
    denied(()=>fs.writeFileSync("new.md","fixture",{flag:"wx"}));
    denied(()=>fs.unlinkSync("fixture.md"));
    denied(()=>{const sub=cp.spawnSync(process.execPath,["-e","process.exit(0)"]);if(sub.error)throw sub.error;});
    const attempt = require("node:net").connect(9,"127.0.0.1");
    attempt.once("connect",()=>process.exit(21));
    attempt.once("error",err=>{
      denied(()=>{throw err;});
      process.stdout.write("isolated");
    });
   `;
    const result = await box.launch(
      root,
      NodeCrypto.randomUUID(),
      ["--no-addons", "--disallow-code-generation-from-strings", "-e", program],
      "contrast",
    );
    NodeAssert.equal(result, "isolated");
    NodeAssert.equal(NodeFS.readFileSync(sample, "utf8"), "虚构材料");
    NodeAssert.deepEqual(NodeFS.readdirSync(root), ["fixture.md"]);
  },
);

NodeTest.test(
  "only unambiguous flat leaves can improve a trial, including after reuse",
  async (t) => {
    const unsafe = [
      "- 甲组\n  - 核对附件\n- 乙组\n  - 核对附件",
      "- 打开报表\n  - 导出甲表\n- 打开报表\n  - 导出乙表",
      "1. 上午\n   - [ ] 提交\n2. 下午\n   - [ ] 提交",
      "- 检查\n- 检查\n  下一行",
      "- 负责人：\n- 负责人：",
      "- 第一步\n- 第一步",
      "- 复核\n- 复核\n\n  - 后续",
      "- 甲组\n  - 复核\n  - 复核",
      "- 复核\n- 复核\n  ```\n  示例\n  ```",
      "- 检查\n- 检查\n\n  下一行",
      "- 检查\n- 检查\n继续一次",
      "- [x] 确认\n- [x] 确认",
      "1. 检查\n2. 检查",
      "- 检查\n- 检查\n* 再试",
      "- 检查\n- 核对\n- 检查",
      "~~~\n- 保留\n- 保留\n~~~",
      "@@ -1,2 +1 @@\n- 删除\n- 删除\n+ 留下",
    ];
    for (const source of unsafe) {
      const p = { draft: source, checks: [], material: "", prior: ["dedupe"] };
      for (const variant of ["reference", "general", "domain", "combined"])
        NodeAssert.equal(probeText(prepareProbe(p, variant, 2)), source);
      NodeAssert.equal(observe(p, source).duplicates, 0);
      const lines = source.split("\n");
      lines.splice(1, 1);
      NodeAssert.equal(observe(p, lines.join("\n")).preserved, false);
    }
    const f = fixture(t),
      e = f.engine();
    const opts = { checks: [] };
    const trialRow = await compare(f, { ...opts, draft: unsafe[0] });
    NodeAssert.equal(trialRow.adopted_variant, "reference");
    NodeAssert.equal(f.ticket(), undefined);
    const flat = await compare(f, opts);
    NodeAssert.equal(flat.adopted_variant, "general");
    await approveLive(e, flat.root_job_id);
    NodeAssert.deepEqual(approvedRecipes(e, f.botId), ["dedupe"]);
    const later = await compare(f, { ...opts, draft: unsafe[0], adopt: "reference" });
    NodeAssert.equal(f.job(later.ref_job_id).summary_md, unsafe[0]);
    // Simulate an intact historical offer and receipt issued before the
    // structural evaluator. Its report stays readable but cannot teach.
    const job = f.job(flat.root_job_id),
      scope = JSON.parse(job.scope_json);
    NodeAssert.equal(validTrialProof(e.s, job), true);
    delete scope.offer.evaluator;
    const legacy = JSON.stringify(scope);
    e.s.run("UPDATE job_runs SET scope_json=? WHERE job_id=?", legacy, job.job_id);
    e.s.run(
      "UPDATE action_executions SET payload_json=json_set(payload_json,'$.scope',?) WHERE job_id=?",
      NodeCrypto.createHash("sha256").update(legacy).digest("hex"),
      job.job_id,
    );
    NodeAssert.ok(getTrial(e.s, flat.trial_id));
    NodeAssert.equal(validTrialProof(e.s, f.job(job.job_id)), false);
    NodeAssert.deepEqual(approvedRecipes(e, f.botId), []);
    NodeAssert.equal(f.ticket(), undefined);
    NodeAssert.equal(f.sent.length, 0);
  },
);

NodeTest.test(
  "a cold trial requires the exact live account, connection, provider and model",
  async (t) => {
    const f = fixture(t);
    await f.restart();
    const e = f.engine(),
      pinned = f.binding;
    for (const delta of [
      null,
      { account_stamp: "B" },
      { connection_stamp: "D" },
      { provider_id: "other" },
      { model_id: "fallback" },
    ]) {
      f.binding = delta && { ...pinned, ...delta };
      NodeAssert.throws(
        () => startTrial(e, options(f, { once: true })),
        (error) => safeIssue(error) === "无法核实原账号、连接或模型，任务已暂停。",
      );
      NodeAssert.equal(e.s.get("SELECT count(*) n FROM harness_trials").n, 0);
    }
    f.binding = pinned;
    NodeAssert.equal((await compare(f, { draft: "复查目录", checks: [] })).status, "completed");
    NodeAssert.equal(f.sent.length, 0);
  },
);

for (const scenario of [
  "full template",
  "protected wording",
  "combined cron",
  "combined fsevents",
]) {
  NodeTest.test("routine keeps measured reports without unsafe writes · " + scenario, async (t) => {
    const f = fixture(t),
      e = f.engine(),
      s = e.s;
    let fields;
    if (scenario.startsWith("combined")) {
      const source = f.run();
      await approveLive(e, source);
      const steps = "核".repeat(900);
      const skillId = saveSkill(
        s,
        { jobId: source, title: "核验", steps, required_tools: ["provider.send"] },
        f.now,
      );
      const files = scenario.endsWith("fsevents");
      fields = {
        skillId,
        trigger_type: files ? "fsevents" : "cron",
        prompt: "文".repeat(4096 - steps.length - 1 - (files ? 2 : 0)),
      };
      NodeAssert.throws(() =>
        e.routines.upsert(plan(f, { ...fields, prompt: fields.prompt + "文" })),
      );
    } else fields = { prompt: scenario === "full template" ? "文".repeat(3600) : "记录脚本说明" };
    const id = e.routines.upsert(plan(f, fields));
    const comparePrompt = () => compare(f, { target: "prompt_template", routineId: id });
    const read = () => s.get("SELECT * FROM bot_routines WHERE routine_id=?", id);
    const initial = read();
    const skipped = await comparePrompt();
    NodeAssert.equal(skipped.status, "completed");
    NodeAssert.equal(skipped.proposal_ticket_id, null);
    const report = getTrial(s, skipped.trial_id);
    NodeAssert.equal(report.variants.length, 4);
    NodeAssert.match(report.summary, /例程.+未写入/u);
    NodeAssert.deepEqual(read(), initial);
    e.routines.upsert(plan(f, { id }));
    const pending = await comparePrompt();
    NodeAssert.ok(pending.proposal_ticket_id);
    e.routines.upsert(plan(f, { id, ...fields }));
    const before = read();
    await approveLive(e, pending.root_job_id);
    NodeAssert.deepEqual(read(), before);
    NodeAssert.equal(
      s.get("SELECT status FROM approval_tickets WHERE ticket_id=?", pending.proposal_ticket_id)
        .status,
      "conflict",
    );
    NodeAssert.equal(f.action(pending.root_job_id).status, "cancelled");
    NodeAssert.equal(f.job(pending.root_job_id).status, "blocked");
    NodeAssert.equal(f.job(pending.root_job_id).error_code, "routine_prompt");
    NodeAssert.equal(getTrial(s, pending.trial_id).variants.length, 4);
    NodeAssert.equal(f.ticket(), undefined);
    NodeAssert.equal(
      s.get("SELECT count(*) n FROM action_executions WHERE status='outcome_unknown'").n,
      0,
    );
  });
}

NodeTest.test(
  "an oversized experience library disables reuse and offers, but keeps every read-only comparison",
  async (t) => {
    const f = fixture(t),
      e = f.engine(),
      file = NodePath.join(vault(f), "EXPERIENCE.md");
    const rule = e.routines.upsert(plan(f));
    const data = Buffer.alloc(16 * 1024 + 1, 0xff);
    NodeFS.writeFileSync(file, data, { mode: 0o600 });
    for (const target of ["EXPERIENCE.md", "MEMORY.md", "skills/*.md", "prompt_template"]) {
      const row = await compare(f, {
        target,
        ...(target === "prompt_template" ? { routineId: rule } : {}),
      });
      NodeAssert.equal(row.status, "completed");
      NodeAssert.equal(row.proposal_ticket_id, null);
      NodeAssert.equal(f.job(row.ref_job_id).summary_md, draft);
      NodeAssert.equal(f.job(row.root_job_id).status, "completed");
      NodeAssert.match(getTrial(e.s, row.trial_id).summary, /超过 16 KB.*仅保留对照报告/u);
    }
    NodeAssert.equal(f.ticket(), undefined);
    NodeAssert.deepEqual(NodeFS.readFileSync(file), data);
    NodeAssert.equal(f.sent.length, 0);
    NodeFS.unlinkSync(file);
    const outside = NodePath.join(f.root, "oversized.md");
    NodeFS.writeFileSync(outside, data);
    NodeFS.symlinkSync(outside, file);
    NodeAssert.throws(() => startTrial(e, options(f, { once: true })));
  },
);

for (const point of ["before approval", "during swap", "after swap crash", "foreign stage"]) {
  NodeTest.test("oversized EXPERIENCE edit preserves the editor inode · " + point, async (t) => {
    const f = fixture(t),
      e = f.engine(),
      dir = vault(f),
      file = NodePath.join(dir, "EXPERIENCE.md");
    const data = Buffer.alloc(16385, 0xff);
    NodeFS.writeFileSync(file, "原始版本\n", { mode: 0o600 });
    const row = await compare(f),
      id = row.root_job_id;
    const editor = NodePath.join(dir, "editor.md");
    NodeFS.writeFileSync(editor, data, { mode: 0o600 });
    const identity = NodeFS.statSync(editor).ino;
    if (point === "during swap") {
      const swap = e.exchangeMemory.exchange;
      let first = true;
      e.exchangeMemory.exchange = (...args) => {
        if (first) {
          first = false;
          NodeFS.renameSync(editor, file);
        }
        return swap(...args);
      };
      await approveLive(e, id);
    } else if (point === "before approval") {
      NodeFS.renameSync(editor, file);
      await approveLive(e, id);
    } else {
      f.approve();
      const action = e.s.tx(() =>
        claimAction(e.s, f.job(id), f.provider, f.action(id), "experience.append", f.now),
      );
      const stage = NodePath.join(dir, ".memory-" + action.action_id + ".tmp");
      if (point === "foreign stage") {
        NodeFS.renameSync(editor, file);
        NodeFS.writeFileSync(stage, "来自另一编辑器", { mode: 0o600 });
      } else {
        NodeFS.renameSync(editor, stage);
        NodeFS.writeFileSync(
          file,
          "原始版本\n" + JSON.parse(f.job(id).scope_json).offer.addition + "\n",
        );
      }
      await f.restart();
    }
    for (let i = 0; i < 2; i++) {
      const staged = NodeFS.readdirSync(dir).filter((n) => n.endsWith(".tmp"));
      NodeAssert.equal(NodeFS.statSync(file).ino, identity);
      NodeAssert.deepEqual(NodeFS.readFileSync(file), data);
      if (point === "foreign stage") {
        NodeAssert.equal(f.job(id).status, "needs_verification");
        NodeAssert.equal(staged.length, 1);
        NodeAssert.equal(
          NodeFS.readFileSync(NodePath.join(dir, staged[0]), "utf8"),
          "来自另一编辑器",
        );
      } else {
        NodeAssert.equal(f.job(id).status, "blocked");
        NodeAssert.equal(f.job(id).error_code, "experience_capacity");
        NodeAssert.equal(f.action(id).status, "cancelled");
        NodeAssert.equal(
          f
            .engine()
            .s.get("SELECT status FROM approval_tickets WHERE ticket_id=?", row.proposal_ticket_id)
            .status,
          "conflict",
        );
        NodeAssert.deepEqual(staged, []);
      }
      NodeAssert.equal(f.ticket(), undefined);
      if (!i) await f.restart();
    }
  });
}
