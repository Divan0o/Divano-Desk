import * as NodeAssert from "node:assert/strict";

// No network or Keychain. The desktop's real transports are tested separately.
// The fixture exercises the UI contract without ever acquiring a provider credential.
export function mockNativeConnections() {
  if (location.origin !== "http://127.0.0.1:42873") return;
  const key = "fixtureProfiles";
  const tickets = new Map();
  const sent = [];
  window.fixtureDispatches = sent;
  window.webkit = {
    messageHandlers: {
      deskIntegrations: {
        async postMessage({ action, payload }) {
          const profiles = JSON.parse(sessionStorage.getItem(key) ?? "[]");
          switch (action) {
            case "add":
              profiles.push({ ...payload, id: crypto.randomUUID() });
              sessionStorage.setItem(key, JSON.stringify(profiles));
              return { profiles };
            case "list":
              return { profiles };
            case "prepare": {
              const ticket = crypto.randomUUID();
              tickets.set(ticket, payload.turns);
              return { ticket };
            }
            case "run": {
              const list = tickets.get(payload.ticket);
              const index = list?.findIndex((item) => item.id === payload.id);
              if (index === undefined || index < 0) throw Error("Bad ticket");
              const [turn] = list.splice(index, 1);
              sent.push(turn);
              if (turn.body.startsWith("这次同意给 API"))
                await new Promise((resolve) => {
                  window.fixtureComplete = resolve;
                });
              return {
                reply: turn.chair ? "## 任务 1\n先核对回执。" : "本机 API 回放 " + sent.length,
              };
            }
            case "cancel":
              return {};
            default:
              throw Error("Unexpected test action");
          }
        },
      },
    },
  };
}

export async function verifyConnections({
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
}) {
  const before = counts();
  await fresh();
  await chooseProject();
  await btn("添加助手").click();
  await btn("API 连接").click();
  const panel = p.locator('[data-team-panel="assistants"]');
  if (await btn("添加连接", panel).isVisible()) await btn("添加连接", panel).click();
  await field("模型 ID", panel).fill("mock-developer");
  await screenshot("第三方连接");
  await btn("设置密钥", panel).click();
  await btn("添加连接", panel).waitFor();
  await btn("返回", panel).click();
  await btn("新建助手", panel).click();
  await btn("第三方 API", panel).click();
  await field("助手名称", panel).fill("接口测试员");
  await field("助手职责", panel).fill("只核对回执。");
  await field("思考强度", panel).selectOption("high");
  await btn("保存并加入").click();
  const chip = p.locator("[data-worker]").filter({ hasText: "接口测试员" });
  if ((await chip.getAttribute("aria-pressed")) === "false") await chip.click();
  const others = p.locator("[data-worker][aria-pressed=true]").filter({ hasNotText: "接口测试员" });
  while (await others.count()) await others.first().click();
  await input.fill("只发给第三方助手");
  await preview.click();
  // Approval includes async native preparation. Do not arm the next simulated
  // click until the previous native sheet has actually been dismissed.
  await Promise.all([p.waitForEvent("dialog"), check.click()]);
  await p.waitForFunction(() => document.querySelector("[data-confirm-send]")?.disabled === false);
  const sent = () => p.evaluate(() => window.fixtureDispatches);
  NodeAssert.deepEqual(await sent(), []);
  await confirm();
  await ready("follow", 1);
  const initial = await current();
  NodeAssert.equal(initial.entries[0].packets[0].apiReply, "本机 API 回放 1");
  NodeAssert.equal((await sent())[0].effort, "high");
  NodeAssert.deepEqual((await sent())[0].history, []);
  await input.fill("继续本轮");
  await preview.click();
  await confirm();
  await ready("follow", 1, 1);
  const second = (await sent())[1];
  NodeAssert.equal(second.history.length, 1);
  NodeAssert.equal(second.history[0].assistant, "本机 API 回放 1");
  NodeAssert.equal(second.threadId, (await sent())[0].threadId);
  await screenshot("第三方独立对话");
  await btn("任务看板").click();
  const board = p.locator("[data-desk-board]");
  await board.waitFor();
  const apiTask = board.getByRole("button").filter({ hasText: "接口测试员 · 第三方 API" });
  NodeAssert.equal(await apiTask.count(), 1, "each API thread has one task on the board");
  await apiTask.getByText("已完成", { exact: true }).waitFor();
  await apiTask.click();
  await ready("follow", 1, 1);
  NodeAssert.equal((await current()).id, initial.id);
  NodeAssert.equal((await sent()).length, 2);
  await p.reload();
  await ready("follow", 1, 1);
  NodeAssert.deepEqual(await sent(), []);
  await chooseHost("第三方 API");
  await input.fill("主持分析回执并提出建议");
  await btn("拆分任务").click();
  await confirm();
  await ready("outline", 1);
  NodeAssert.equal((await sent())[0].chair, true);
  NodeAssert.deepEqual((await sent())[0].history, []);
  NodeAssert.notEqual((await sent())[0].threadId, second.threadId);
  NodeAssert.deepEqual(counts(), before);
  await chooseHost(null);
  for (const chip of await p.locator("[data-worker]").all()) {
    const selected = (await chip.getAttribute("aria-pressed")) === "true";
    const wanted = /(Codex|Antigravity|接口测试员)/.test(await chip.innerText());
    if (wanted !== selected) await chip.click();
  }
  await input.fill("三位只核对当前消息");
  await preview.click();
  await confirm();
  await ready("follow", 3, 2);
  const mixed = (await current()).entries.at(-1).packets;
  NodeAssert.deepEqual(mixed.map((t) => t.to).sort(), ["antigravity", "api", "codex"]);
  NodeAssert.equal(mixed.find((t) => t.to === "api").apiReply, "本机 API 回放 2");
  NodeAssert.equal((await sent())[1].history.length, 2);
  NodeAssert.deepEqual(counts(), [before[0] + 1, before[1] + 1]);
  await screenshot("三通道手动派发");
  console.log(
    "PASS third-party creation, cancelled confirmation, two private turns, history, reload, separate host and no real provider calls",
  );
}

export async function verifyQuota({ p, btn, screenshot }) {
  const row = (id) => p.locator('[data-quota-provider="' + id + '"]');
  await row("codex").getByText("78%", { exact: true }).waitFor({ timeout: 7500 });
  await row("codex").getByText("91%", { exact: true }).waitFor();
  await row("antigravity").getByText("61%", { exact: true }).waitFor();
  await row("antigravity").getByText("43%", { exact: true }).waitFor();
  const collisions = await p.locator("[data-quota-provider] strong").evaluateAll((nodes) =>
    nodes.some((node) => {
      const name = node.parentElement.querySelector("span:first-child");
      return name && name.scrollWidth > name.clientWidth + 2;
    }),
  );
  NodeAssert.equal(collisions, false, "a quota label overlaps the percentage");
  await btn("查看剩余额度详情").click();
  await btn("刷新额度").click();
  await btn("刷新额度").waitFor();
  await row("codex").scrollIntoViewIfNeeded();
  await screenshot("套餐剩余额度");
  const toggle = p.getByRole("switch", { name: "读取 Codex 额度" });
  await toggle.click();
  await row("codex").getByText("已关闭", { exact: true }).waitFor();
  NodeAssert.doesNotMatch(await row("codex").innerText(), /%/);
  await toggle.click();
  await row("codex").getByText("78%", { exact: true }).waitFor();
  await btn("收起剩余额度详情").click();
  NodeAssert.doesNotMatch(await p.locator("[data-desk-quota]").innerText(), /@|invalid/);
  console.log(
    "PASS two quota windows for each account, remaining not spent, manual refresh, withdrawal and re-enable",
  );
}
