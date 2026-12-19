// Called only from the loopback fixture with fake CLI/ACP providers.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";

export async function verifyPlaybooks({
  p,
  port,
  screenshot,
  setConfirm,
  counts,
  plan,
  workspace,
}) {
  NodeAssert.equal(port, 42873);
  NodeAssert.equal(new URL(p.url()).origin, "http://127.0.0.1:42873");
  const initial = counts();
  const next = [initial[0] + 1, initial[1] + 1];
  setConfirm(false);
  const button = (name) => p.getByRole("button", { name, exact: true }).first();
  const field = (name) => p.getByLabel(name, { exact: true }).first();
  const panel = (name) => p.locator('[data-team-panel="' + name + '"]');
  const stage = (name) => p.locator('[data-team-stage="' + name + '"]');
  const goal = field("这次要一起完成什么？");
  const draftA = field("发给 Antigravity");
  const draftC = field("发给 Codex");
  const notes = async () =>
    p.evaluate(() =>
      Object.keys(localStorage)
        .filter((k) => k.startsWith("divano:playbook:v1:"))
        .map((k) => JSON.parse(localStorage.getItem(k))),
    );
  const current = async () =>
    p.evaluate(() => JSON.parse(localStorage.getItem("divano:rooms:v1:" + location.hash.slice(6))));
  const teamName = "每周产品核对";
  const goal1 = "本周目标，不应进入模板";
  const mode = workspace ? "none" : "codex";
  const tasks = ["检查主界面", "核对数据链路"];
  const accept = "每个结论都有可复现的步骤。";
  await p.locator("[data-playbooks-entry]").click();
  await panel("library").waitFor();
  await button("资料研究").click();
  await panel("library").getByText("Codex 评审", { exact: true }).waitFor();
  await button("产品开发").click();
  await screenshot("团队与流程");
  for (const size of [
    { width: 920, height: 560 },
    { width: 390, height: 844 },
  ]) {
    await p.setViewportSize(size);
    const action = button("使用此团队");
    await action.waitFor();
    const visible = await action.evaluate((element) => {
      const pos = element.getBoundingClientRect();
      return pos.x >= 0 && pos.right <= window.innerWidth && pos.bottom <= window.innerHeight;
    });
    NodeAssert.ok(visible);
    NodeAssert.ok(await panel("library").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    if (size.width === 390) await screenshot("窄屏团队与流程");
  }
  await p.setViewportSize({ width: 1380, height: 874 });
  await button("另存为团队").click();
  await field("团队名称").fill(teamName);
  await field("收尾方式").selectOption(mode);
  await field("Gemini 职责").fill("主持每周核对");
  await field("Antigravity 职责").fill(tasks[0]);
  await field("Codex 职责").fill(tasks[1]);
  await field("流程清单").fill("确认范围\n检查证据\n确认范围");
  await field("验收标准").fill(accept);
  await screenshot("编辑职责与流程");
  await button("保存团队").click();
  await panel("library").getByText("团队已保存到本机。").waitFor();
  await p.reload();
  await button(teamName).waitFor();
  const download = p.waitForEvent("download");
  await button("导出团队").click();
  const bundle = await download;
  NodeAssert.match(bundle.suggestedFilename(), /\.divanoteam$/u);
  const file = NodeFS.readFileSync(await bundle.path());
  NodeAssert.deepEqual(JSON.parse(file).book, (await notes())[0].book);
  await p.locator('input[aria-label="选择本机团队文件"]').setInputFiles({
    name: bundle.suggestedFilename(),
    mimeType: "application/octet-stream",
    buffer: file,
  });
  NodeAssert.equal(await field("团队名称").inputValue(), teamName);
  await button("保存团队").click();
  await p.getByText("已保存同名团队，请改名或编辑原团队。").waitFor();
  NodeAssert.equal((await notes()).length, 1);
  await button("取消").click();
  console.log(
    "PASS team-only export and import preview, duplicate name cannot overwrite local work",
  );
  await button("使用此团队").click();
  await goal.fill(goal1);
  NodeAssert.equal(await field("群聊开发项目").inputValue(), "");
  await button("创建群聊").click();
  await button("按已存分工预览").waitFor();
  const first = await current();
  NodeAssert.deepEqual(first.checked, []);
  NodeAssert.equal(first.playbook.review, mode);
  await button("查看本轮流程").click();
  await panel("checklist").getByRole("checkbox").first().check();
  await p.getByText("本轮流程 · 1/3", { exact: true }).waitFor();
  await screenshot("本轮流程");
  await button("完成").click();
  await p.reload();
  await button("查看本轮流程").click();
  NodeAssert.equal(await panel("checklist").getByRole("checkbox").first().isChecked(), true);
  NodeAssert.equal(await panel("checklist").getByRole("checkbox").last().isChecked(), false);
  await button("完成").click();
  await button("准备分工提示").click();
  const prompt = await field("给 Gemini 的内容").inputValue();
  for (const text of [...tasks, accept, goal1, "主持每周核对", "检查证据"])
    NodeAssert.ok(prompt.includes(text));
  await button("取消").click();
  await button("按已存分工预览").click();
  for (const [index, box] of [draftA, draftC].entries()) {
    const text = await box.inputValue();
    for (const phrase of [tasks[index], goal1, accept]) NodeAssert.ok(text.includes(phrase));
    NodeAssert.ok(!text.includes(tasks[1 - index]));
  }
  await p.waitForFunction(() =>
    document
      .querySelector('[data-team-panel="plan"]')
      ?.closest('[role="dialog"]')
      ?.getAnimations()
      .every((animation) => animation.playState !== "running"),
  );
  await screenshot("已存分工预览");
  await button("取消").click();
  await button("导入 Gemini 回复").click();
  await field("Gemini 回复").fill(plan);
  await button("确认导入").click();
  await draftC.waitFor();
  const draft = (await draftC.inputValue()).replace("实现关键词检索", "补充关键词检索");
  await draftC.fill(draft);
  await button("保存分工").click();
  await panel("playbook").waitFor();
  NodeAssert.ok((await field("Codex 职责").inputValue()).startsWith("补充关键词检索"));
  NodeAssert.ok(!(await field("Codex 职责").inputValue()).includes(goal1));
  await field("团队名称").fill("搜索专题");
  await button("保存团队").click();
  await draftA.waitFor();
  NodeAssert.equal(await draftC.inputValue(), draft);
  const saved = await notes();
  NodeAssert.equal(saved.length, 2);
  for (const privateValue of [
    first.id,
    first.hostId,
    first.workspace,
    goal1,
    "threadId",
    "messageId",
    "checked",
  ])
    NodeAssert.ok(!JSON.stringify(saved).includes(privateValue));
  NodeAssert.deepEqual(counts(), initial);
  console.log(
    "PASS playbook saved and restored, checklist independent, private duties separated, edited plan captured without sending",
  );
  await button("取消").click();
  await button("将分工存为团队").click();
  await panel("playbook").waitFor();
  NodeAssert.ok((await field("Codex 职责").inputValue()).startsWith("实现关键词检索"));
  await button("取消").click();
  await button("查看本轮流程").click();
  await button("复用此团队").click();
  await goal.waitFor();
  NodeAssert.equal(await goal.inputValue(), "");
  NodeAssert.equal(await field("群聊开发项目").inputValue(), "");
  await goal.fill("下一周的新任务");
  await button("切换团队").click();
  await button(teamName).click();
  await button("编辑").click();
  await field("Codex 职责").fill("修改后独立分工");
  await button("保存团队").click();
  await panel("library").getByText("修改后独立分工").waitFor();
  await button("删除团队").click();
  await panel("library").getByText("已删除团队，已有群聊仍可使用。").waitFor();
  NodeAssert.equal((await notes()).length, 1);
  await p.keyboard.press("Escape");
  await panel("library").waitFor({ state: "hidden" });
  NodeAssert.equal(await goal.inputValue(), "下一周的新任务");
  await button("创建群聊").click();
  await button("按已存分工预览").waitFor();
  const second = await current();
  NodeAssert.notEqual(first.hostId, second.hostId);
  NodeAssert.notEqual(first.id, second.id);
  NodeAssert.deepEqual(second.checked, []);
  NodeAssert.deepEqual(second.entries, []);
  NodeAssert.deepEqual(second.playbook, first.playbook);
  await button("按已存分工预览").click();
  NodeAssert.ok((await draftC.inputValue()).includes(tasks[1]));
  NodeAssert.deepEqual(counts(), initial);
  console.log(
    "PASS repeat starts with a blank goal, fresh chat, no grants or completed steps, snapshots survive editing and deletion",
  );
  setConfirm(true);
  await button("整单发送").click();
  await button("前往审批").click();
  await p
    .getByRole("button", { name: /拒绝|Reject|Decline|Deny/ })
    .first()
    .click();
  await p.getByText("hello from mock", { exact: true }).first().waitFor();
  await button("协作群聊").click();
  await stage(workspace ? "report" : "one-review").waitFor();
  NodeAssert.deepEqual(counts(), next);
  NodeAssert.equal(await button("交叉评审").count(), 0);
  if (!workspace) {
    await button("Codex 评审").click();
    await panel("single-review").waitFor();
    NodeAssert.ok((await draftC.inputValue()).includes(accept));
    NodeAssert.equal(await draftA.count(), 0);
    await button("发送给 Codex").click();
    next[1]++;
    await stage("reviewed").waitFor();
  }
  await button("汇报给 Gemini").click();
  NodeAssert.ok((await field("给 Gemini 的内容").inputValue()).includes(accept));
  await button("取消").click();
  await p.reload();
  await stage(workspace ? "report" : "reviewed").waitFor();
  NodeAssert.deepEqual(counts(), next);
  await button("返回任务看板").click();
  const runs = p.locator("[data-team-runs]");
  await runs.getByText(goal1, { exact: true }).waitFor();
  await runs.getByText(/下一步.*检查证据/).waitFor();
  await screenshot("团队进度");
  await button("复用团队 " + teamName + " · " + goal1).click();
  await goal.waitFor();
  NodeAssert.equal(await goal.inputValue(), "");
  NodeAssert.equal(await field("群聊开发项目").inputValue(), "");
  NodeAssert.deepEqual(counts(), next);
  console.log(
    "PASS confirmed fixture plan, " +
      mode +
      " review mode, acceptance in recap, restart does not send",
  );
}
