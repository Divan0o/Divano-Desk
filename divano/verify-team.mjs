// Tests only use disposable profiles and the two bundled upstream fixtures.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import { verifyConnections, verifyQuota } from "./verify-connections.mjs";
import { verifyPlaybooks } from "./verify-playbooks.mjs";

export async function verifyTeam({
  ctx,
  p,
  port,
  screenshot,
  dialogs,
  calls,
  trace,
  workspace,
  setConfirm,
}) {
  NodeAssert.equal(process.env.FIXTURE, "yes");
  NodeAssert.equal(new URL(p.url()).origin, "http://127.0.0.1:42873");
  const log = (path) => (NodeFS.existsSync(path) ? NodeFS.readFileSync(path, "utf8") : "");
  const codex = () =>
    log(calls + ".inputs")
      .split("\n")
      .filter(Boolean);
  const agy = () =>
    log(trace)
      .split("\n")
      .filter((s) => s.includes('"session/prompt"'));
  const counts = () => [agy().length, codex().length];
  const btn = (name, scope = p) => scope.getByRole("button", { name, exact: true }).first();
  const field = (name, scope = p) => scope.getByLabel(name, { exact: true }).first();
  const panel = (name) => p.locator('[data-team-panel="' + name + '"]');
  const mode = (name) => p.locator('[data-mode="' + name + '"]');
  const check = p.locator("[data-confirm-send]");
  const input = field("消息");
  const preview = p.locator("[data-preview]");
  const cancel = async () => {
    await btn("取消", p.locator("[data-team-panel]").last()).click();
    await check.waitFor({ state: "hidden" });
  };
  const confirm = async () => {
    const before = dialogs.length;
    setConfirm(true);
    try {
      await check.click();
      await check.waitFor({ state: "hidden" });
    } finally {
      setConfirm(false);
    }
    NodeAssert.equal(dialogs.length, before + 1);
    NodeAssert.match(dialogs.at(-1), /^确认发送给/);
  };
  const current = () =>
    p.evaluate(() => {
      const id = location.hash.slice(6);
      return JSON.parse(
        localStorage.getItem("divano:rooms:v4:" + id) ??
          localStorage.getItem("divano:rooms:v3:" + id),
      );
    });
  const ready = async (kind, total, round = 0) => {
    const entry = p.locator('[data-round="' + kind + '"]').nth(round);
    await entry
      .locator('[data-complete="true"]')
      .nth(total - 1)
      .waitFor();
    NodeAssert.equal(await entry.locator("[data-answer]").count(), total);
    return entry;
  };
  const fresh = async () => {
    await p
      .locator("[data-desk-sidebar]")
      .getByRole("button", { name: /^新对话/ })
      .click();
    await input.waitFor();
  };
  const chooseProject = async () => {
    if (!workspace) return;
    const project = field("开发项目");
    if ((await project.locator("option").count()) === 1) {
      const before = await input.inputValue();
      await btn("添加项目").click();
      await p
        .getByText(/^(本地文件夹|Local folder)$/)
        .first()
        .click();
      const pathInput = p.locator('input[role="combobox"]:visible').first();
      await pathInput.fill(workspace);
      await pathInput.press("Meta+Enter");
      await p.waitForFunction(() => !!document.querySelector("[data-new-team] select")?.value);
      NodeAssert.equal(await input.inputValue(), before);
    } else await project.selectOption({ index: 1 });
    NodeAssert.ok((await project.inputValue()).length);
  };
  const chooseHost = async (member) => {
    await p.locator("[data-chair-picker]").click();
    const d = panel("chair");
    await d.waitFor();
    if (member) {
      await btn("请助手拆分或汇总", d).click();
      await btn(member, d).click();
      const select = field("模型", d);
      await p.waitForFunction(
        () => document.querySelector('[data-team-panel="chair"] select')?.value,
      );
      NodeAssert.ok(await select.inputValue());
      await screenshot("主持模型-" + member);
    } else await btn("我直接分配", d).click();
    await btn("应用", d).click();
    await d.waitFor({ state: "hidden" });
  };
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: "http://127.0.0.1:" + port,
  });
  p.setDefaultTimeout(16000);
  const agyCard = p.locator('[data-product="agy"]');
  if (!(await agyCard.innerText()).includes("已连接")) {
    if (!workspace) {
      await fresh();
      await mode("both").click();
      await input.fill("不应只发送给已连接的一方");
      await preview.click();
      await panel("follow").waitFor();
      NodeAssert.equal(await check.isDisabled(), true);
      await screenshot("未连接时整轮停下");
      await cancel();
      await btn("任务看板").click();
    }
    await agyCard.click();
    await p.getByRole("button", { name: "登录", exact: true }).last().click();
    await p.waitForTimeout(2700);
    await p.keyboard.press("Escape");
  }
  await p.waitForFunction(() =>
    document.querySelector('[data-product="agy"]')?.innerText.includes("已连接"),
  );
  await verifyQuota({ p, btn, screenshot });
  await screenshot("任务看板");
  NodeAssert.deepEqual(counts(), [0, 0]);
  await p.keyboard.press("Meta+n");
  await input.waitFor({ timeout: 4500 });
  await input.fill("确认新对话不会投递草稿");
  await input.press("Meta+n");
  await p.waitForFunction(() => document.querySelector("[data-desk-input]")?.value === "", null, {
    timeout: 4500,
  });
  NodeAssert.deepEqual(counts(), [0, 0]);
  console.log(
    "PASS new chat shortcut opens the multi-assistant composer and clears only a confirmed draft",
  );
  await input.fill("");
  const selector = field("切换模型");
  const optionFor = async (member) => {
    const entry = selector.locator('option[value^="' + member + ':"]:not(:disabled)').first();
    const value = await entry.getAttribute("value");
    NodeAssert.ok(value);
    return value;
  };
  NodeAssert.equal(await p.locator("[data-new-team] [data-avatar]").count(), 1);
  const initialModel = await optionFor("codex");
  NodeAssert.equal(await selector.inputValue(), initialModel);
  const altModel = await optionFor("antigravity");
  await input.fill("换模型保留这段草稿");
  await selector.selectOption(altModel);
  NodeAssert.equal(await input.inputValue(), "换模型保留这段草稿");
  await preview.click();
  NodeAssert.match(await panel("follow").innerText(), /Antigravity/u);
  await field("发给 小弦").waitFor();
  await cancel();
  await selector.selectOption(initialModel);
  NodeAssert.deepEqual(counts(), [0, 0]);
  NodeAssert.equal(await p.locator("[data-chair-picker]").innerText(), "主持 · 我");
  NodeAssert.equal(
    await p.locator("[data-product=gemini], iframe, [href*='gemini.google.com']").count(),
    0,
  );
  NodeAssert.doesNotMatch(
    await p.locator("[data-desk-home]").evaluate((node) => {
      // Antigravity advertises its own model names in the native picker.
      const copy = node.cloneNode(true);
      copy
        .querySelectorAll('optgroup[label="Antigravity"] option[value^="antigravity:"]')
        .forEach((el) => el.remove());
      return copy.textContent;
    }),
    /Gemini|官网|网页中转/iu,
  );
  await p.evaluate(() => {
    window.dispatchEvent(new CustomEvent("divano:navigate", { detail: "gemini" }));
    window.postMessage({ type: "DIVANO_GEMINI_REPLY", text: "不应带入" }, "*");
  });
  await input.fill("@Antigravity 只交给另一方");
  await input.press("Enter");
  await p.getByText("点名与所选助手不一致，请核对收件人。").waitFor();
  NodeAssert.equal(await check.count(), 0);
  await input.fill("@Antigravity\n只执行甲\n@Codex\n只执行乙");
  await input.press("Enter");
  await btn("分到两个输入框").click();
  NodeAssert.equal(await field("给 Antigravity").inputValue(), "只执行甲");
  NodeAssert.equal(await field("给 Codex").inputValue(), "只执行乙");
  await mode("both").click();
  await input.fill("一起梳理交付清单");
  await chooseProject();
  await preview.click();
  await panel("follow").waitFor();
  NodeAssert.equal(await panel("follow").locator("textarea").count(), 2);
  NodeAssert.equal(await field("发给 Codex").inputValue(), "一起梳理交付清单");
  await check.evaluate((el) => el.click());
  NodeAssert.equal(dialogs.filter((t) => t.includes("确认发送给")).length, 0);
  await check.click();
  await p.waitForTimeout(450);
  NodeAssert.match(dialogs.at(-1), /2 位助手/);
  NodeAssert.deepEqual(counts(), [0, 0]);
  await cancel();
  console.log(
    "PASS two destinations, wrong mention blocked, old bridge inert, synthetic click and cancelled prompt send nothing",
  );
  await btn("添加助手").click();
  await btn("设置 Codex").click();
  await field("思考强度").selectOption("high");
  await screenshot("Codex 思考强度");
  await btn("保存", p.locator("[role=dialog]").last()).click();
  await btn("新建助手").click();
  await field("助手名称").fill("异常验收");
  await field("助手职责").fill("专门复核边界情况");
  const model = await field("模型").inputValue();
  NodeAssert.ok(model);
  await field("思考强度").selectOption("low");
  await btn("脉冲波").click();
  await btn("浅紫").click();
  const portrait = p.locator('[data-locked="false"] [data-avatar="iris"][data-wave="pulse"]');
  await portrait.waitFor();
  NodeAssert.ok(await portrait.evaluate((el) => el.getAnimations({ subtree: true }).length > 0));
  await p.emulateMedia({ reducedMotion: "reduce" });
  NodeAssert.equal(await portrait.evaluate((el) => el.getAnimations({ subtree: true }).length), 0);
  await p.emulateMedia({ reducedMotion: "no-preference" });
  await screenshot("新建同账号助手");
  await btn("保存并加入").click();
  const chips = p.locator("[data-worker]");
  await chips.nth(2).waitFor();
  const extra = await chips.nth(2).getAttribute("data-worker");
  NodeAssert.equal(await chips.nth(2).getAttribute("aria-pressed"), "false");
  await btn("添加助手").click();
  await btn("置顶 异常验收").click();
  await btn("取消置顶 异常验收").waitFor();
  await btn("编辑 异常验收").click();
  await p.locator('[data-locked="true"] [data-avatar="iris"][data-wave="pulse"]').waitFor();
  NodeAssert.equal(await btn("正弦波").count(), 0);
  await btn("取消", p.locator("[role=dialog]").last()).click();
  await btn("完成", p.locator("[role=dialog]").last()).click();
  await chips.nth(2).click();
  await mode("split").click();
  await field("共同目标").fill("上线前还要检查什么？");
  await field("给 Antigravity").fill("甲专属：检查空白界面。");
  await field("给 Codex").fill("乙专属：复核数据规则。");
  await field("给 异常验收").fill("丙专属：检查网络超时。");
  await p.reload();
  NodeAssert.equal(await field("给 异常验收").inputValue(), "丙专属：检查网络超时。");
  NodeAssert.equal(await field("给 Codex").inputValue(), "乙专属：复核数据规则。");
  NodeAssert.equal(await p.locator('[data-worker][aria-pressed="true"]').count(), 3);
  NodeAssert.equal(!!(await field("开发项目").inputValue()), !!workspace);
  NodeAssert.deepEqual(counts(), [0, 0]);
  await p.waitForTimeout(280);
  NodeAssert.equal(await p.locator("[data-bot]").first().getAttribute("data-bot"), extra);
  const library = p.locator("[data-memory-library]");
  const saveTestNote = async (text) => {
    await field("记忆内容").fill(text);
    await btn("保存记忆").click();
    await library.getByText(text, { exact: true }).waitFor();
  };
  const removeTestNote = async () => {
    await btn("删除第 1 条记忆").click();
    await library.getByText(privateNote, { exact: true }).waitFor();
    setConfirm(true);
    try {
      await btn("删除第 1 条记忆").click();
    } finally {
      setConfirm(false);
    }
    await library.getByText("还没有记忆", { exact: true }).waitFor();
  };
  const privateNote = "只给丙的测试标记";
  await btn("助手记忆").click();
  await field("记忆所属助手").selectOption(extra);
  await btn("新增记忆").click();
  await saveTestNote(privateNote);
  await btn("完成", library).click();
  await p.reload();
  await field("给 异常验收").waitFor();
  await screenshot("三位独立分工");
  await preview.click();
  await panel("plan").waitFor();
  NodeAssert.equal(await panel("plan").locator("textarea").count(), 3);
  for (const [name, letter] of [
    ["Antigravity", "甲"],
    ["Codex", "乙"],
    ["异常验收", "丙"],
  ]) {
    const text = await field("发给 " + name).inputValue();
    NodeAssert.match(text, /上线前还要检查什么/);
    NodeAssert.deepEqual(text.match(/[甲乙丙]专属/gu), [letter + "专属"]);
    NodeAssert.equal(text.includes("专门复核边界情况"), name === "异常验收");
  }
  NodeAssert.equal((await panel("plan").innerText()).includes("同一个项目"), !!workspace);
  NodeAssert.equal(await p.locator("[data-memory-preview]").count(), 1);
  NodeAssert.equal(await field("带入 异常验收 的第 1 条记忆").isChecked(), true);
  await screenshot("三人核对");
  await confirm();
  NodeAssert.match(dialogs.at(-1), /3 位助手/);
  const first = await ready("plan", 3);
  NodeAssert.deepEqual(counts(), [2, 1]);
  const room = await current();
  NodeAssert.equal(agy().filter((line) => line.includes(privateNote)).length, 1);
  NodeAssert.ok(
    agy()
      .find((line) => line.includes(privateNote))
      .includes("丙专属"),
  );
  NodeAssert.ok(!JSON.stringify(room).includes(privateNote));
  NodeAssert.ok(!codex().join("").includes(privateNote));
  await btn("助手记忆").click();
  await field("记忆所属助手").selectOption(extra);
  await removeTestNote();
  await btn("完成", library).click();
  console.log(
    "PASS same-account recipient isolation, separate transport text and local receipts, explicit delete",
  );
  NodeAssert.equal(room.agents[0].model, model);
  NodeAssert.equal(room.agents[0].id, extra);
  const badge = p.locator('[data-bot="' + extra + '"] [data-avatar]');
  NodeAssert.equal(
    await badge.getAttribute("data-mood"),
    "done",
    "A named assistant's completed team task should reach the sidebar",
  );
  NodeAssert.equal(room.agents[0].face, "iris");
  NodeAssert.equal(room.agents[0].wave, "pulse");
  await btn("定位异常验收的任务 · 已回复").click();
  NodeAssert.equal(await p.locator("[data-recipient]:focus").getAttribute("data-recipient"), extra);
  NodeAssert.equal(room.agents[0].effort, "low");
  NodeAssert.equal(log(calls + ".effort").trim(), "high");
  NodeAssert.ok(
    log(trace)
      .split("\n")
      .some(
        (s) =>
          s.includes("thought_level") &&
          s.includes('"low"') &&
          s.includes("session/set_config_option"),
      ),
  );
  console.log("PASS Codex high and Antigravity low reach their respective mock runtimes");
  const turns = room.entries[0].packets;
  NodeAssert.equal(new Set(turns.map((x) => x.threadId)).size, 3);
  NodeAssert.equal(new Set(agy().map((line) => JSON.parse(line).params.sessionId)).size, 2);
  NodeAssert.equal(room.scratch, !workspace);
  if (workspace) NodeAssert.equal(room.workspace, workspace);
  NodeAssert.equal(agy().filter((m) => m.includes("乙专属")).length, 0);
  NodeAssert.equal(
    agy().filter(
      (m) => m.includes("丙专属") && m.includes("专门复核边界情况") && !m.includes("甲专属"),
    ).length,
    1,
  );
  NodeAssert.match(codex()[0], /乙专属/);
  NodeAssert.doesNotMatch(codex()[0], /丙专属|甲专属|专门复核边界情况/);
  await screenshot("多助手回复");
  console.log(
    "PASS three tasks, one decision, separate T3 threads, two distinct same-account ACP sessions and no cross-delivery",
  );
  const peer = panel("choose-peer");
  const pick = (id) => p.locator('[data-pick="' + id + '"]');
  await btn("交叉评审").click();
  await peer.waitFor();
  NodeAssert.equal(await peer.locator('[aria-pressed="true"]').count(), 0);
  await pick("codex").click();
  NodeAssert.equal(await btn("预览发送", peer).isDisabled(), true);
  await pick(extra).click();
  NodeAssert.equal(await pick("antigravity").isDisabled(), true);
  await screenshot("选择互评对象");
  await btn("预览发送", peer).click();
  await panel("review").waitFor();
  NodeAssert.equal(await panel("review").locator("textarea").count(), 2);
  NodeAssert.match(await field("发给 Codex").inputValue(), /异常验收/);
  NodeAssert.match(await field("发给 异常验收").inputValue(), /隔离回放已完成/);
  NodeAssert.equal(await field("发给 Antigravity").count(), 0);
  await confirm();
  await ready("review", 2);
  NodeAssert.deepEqual(counts(), [3, 2]);
  NodeAssert.equal(
    (await current()).entries[1].packets.find((t) => t.agentId === extra).threadId,
    turns.find((t) => t.agentId === extra).threadId,
  );
  await btn("转问", first.locator('[data-recipient="antigravity"]')).click();
  await pick(extra).click();
  await btn("预览发送", peer).click();
  await panel("ask").waitFor();
  NodeAssert.match(await field("发给 异常验收").inputValue(), /> hello from mock/);
  await confirm();
  const question = await ready("ask", 1);
  await btn("转交答复", question).click();
  await pick("codex").click();
  await btn("预览发送", peer).click();
  await confirm();
  await ready("answer", 1);
  NodeAssert.deepEqual(counts(), [4, 3]);
  await btn("汇总结果").click();
  const report = await field("汇总结果", panel("summary")).inputValue();
  NodeAssert.match(report, /异常验收/);
  NodeAssert.match(report, /评审意见/);
  NodeAssert.doesNotMatch(report, /甲专属|乙专属|丙专属|专门复核边界情况/);
  await screenshot("本机汇总");
  await p.keyboard.press("Escape");
  console.log(
    "PASS user-selected reciprocal reviewers, same-account Q&A, manual response, no incidental work in recap",
  );
  await chooseHost("Codex");
  await input.fill("为上线验收提出可单独完成的任务");
  await btn("拆分任务").click();
  await panel("outline").waitFor();
  NodeAssert.equal(await panel("outline").locator("textarea").count(), 1);
  const outline = await panel("outline").locator("textarea").inputValue();
  NodeAssert.match(outline, /不要指定收件人/);
  NodeAssert.doesNotMatch(outline, /丙专属|hello from mock|隔离回放/);
  await confirm();
  await ready("outline", 1);
  await btn("分配任务 1").waitFor();
  await screenshot("等待本人分配");
  NodeAssert.deepEqual(counts(), [4, 4]);
  const chaired = await current();
  NodeAssert.equal(chaired.chair.member, "codex");
  const chairId = chaired.entries.at(-1).packets[0].threadId;
  NodeAssert.ok(!turns.some((t) => t.threadId === chairId));
  await btn("分配任务 1").click();
  NodeAssert.equal(await btn("填入分工").isDisabled(), true);
  await pick("codex").click();
  await btn("填入分工").click();
  NodeAssert.match(await field("给 Codex").inputValue(), /整理交互清单/);
  NodeAssert.equal(await field("给 异常验收").count(), 0);
  await btn("分配任务 2").click();
  await pick(extra).click();
  await btn("填入分工").click();
  NodeAssert.match(await field("给 异常验收").inputValue(), /核对异常路径/);
  NodeAssert.deepEqual(counts(), [4, 4]);
  await preview.click();
  await panel("plan").waitFor();
  NodeAssert.doesNotMatch(await field("发给 Codex").inputValue(), /核对异常路径/);
  await confirm();
  await ready("plan", 2, 1);
  const workerTurn = (await current()).entries.at(-1).packets.find((t) => t.to === "codex");
  NodeAssert.equal(workerTurn.threadId, turns.find((t) => t.to === "codex").threadId);
  NodeAssert.notEqual(workerTurn.threadId, chairId);
  NodeAssert.deepEqual(counts(), [5, 5]);
  await chooseHost("Antigravity");
  await btn("主持汇总").click();
  await panel("digest").waitFor();
  const digest = await panel("digest").locator("textarea").inputValue();
  NodeAssert.match(digest, /异常验收/);
  NodeAssert.match(digest, /隔离回放已完成/);
  NodeAssert.doesNotMatch(digest, /整理交互清单|尚未分配的任务建议|甲专属/);
  await confirm();
  await ready("digest", 1);
  const summary = (await current()).entries.at(-1).packets[0];
  NodeAssert.equal(summary.to, "antigravity");
  NodeAssert.ok(!turns.some((t) => t.threadId === summary.threadId));
  await chooseHost(null);
  NodeAssert.deepEqual(counts(), [6, 5]);
  NodeAssert.equal((await current()).chair, undefined);
  await p.reload();
  await ready("digest", 1);
  await ready("plan", 3);
  await ready("review", 2);
  await ready("outline", 1);
  NodeAssert.deepEqual(counts(), [6, 5]);
  console.log(
    "PASS chair only suggests; manual task assignments; chair works in own development thread; chair switch, scoped digest, reload without replay",
  );
  // A preview is scoped to a revision. Change the saved record from another window.
  const before = counts();
  await input.fill("过期预览不能派单");
  await preview.click();
  await panel("follow").waitFor();
  const other = await ctx.newPage();
  await other.goto(p.url(), { waitUntil: "domcontentloaded" });
  const editId = room.id;
  await other.evaluate((id) => {
    const key = "divano:rooms:v3:" + id;
    const old = JSON.parse(localStorage.getItem(key));
    old.revision = crypto.randomUUID();
    localStorage.setItem(key, JSON.stringify(old));
  }, editId);
  await other.close();
  await p.bringToFront();
  await check.click();
  await panel("follow").getByRole("alert").waitFor();
  NodeAssert.deepEqual(counts(), before);
  await cancel();
  await input.fill("");
  await btn("归档对话").click();
  await p.locator("[data-team-archived=true]").waitFor();
  NodeAssert.equal(await preview.count(), 0);
  await p.reload();
  await p.locator("[data-team-archived=true]").waitFor();
  await btn("恢复对话").click();
  await input.waitFor();
  NodeAssert.deepEqual(counts(), before);
  // A failed packet with no server receipt permits only one identical, explicitly reviewed retry.
  const failed = await p.evaluate((id) => {
    const key = "divano:rooms:v3:" + id;
    const rec = JSON.parse(localStorage.getItem(key));
    const t = rec.entries.find((e) => e.kind === "plan").packets.find((p) => p.to === "codex");
    const failed = {
      ...t,
      messageId: crypto.randomUUID(),
      state: "failed",
      body: "单独重发的离线任务",
    };
    rec.entries.push({
      kind: "follow",
      id: crypto.randomUUID(),
      time: Date.now(),
      text: failed.body,
      packets: [failed],
    });
    rec.revision = crypto.randomUUID();
    localStorage.setItem(key, JSON.stringify(rec));
    return failed.messageId;
  }, editId);
  await p.reload();
  await btn("仅重发给 Codex").click();
  await panel("retry").waitFor();
  NodeAssert.equal(await panel("retry").locator("textarea").count(), 1);
  NodeAssert.equal(
    await panel("retry")
      .locator("textarea")
      .evaluate((el) => el.readOnly),
    true,
  );
  const stopped = p.waitForEvent("dialog", {
    predicate: (d) => d.message().includes("确认发送给"),
  });
  await check.click();
  await stopped;
  NodeAssert.deepEqual(counts(), before);
  await confirm();
  await ready("retry", 1);
  NodeAssert.equal((await current()).entries.at(-1).packets[0].retryOf, failed);
  NodeAssert.deepEqual(counts(), [6, 6]);
  NodeAssert.equal(await btn("仅重发给 Codex").count(), 0);
  const exportFile = p.waitForEvent("download");
  await btn("导出对话").click();
  const file = await exportFile;
  const buffer = NodeFS.readFileSync(await file.path());
  const record = JSON.parse(buffer);
  NodeAssert.equal(record.format, "divano-desk/room/2");
  NodeAssert.ok(!("chair" in record.room));
  NodeAssert.doesNotMatch(buffer.toString(), /hostId|authToken|permissions|gemini\.google\.com/);
  await fresh();
  const importFile = async () =>
    field("选择本机对话文件").setInputFiles({
      name: file.suggestedFilename(),
      mimeType: "application/octet-stream",
      buffer,
    });
  await importFile();
  await p
    .getByText(/已在本机，未覆盖/)
    .first()
    .waitFor();
  await p.evaluate((id) => localStorage.removeItem("divano:rooms:v3:" + id), editId);
  await p.reload();
  await input.waitFor();
  await importFile();
  await ready("retry", 1);
  NodeAssert.deepEqual(counts(), [6, 6]);
  console.log(
    "PASS stale previews blocked, archive and restore, one-off retry, scoped export, duplicate refusal and local import without replay",
  );
  // The original stored record remains byte-identical through the v1 read-only migration.
  const old = await p.evaluate((id) => {
    const r = JSON.parse(localStorage.getItem("divano:rooms:v3:" + id));
    const uuid = () => crypto.randomUUID();
    const legacy = {
      ...r,
      id: uuid(),
      revision: uuid(),
      hostId: uuid(),
      goal: "旧版对话验证",
      entries: [
        {
          id: uuid(),
          kind: "host",
          time: Date.now(),
          text: "历史主持私有指令绝不能进新对话",
          packets: [],
        },
        {
          id: uuid(),
          kind: "plan",
          time: Date.now(),
          text: "旧版分工详情",
          packets: [
            {
              from: "gemini",
              to: "codex",
              state: "sent",
              body: "历史主持私有指令",
              messageId: uuid(),
              threadId: uuid(),
            },
          ],
        },
      ],
    };
    delete legacy.agents;
    const key = "divano:rooms:v1:" + legacy.id;
    const raw = JSON.stringify(legacy);
    localStorage.setItem(key, raw);
    return { id: legacy.id, key, raw };
  }, editId);
  await p.reload();
  await p.locator('[data-conversation="team-' + old.id + '"]').click();
  const history = p.locator('[data-team-stage="history"]');
  await history.waitFor();
  NodeAssert.doesNotMatch(await history.innerText(), /历史主持私有指令|Gemini/iu);
  NodeAssert.equal(
    await history.locator("[data-preview],[data-chair-picker],[data-cross-review]").count(),
    0,
  );
  await btn("归档对话", history).click();
  await btn("恢复对话", history).click();
  NodeAssert.equal(await p.evaluate((key) => localStorage.getItem(key), old.key), old.raw);
  NodeAssert.deepEqual(counts(), [6, 6]);
  await fresh();
  await verifyPlaybooks({
    p,
    port,
    screenshot,
    counts,
    ready,
    confirm,
    current,
    chooseProject,
    btn,
    field,
    panel,
    preview,
    workspace,
  });
  // Starting directly with a chair must also leave every assignment to the owner.
  const start = counts();
  await fresh();
  await chooseProject();
  await chooseHost("Codex");
  await input.fill("为上线验收提出可单独完成的任务");
  await btn("拆分任务").click();
  await panel("outline").waitFor();
  await confirm();
  await ready("outline", 1);
  await btn("分配任务 1").waitFor();
  NodeAssert.equal(await p.locator("[data-worker][aria-pressed=true]").count(), 0);
  await p.reload();
  await ready("outline", 1);
  NodeAssert.equal(await p.locator("[data-worker][aria-pressed=true]").count(), 0);
  NodeAssert.deepEqual(counts(), [start[0], start[1] + 1]);
  await btn("分配任务 1").click();
  await pick("codex").click();
  await btn("填入分工").click();
  await preview.click();
  await panel("plan").waitFor();
  NodeAssert.equal(await panel("plan").locator("textarea").count(), 1);
  await confirm();
  await ready("plan", 1);
  const initialEntries = (await current()).entries;
  NodeAssert.equal(initialEntries.length, 2);
  NodeAssert.notEqual(initialEntries[0].packets[0].threadId, initialEntries[1].packets[0].threadId);
  NodeAssert.deepEqual(counts(), [start[0], start[1] + 2]);
  console.log(
    "PASS first-turn chair, reload with no recipients, one manually assigned developer and separate thread",
  );
  await verifyConnections({
    p,
    btn,
    field,
    fresh,
    chooseProject,
    counts,
    input,
    preview,
    confirm,
    check,
    ready,
    current,
    chooseHost,
    screenshot,
  });
  await fresh();
  await chooseProject();
  const prior = counts();
  const submitDirect = async (model, text, idx) => {
    await selector.selectOption(model);
    await input.fill(text);
    await preview.click();
    await panel("follow").waitFor();
    await confirm();
    await ready("follow", 1, idx);
    NodeAssert.equal(await selector.inputValue(), model);
    const r = await current();
    NodeAssert.equal(r.direct, true);
    NodeAssert.equal(r.agents.length, 1);
    const [item] = r.entries[idx].packets;
    NodeAssert.equal(item.to + ":" + item.chatModel, model);
    return item;
  };
  const one = await submitDirect(initialModel, "甲模型的单聊草稿", 0);
  const two = await submitDirect(altModel, "乙模型只收到这段文字", 1);
  const apiChoice = await optionFor("api");
  const three = await submitDirect(apiChoice, "第三方收到独立消息", 2);
  const last = await submitDirect(initialModel, "切回甲模型", 3);
  NodeAssert.equal((await p.evaluate(() => window.fixtureDispatches)).at(-1).history.length, 0);
  NodeAssert.equal(new Set([one.threadId, two.threadId, three.threadId]).size, 3);
  NodeAssert.equal(last.threadId, one.threadId);
  NodeAssert.deepEqual(counts(), [prior[0] + 1, prior[1] + 2]);
  NodeAssert.ok(!agy().at(-1).includes("甲模型的单聊草稿"));
  NodeAssert.ok(!codex().at(-1).includes("乙模型只收到这段文字"));
  await screenshot("同一助手切换模型");
  await selector.selectOption(altModel);
  await input.fill("刷新后仍应停在乙模型");
  await p.reload();
  await ready("follow", 1, 3);
  NodeAssert.equal(await selector.inputValue(), altModel);
  NodeAssert.equal(await input.inputValue(), "刷新后仍应停在乙模型");
  NodeAssert.equal(await p.locator('[data-direct-chat] [data-avatar="fern"]').count(), 4);
  await btn("与异常验收对话").click();
  await selector.waitFor();
  NodeAssert.equal(await input.inputValue(), "");
  NodeAssert.equal(await p.locator("[data-new-team] [data-avatar]").count(), 1);
  await btn("与小弦对话").click();
  await ready("follow", 1, 3);
  NodeAssert.equal(await input.inputValue(), "刷新后仍应停在乙模型");
  NodeAssert.deepEqual(counts(), [prior[0] + 1, prior[1] + 2]);
  console.log(
    "PASS direct assistant chat, independent histories, model selection, reload, cancel and draft retention",
  );
  await input.fill("读取本机练习窗口 · sine-qa-approval");
  await preview.click();
  await confirm();
  const step = p.locator("[data-computer-step]");
  await step.waitFor();
  NodeAssert.match(await step.innerText(), /读取窗口控件.+local\.sine\.actionlab/u);
  NodeAssert.equal(await btn("本次 Codex 会话允许", step).count(), 0);
  const pauseBadge = p.locator('[data-bot] [data-avatar][data-mood="waiting"]');
  await pauseBadge.locator("[data-pause]").waitFor();
  NodeAssert.equal(
    await pauseBadge.evaluate((el) => el.getAnimations({ subtree: true }).length),
    0,
  );
  await p.locator("[data-attention]").waitFor();
  await btn("查看小弦的状态").click();
  NodeAssert.equal(await p.locator("[data-recipient]:focus [data-computer-step]").count(), 1);
  await screenshot("聊天内电脑操作");
  const once = btn("只允许这一步", step);
  await once.evaluate((b) => b.click());
  NodeAssert.equal(await once.isDisabled(), false);
  await btn("拒绝", step).click();
  const cardReply = await ready("follow", 1, 4);
  NodeAssert.match(await cardReply.innerText(), /fixture_no/u);
  await step.waitFor({ state: "hidden" });
  console.log(
    "PASS genuine ACP permission protocol with simulated peer; only the visible human decision reached it",
  );
  await selector.selectOption(initialModel);
  await input.fill("读取练习窗口 · sine-qa-codex-card");
  await preview.click();
  await confirm();
  const codexCard = p.locator("[data-computer-step]");
  await codexCard.waitFor();
  await btn("本次 Codex 会话允许", codexCard).waitFor();
  await screenshot("Codex 电脑工具审批");
  await btn("本次 Codex 会话允许", codexCard).click();
  NodeAssert.match(dialogs.at(-1), /允许 Codex 在本次会话内/u);
  await btn("只允许这一步", codexCard).click();
  const codexReply = await ready("follow", 1, 5);
  NodeAssert.match(await codexReply.innerText(), /模拟单次允许已收到/u);
  await codexCard.waitFor({ state: "hidden" });
  console.log(
    "PASS simulated Codex permission with session option cancelled and explicit once decision",
  );
  await btn("存为小弦的记忆", codexReply).click();
  NodeAssert.match(await field("记忆内容").inputValue(), /模拟单次允许/u);
  await saveTestNote("我喜欢先看异常");
  await btn("编辑第 1 条记忆").click();
  const edited = "先给结论，再列出验证步骤。";
  await saveTestNote(edited);
  await screenshot("助手记忆与出处");
  await library.getByRole("button", { name: /^查看出处/ }).click();
  await library.waitFor({ state: "hidden" });
  await codexReply.locator("[data-recipient]:focus").waitFor({ state: "visible" });
  await p.reload();
  await ready("follow", 1, 5);
  await selector.selectOption(initialModel);
  await input.fill("按保存的偏好回答");
  await preview.click();
  const selectedMemory = field("带入 小弦 的第 1 条记忆");
  NodeAssert.ok(await selectedMemory.isChecked());
  await confirm();
  await ready("follow", 1, 6);
  NodeAssert.ok(codex().at(-1).includes(edited));
  NodeAssert.ok(!JSON.stringify(await current()).includes(edited));
  const beforeSwitch = counts();
  await selector.selectOption(altModel);
  await btn("助手记忆").click();
  await btn("编辑第 1 条记忆").click();
  await saveTestNote(edited + "只使用本轮资料。");
  await library.getByText("发送前需确认", { exact: true }).waitFor();
  await btn("完成", library).click();
  await input.fill("只交接选中的内容");
  await preview.click();
  NodeAssert.equal(await selectedMemory.isChecked(), false);
  NodeAssert.ok(await check.isDisabled());
  await selectedMemory.check();
  NodeAssert.ok(await check.isDisabled());
  await screenshot("切换模型重新确认记忆");
  await btn("确认带入所选").click();
  await check.click();
  await cancel();
  NodeAssert.deepEqual(counts(), beforeSwitch);
  await preview.click();
  NodeAssert.equal(await selectedMemory.isChecked(), false);
  await selectedMemory.check();
  await btn("确认带入所选").click();
  await confirm();
  await ready("follow", 1, 7);
  NodeAssert.ok(agy().at(-1).includes(edited));
  await selector.selectOption(apiChoice);
  await input.fill("本次不给 API 记忆");
  await preview.click();
  NodeAssert.ok(await check.isDisabled());
  await btn("这次不带").click();
  await confirm();
  await ready("follow", 1, 8);
  const dispatched = () => p.evaluate(() => window.fixtureDispatches.at(-1));
  NodeAssert.ok(!JSON.stringify(await dispatched()).includes(edited));
  await input.fill("这次同意给 API");
  await preview.click();
  await selectedMemory.check();
  await btn("确认带入所选").click();
  await confirm();
  const busyWave = p.locator(
    '[data-bot] [data-avatar][data-mood="running"] [data-action-wave="true"]',
  );
  await busyWave.waitFor();
  await p.waitForFunction(() => typeof window.fixtureComplete === "function");
  const runningId = (await current()).entries[9].packets[0].threadId;
  NodeAssert.deepEqual(
    await busyWave.evaluate((el, thread) => {
      const pulse = (detail) =>
        window.dispatchEvent(new CustomEvent("sine:computer-beat", { detail }));
      pulse("not-the-active-thread");
      const before = el.getAnimations().length;
      pulse(thread);
      return [before, el.getAnimations().length];
    }, runningId),
    [0, 1],
  );
  await screenshot("任务中的波形");
  await p.evaluate(() => window.fixtureComplete());
  await ready("follow", 1, 9);
  await busyWave.waitFor({ state: "detached" });
  NodeAssert.ok((await dispatched()).body.includes(edited));
  await input.fill("不要在历史里重复发送");
  await preview.click();
  NodeAssert.ok(await selectedMemory.isChecked());
  await btn("这次不带").click();
  await confirm();
  await ready("follow", 1, 10);
  NodeAssert.ok(!JSON.stringify(await dispatched()).includes(edited));
  await input.fill("失效的旧核对页");
  await preview.click();
  NodeAssert.ok(await selectedMemory.isChecked());
  await p.evaluate(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith("sine:memory:v1:")) localStorage.removeItem(key);
  });
  const countDialogs = dialogs.length;
  await check.click();
  await panel("follow")
    .getByText(/模型或记忆已变化/u)
    .waitFor();
  NodeAssert.equal(dialogs.length, countDialogs);
  await cancel();
  await preview.click();
  NodeAssert.equal(await p.locator("[data-memory-preview]").count(), 0);
  await cancel();
  console.log(
    "PASS user-saved and edited memories, source links, reload, deliberate switch and cancellation, API history, stale memory revocation",
  );
  NodeAssert.equal(ctx.pages().length, 1);
  NodeAssert.ok(!log(calls).includes("thread/sample"));
}
