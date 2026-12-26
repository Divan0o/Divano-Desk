import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { prepareProbe, probeText, observe, improves } from "../apps/sine/src/bot/contrast.ts";
import { decodeTrial, decodeEvo } from "../apps/sine/src/bot/harnessInput.ts";
import { Seatbelt } from "../apps/sine/src/bot/sandbox.ts";
import { safeIssue } from "./macos/native/store.mjs";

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
