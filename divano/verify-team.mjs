// Offline only, invoked by TEAM=yes FIXTURE=yes node divano/verify.mjs.
// No provider executable, Google page or account is used in these scenarios.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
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
  const log = (path) => (NodeFS.existsSync(path) ? NodeFS.readFileSync(path, "utf8") : "");
  const codexInputs = () =>
    log(calls + ".inputs")
      .trim()
      .split("\n");
  const agyInputs = () =>
    log(trace)
      .split("\n")
      .filter((s) => s.includes('"session/prompt"'));
  const counts = () => [
    log(trace).split('"session/prompt"').length - 1,
    log(calls).split("turn/start").length - 1,
  ];
  const button = (name) => p.getByRole("button", { name, exact: true }).first();
  const goal = "为个人网站添加站内搜索";
  const plan =
    "@Antigravity\n实现搜索框与空状态，只修改 Search.tsx。\n@Codex\n实现关键词检索和测试，只修改 index.ts 和 index.test.ts。";
  const draftA = p.getByLabel("发给 Antigravity", { exact: true });
  const draftC = p.getByLabel("发给 Codex", { exact: true });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: "http://127.0.0.1:" + port,
  });
  await ctx.route("https://gemini.google.com/**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body:
        "<!doctype html><html lang='zh'><head><title>本地离线测试</title></head><body style='font:16px/1.8 system-ui;padding:48px'><strong>本地回放 · 模拟官网选区</strong><p>未选中的内容不能进入工作台</p><pre id='reply'>" +
        plan +
        "</pre><div contenteditable='true'></div></body></html>",
    }),
  );
  p.setDefaultTimeout(14000);
  const agy = p.locator('[data-product="agy"]');
  const needsSetup = !(await agy.innerText()).includes("已连接");
  if (needsSetup && !workspace) {
    await p.locator("[data-team-entry]").click();
    await p.getByLabel("这次要一起完成什么？").fill("首次连接的模拟群聊");
    await button("创建群聊").click();
    await button("导入 Gemini 回复").click();
    await p.getByLabel("Gemini 回复", { exact: true }).fill(plan);
    await button("确认导入").click();
    await draftC.waitFor();
    await draftC.fill("已编辑，先不派单");
    NodeAssert.equal(await button("整单发送").isDisabled(), true);
    await screenshot("未连接时暂缓整单");
    await button("去连接 Antigravity").click();
  }
  if (needsSetup) {
    if (workspace) await agy.click();
    await p.getByRole("button", { name: "登录", exact: true }).last().click();
    await p.waitForTimeout(3200);
    await p.keyboard.press("Escape");
    if (!workspace) {
      await draftC.waitFor();
      NodeAssert.equal(await draftC.inputValue(), "已编辑，先不派单");
      NodeAssert.deepEqual(counts(), [0, 0]);
      await button("取消").click();
      await button("归档群聊").click();
      await button("恢复群聊").waitFor();
      await button("返回任务看板").click();
      console.log(
        "PASS missing account holds entire round, retained draft after mock login, zero sends",
      );
    }
  }
  await p.waitForFunction(() =>
    document.querySelector('[data-product="agy"]')?.innerText.includes("已连接"),
  );
  await screenshot("工作台");
  await p.locator("[data-team-entry]").click();
  const input = p.getByLabel("这次要一起完成什么？");
  await input.waitFor();
  await screenshot("新群聊");
  await input.fill(goal);
  if (workspace) {
    await p.locator("[data-new-team]").getByRole("button", { name: "添加项目" }).click();
    await p
      .getByText(/^(本地文件夹|Local folder)$/)
      .first()
      .click();
    const pathInput = p.locator('input[role="combobox"]:visible').first();
    await pathInput.fill(workspace);
    await pathInput.press("Meta+Enter");
    await p.locator("[data-new-team]").getByText(workspace, { exact: true }).waitFor();
    NodeAssert.equal(await input.inputValue(), goal);
    await screenshot("已选择共用项目");
    console.log("PASS native project picker kept the room form and selected shared workspace");
  }
  await button("创建群聊").click();
  await button("准备分工提示").waitFor();
  await p
    .getByText(/在官网选中分工带回群聊/)
    .first()
    .waitFor();
  await screenshot("创建群聊");
  NodeAssert.deepEqual(counts(), [0, 0]);
  await button("准备分工提示").click();
  NodeAssert.match(await p.getByLabel("给 Gemini 的内容").inputValue(), /@Antigravity/);
  const web = ctx.waitForEvent("page", { timeout: 12000 });
  await button("复制并打开 Gemini").click();
  const g = await web;
  await g.waitForURL("https://gemini.google.com/**");
  await g.bringToFront();
  await g.waitForFunction(() => document.body.style.marginLeft === "250px", null, {
    timeout: 10000,
  });
  await g.locator("#reply").selectText();
  await g.waitForTimeout(350);
  await screenshot("官网选区回放", g);
  await g.mouse.click(107, 149);
  const imported = p.getByLabel("Gemini 回复", { exact: true });
  await imported.waitFor({ timeout: 5000 });
  NodeAssert.equal(await imported.inputValue(), plan);
  NodeAssert.equal(await g.locator('[contenteditable="true"]').innerText(), "");
  await p.bringToFront();
  await button("确认导入").click();
  await draftA.waitFor();
  NodeAssert.match(await draftA.inputValue(), /Search\.tsx/);
  NodeAssert.doesNotMatch(await draftA.inputValue(), /index\.test/);
  NodeAssert.match(await draftC.inputValue(), /index\.test/);
  NodeAssert.doesNotMatch(await draftC.inputValue(), /Search\.tsx/);
  await screenshot("核对整份计划");
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForTimeout(250);
  await screenshot("窄屏计划");
  await p.setViewportSize({ width: 1380, height: 874 });
  const send = button("整单发送");
  await send.click();
  await p.waitForTimeout(450);
  NodeAssert.equal(dialogs.length, 1);
  NodeAssert.match(dialogs[0], /Antigravity 和 Codex/);
  NodeAssert.deepEqual(counts(), [0, 0]);
  console.log("PASS official-site selection fixture, preview separated, cancel sends zero");
  const second = await ctx.newPage();
  second.setDefaultTimeout(12000);
  await second.goto(p.url(), { waitUntil: "domcontentloaded" });
  await second.getByRole("button", { name: "查看分工并派单" }).click();
  await second.getByLabel("发给 Codex", { exact: true }).waitFor();
  await p.bringToFront();
  setConfirm(true);
  await send.click();
  await p.locator('[data-round="plan"]').waitFor();
  const first = p.locator('[data-round="plan"]');
  await first.locator('[data-answer="codex"]').waitFor();
  const pending = button("前往审批");
  await pending.waitFor();
  NodeAssert.equal(dialogs.length, 2);
  NodeAssert.deepEqual(counts(), [1, 1]);
  await second
    .getByText(/旧预览已失效/)
    .first()
    .waitFor();
  NodeAssert.equal(await second.getByRole("button", { name: "整单发送", exact: true }).count(), 0);
  await second.close();
  console.log("PASS concurrent window preview expired, no accidental retry");
  NodeAssert.match(agyInputs()[0], /Search\.tsx/);
  NodeAssert.doesNotMatch(agyInputs()[0], /index\.test/);
  NodeAssert.match(codexInputs()[0], /index\.test/);
  NodeAssert.doesNotMatch(codexInputs()[0], /Search\.tsx/);
  console.log("PASS captured mock transport payloads contain only the intended task");
  await screenshot("审批与并行进度");
  console.log("PASS one affirmative decision -> exactly one prompt per assistant");
  async function deny() {
    await pending.click();
    await p
      .getByRole("button", { name: /拒绝|Reject|Decline|Deny/ })
      .first()
      .click();
    await p.getByText("hello from mock", { exact: true }).first().waitFor();
    await button("协作群聊").click();
    await p.locator("[data-team-feed]").waitFor();
  }
  await deny();
  await first.locator('[data-answer="antigravity"]').waitFor();
  NodeAssert.match(await first.innerText(), /hello from mock/);
  await screenshot("两位助手已回复");
  await button("转问 Codex").click();
  NodeAssert.match(await draftC.inputValue(), /> hello from mock/);
  await button("发送给 Codex").click();
  const follow = p.locator('[data-round="ask"] [data-answer="codex"]');
  await follow.waitFor();
  NodeAssert.match(await follow.innerText(), /第二轮回放已完成/);
  NodeAssert.deepEqual(counts(), [1, 2]);
  console.log(
    "PASS native approval/reject, assistant to assistant question, correct session resumed",
  );
  await button("交叉评审").click();
  NodeAssert.match(await draftC.inputValue(), /> hello from mock/);
  NodeAssert.match(await draftA.inputValue(), /> 第二轮回放已完成/);
  await screenshot("交叉评审");
  await send.click();
  const review = p.locator('[data-round="review"]');
  await review.locator('[data-answer="codex"]').waitFor();
  await pending.waitFor();
  await deny();
  await review.locator('[data-answer="antigravity"]').waitFor();
  NodeAssert.deepEqual(counts(), [2, 3]);
  NodeAssert.equal(dialogs.length, 4);
  NodeAssert.match(agyInputs().at(-1), /第二轮回放已完成/);
  NodeAssert.match(codexInputs().at(-1), /hello from mock/);
  await button("汇报给 Gemini").click();
  const body = await p.getByLabel("给 Gemini 的内容").inputValue();
  for (const label of [
    "Antigravity · 评审意见",
    "Codex · 评审意见",
    "Codex · 答疑",
    "hello from mock",
    "隔离回放已完成",
  ])
    NodeAssert.ok(body.includes(label));
  NodeAssert.doesNotMatch(body, /未选中的内容|Search\.tsx|index\.test/);
  await screenshot("汇报预览");
  await button("取消").click();
  await p.reload();
  await review.locator('[data-answer="antigravity"]').waitFor();
  await review.locator('[data-answer="codex"]').waitFor();
  NodeAssert.deepEqual(counts(), [2, 3]);
  await screenshot("群聊恢复");
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForTimeout(300);
  await screenshot("窄屏群聊");
  NodeAssert.ok(
    await p
      .locator("[data-team-discussion]")
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  );
  await p.setViewportSize({ width: 1380, height: 874 });
  console.log("PASS reciprocal review, redacted summary, reload persisted, no prompt replay");
  const download = p.waitForEvent("download", { timeout: 10000 });
  await button("导出群聊").click();
  const bundle = await download;
  NodeAssert.match(bundle.suggestedFilename(), /\.divanodesk$/u);
  const exported = NodeFS.readFileSync(await bundle.path());
  const saved = JSON.parse(exported.toString("utf8"));
  NodeAssert.ok(saved.room.entries.some((e) => e.kind === "review"));
  NodeAssert.doesNotMatch(exported.toString(), /#token=|sessionKey|local@example.invalid/);
  const savedKey = "divano:rooms:v1:" + saved.room.id;
  await p.evaluate((key) => {
    localStorage.removeItem(key);
    localStorage.removeItem("divano:gemini:v1");
  }, savedKey);
  await p.reload();
  await button("填入演练目标").click();
  NodeAssert.match(await input.inputValue(), /不读写文件/);
  const file = {
    name: bundle.suggestedFilename(),
    mimeType: "application/octet-stream",
    buffer: exported,
  };
  const roomFileInput = p.getByLabel("选择本机群聊文件");
  const importConfirmed = p.waitForEvent("dialog", {
    predicate: (d) => d.message().startsWith("导入群聊"),
    timeout: 7000,
  });
  await roomFileInput.setInputFiles(file);
  await importConfirmed;
  await review.locator('[data-answer="antigravity"]').waitFor();
  await review.locator('[data-answer="codex"]').waitFor();
  NodeAssert.deepEqual(counts(), [2, 3]);
  await screenshot("导入群聊后原评审仍在");
  await button("新建群聊").click();
  await roomFileInput.setInputFiles(file);
  await p
    .getByText(/这个群聊已在本机/)
    .first()
    .waitFor();
  await p
    .getByRole("button", { name: new RegExp(goal) })
    .last()
    .click();
  await review.locator('[data-answer="codex"]').waitFor();
  console.log(
    "PASS exported one room, manual import restored both reviews, duplicates blocked, zero replay",
  );
  const message = p.getByLabel("群聊消息", { exact: true });
  await message.fill("收件箱 test@Codex.dev\n> @Antigravity\n请总结");
  await button("预览群聊消息").click();
  await p.getByLabel("给 Gemini 的内容").waitFor();
  await button("取消").click();
  await message.fill("@Codex 单独审阅");
  await message.press("Enter");
  await draftC.waitFor();
  NodeAssert.equal(await draftA.count(), 0);
  await button("取消").click();
  await button("导入 Gemini 回复").click();
  await imported.fill(plan);
  await button("确认导入").click();
  await p
    .getByText(/这段回复已在群聊/)
    .first()
    .waitFor();
  await button("取消").click();
  NodeAssert.deepEqual(counts(), [2, 3]);
  console.log("PASS default Gemini, explicit mentions, duplicate plan blocked, no auto routing");
  await button("新建群聊").click();
  await input.fill("讨论新的目标");
  await button("创建群聊").click();
  await button("导入 Gemini 回复").click();
  await imported.fill("这个目标还需要进一步澄清。");
  await button("确认导入").click();
  await button("手动划分任务").click();
  NodeAssert.equal(await draftC.inputValue(), "");
  NodeAssert.equal(await draftA.inputValue(), "");
  NodeAssert.equal(await send.isDisabled(), true);
  await button("取消").click();
  NodeAssert.equal(await p.locator("[data-recipient]").count(), 0);
  // Exercise the alternate route people take when pasting a moderator's plan.
  await message.focus();
  await message.evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    el.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, plan);
  await imported.waitFor();
  NodeAssert.equal(await imported.inputValue(), plan);
  await screenshot("普通输入框识别分工");
  await button("取消").click();
  NodeAssert.equal(await message.inputValue(), plan);
  await message.press("Enter");
  await button("确认导入").click();
  await draftA.waitFor();
  NodeAssert.match(await draftA.inputValue(), /Search\.tsx/);
  NodeAssert.doesNotMatch(await draftA.inputValue(), /index\.test/);
  NodeAssert.match(await draftC.inputValue(), /index\.test/);
  NodeAssert.doesNotMatch(await draftC.inputValue(), /Search\.tsx/);
  await button("取消").click();
  NodeAssert.equal(await message.inputValue(), "");
  await message.fill("@Antigravity 先写流程\n@Codex 写异常");
  await message.press("Enter");
  await imported.waitFor();
  NodeAssert.equal(await draftC.count(), 0);
  await button("取消").click();
  NodeAssert.deepEqual(counts(), [2, 3]);
  console.log("PASS paste and Enter isolate tasks, ambiguous split blocked, no broadcast");
  const picker = p.getByLabel("切换群聊", { exact: true });
  await g.bringToFront();
  await g.mouse.click(105, 100);
  await p.waitForFunction(
    (goal) => document.querySelector('[aria-label="切换群聊"]')?.selectedOptions[0]?.label === goal,
    goal,
  );
  await p.bringToFront();
  await picker.selectOption({ label: "讨论新的目标" });
  await picker.selectOption({ label: goal });
  await review.locator('[data-answer="codex"]').waitFor();
  NodeAssert.deepEqual(counts(), [2, 3]);
  console.log(
    "PASS unstructured import, empty manual assignment blocked, direct Gemini room return, room switches isolated",
  );
  setConfirm(false);
  await button("归档群聊").click();
  await button("恢复群聊").waitFor();
  await p.reload();
  await button("恢复群聊").waitFor();
  NodeAssert.equal(await p.getByLabel("群聊消息", { exact: true }).count(), 0);
  await button("恢复群聊").click();
  await review.locator('[data-answer="codex"]').waitFor();
  await p.getByLabel("群聊消息", { exact: true }).waitFor();
  NodeAssert.deepEqual(counts(), [2, 3]);
  console.log("PASS archived room read-only after reload, restore does not repeat a turn");

  // This browser was created with a disposable profile and offline providers.
  // Insert exactly one failed delivery (new id, no corresponding server event).
  const stage = (name) => p.locator('[data-team-stage="' + name + '"]');
  await stage("summary").waitFor();
  const failedId = await p.evaluate((expectedPort) => {
    if (location.origin !== "http://127.0.0.1:42873" || expectedPort !== 42873)
      throw new Error("Only the local test profile is allowed");
    const host = document.querySelector("[data-team-discussion]").dataset.teamHost;
    const key = Object.keys(localStorage).find(
      (k) =>
        k.startsWith("divano:rooms:v1:") && JSON.parse(localStorage.getItem(k)).hostId === host,
    );
    const room = JSON.parse(localStorage.getItem(key));
    const packet = room.entries
      .findLast((e) => e.kind === "review")
      .packets.find((x) => x.to === "codex");
    packet.state = "failed";
    packet.messageId = crypto.randomUUID();
    room.revision = crypto.randomUUID();
    localStorage.setItem(key, JSON.stringify(room));
    return packet.messageId;
  }, port);
  await p.reload();
  await stage("check").waitFor();
  await button("仅重发给 Codex").click();
  await draftC.waitFor();
  NodeAssert.equal(await draftA.count(), 0);
  const cancelledRetry = p.waitForEvent("dialog", {
    predicate: (d) => d.message().includes("发送给"),
  });
  await button("发送给 Codex").click();
  await cancelledRetry;
  await p.locator('[data-team-panel="retry"] button:not([disabled])').last().waitFor();
  NodeAssert.deepEqual(counts(), [2, 3]);
  setConfirm(true);
  await button("发送给 Codex").click();
  await p.locator('[data-round="retry"] [data-answer="codex"]').waitFor();
  await stage("summary").waitFor();
  NodeAssert.equal(await button("仅重发给 Codex").count(), 0);
  NodeAssert.equal(
    await p.evaluate(
      (id) =>
        Object.keys(localStorage).some(
          (k) =>
            k.startsWith("divano:rooms:v1:") &&
            JSON.parse(localStorage.getItem(k)).entries.some(
              (e) => e.kind === "retry" && e.packets[0].retryOf === id,
            ),
        ),
      failedId,
    ),
    true,
  );
  NodeAssert.deepEqual(counts(), [2, 4]);
  await p.reload();
  await stage("summary").waitFor();
  await screenshot("仅重发失败项后恢复双人评审");
  NodeAssert.deepEqual(counts(), [2, 4]);
  console.log(
    "PASS partial failure, cancel sends zero, one linked retry, two replies after reload",
  );
  await first.getByRole("button", { name: "请 Codex 评审", exact: true }).click();
  await p.locator('[data-team-panel="single-review"]').waitFor();
  await button("发送给 Codex").click();
  await stage("reviewed").waitFor();
  NodeAssert.equal(await stage("reviewed").getAttribute("data-team-complete"), "1");
  NodeAssert.equal(await stage("reviewed").getAttribute("data-team-expected"), "1");
  NodeAssert.deepEqual(counts(), [2, 5]);
  await screenshot("单人评审完成");
  await p.reload();
  await stage("reviewed").waitFor();
  NodeAssert.deepEqual(counts(), [2, 5]);
  console.log("PASS single review 1/1 survives restart, no phantom second reviewer or resend");
  await button("返回任务看板").click();
  await verifyPlaybooks({ p, port, screenshot, setConfirm, counts, plan, workspace });
}
