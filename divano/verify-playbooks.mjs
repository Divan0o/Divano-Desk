import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";

export async function verifyPlaybooks({
  p,
  port,
  counts,
  screenshot,
  ready,
  confirm,
  current,
  chooseProject,
  btn,
  field,
  panel,
  preview,
  workspace,
}) {
  NodeAssert.equal(port, 42873);
  NodeAssert.equal(new URL(p.url()).origin, "http://127.0.0.1:42873");
  const initial = counts();
  const title = "每周产品核对";
  const goal = "本周的界面核对，仅用于当前的对话";
  const tasks = ["核对主界面", "检查存储", "复核离线失败"];
  const notes = () =>
    p.evaluate(() =>
      Object.keys(localStorage)
        .filter((k) => k.startsWith("divano:playbook:v2:"))
        .map((k) => JSON.parse(localStorage.getItem(k)))
        .filter(Boolean),
    );
  const members = () => p.locator("[data-worker]");
  const library = panel("library");
  const message = field("消息");
  await p.locator("[data-playbooks-entry]").click();
  await library.waitFor();
  await btn("资料研究", library).click();
  await library.getByText("Codex 评审", { exact: true }).waitFor();
  await btn("产品开发", library).click();
  await screenshot("团队与流程");
  for (const size of [
    { width: 920, height: 610 },
    { width: 390, height: 844 },
  ]) {
    await p.setViewportSize(size);
    await p.waitForTimeout(270);
    const use = btn("使用此团队", library);
    NodeAssert.ok(
      await use.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.x >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1;
      }),
    );
    NodeAssert.ok(await library.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    if (size.width === 390) await screenshot("窄屏团队与流程");
  }
  await p.setViewportSize({ width: 1380, height: 874 });
  await btn("另存为团队", library).click();
  await field("团队名称").fill(title);
  await field("收尾方式").selectOption(workspace ? "none" : "codex");
  await field("Antigravity 职责").fill(tasks[0]);
  await field("Codex 职责").fill(tasks[1]);
  await field("团队成员 异常验收").check();
  await field("异常验收 职责").fill(tasks[2]);
  await field("流程清单").fill("确认范围\n检查证据\n确认范围");
  await field("验收标准").fill("每个结论须有可复现的步骤。");
  await screenshot("编辑团队");
  await btn("保存团队").click();
  await library.getByText("团队已保存到本机。").waitFor();
  const saved = (await notes())[0].book;
  NodeAssert.equal(saved.agents[0].duty, tasks[2]);
  NodeAssert.equal(saved.steps.length, 3);
  const download = p.waitForEvent("download");
  await btn("导出团队", library).click();
  const file = await download;
  NodeAssert.match(file.suggestedFilename(), /\.divanoteam$/u);
  const buffer = NodeFS.readFileSync(await file.path());
  NodeAssert.deepEqual(JSON.parse(buffer).book, saved);
  NodeAssert.doesNotMatch(
    buffer.toString(),
    /threadId|roomId|messageId|projectId|permissions|已完成|chairModel|hostId/,
  );
  await field("选择本机团队文件").setInputFiles({
    name: file.suggestedFilename(),
    mimeType: "application/octet-stream",
    buffer,
  });
  await btn("保存团队").click();
  await p.getByText("已保存同名团队，请改名或编辑原团队。").waitFor();
  NodeAssert.equal((await notes()).length, 1);
  await btn("取消", panel("playbook")).click();
  await library.waitFor();
  await btn("使用此团队", library).click();
  await members().nth(2).waitFor();
  NodeAssert.equal(await p.locator("[data-worker][aria-pressed=true]").count(), 0);
  await message.fill(goal);
  await chooseProject();
  NodeAssert.ok(await preview.isDisabled());
  await btn("全选").click();
  await preview.click();
  const follow = panel("follow");
  await follow.waitFor();
  for (const [i, name] of ["Antigravity", "Codex", "异常验收"].entries()) {
    const value = await field("发给 " + name).inputValue();
    for (const [j, task] of tasks.entries()) NodeAssert.equal(value.includes(task), i === j);
    NodeAssert.ok(value.includes(goal));
  }
  NodeAssert.deepEqual(counts(), initial);
  await confirm();
  await ready("follow", 3);
  const sent = await current();
  NodeAssert.deepEqual(sent.checked, []);
  NodeAssert.deepEqual(sent.playbook, saved);
  await btn("本轮流程").click();
  await panel("checklist").getByRole("checkbox").first().check();
  await p.getByText("本轮流程 · 1/3", { exact: true }).waitFor();
  await screenshot("本轮清单");
  await btn("完成", panel("checklist")).click();
  await p.reload();
  await ready("follow", 3);
  NodeAssert.deepEqual((await current()).checked, [0]);
  NodeAssert.equal((await current()).agents.length, 1);
  await btn("任务看板").click();
  await p.locator("[data-team-runs]").getByText("1/3").waitFor();
  await screenshot("项目进度");
  await btn("复用团队 " + title + " · " + goal).click();
  await message.waitFor();
  NodeAssert.equal(await message.inputValue(), "");
  NodeAssert.equal(await field("开发项目").inputValue(), "");
  NodeAssert.equal(await p.locator("[data-worker][aria-pressed=true]").count(), 0);
  await p.locator("[data-playbooks-entry]").click();
  await btn(title, library).click();
  await btn("编辑", library).click();
  await field("验收标准").fill("下一轮再用的标准");
  await btn("保存团队").click();
  await library.getByText("团队已保存到本机。").waitFor();
  await btn("删除团队", library).click();
  await library.getByText("已删除团队，已有对话仍可使用。").waitFor();
  await p.keyboard.press("Escape");
  await library.waitFor({ state: "hidden" });
  await p.locator('[data-conversation="team-' + sent.id + '"]').click();
  await ready("follow", 3);
  NodeAssert.deepEqual((await current()).playbook, saved);
  NodeAssert.equal((await notes()).length, 0);
  NodeAssert.deepEqual(counts(), [initial[0] + 2, initial[1] + 1]);
  console.log(
    "PASS saved roles, assistant membership, private duties, template export/import, deliberate recipients, isolated checklist, repeat and snapshot deletion",
  );
}
