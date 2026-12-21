// Isolated desktop-client tests, only disposable local mock adapters.
import * as NodeEvents from "node:events";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeFS from "node:fs";
import * as NodeAssert from "node:assert/strict";
import { providerFixtures } from "./verify-providers.mjs";
import { mockNativeConnections } from "./verify-connections.mjs";
import { verifyTeam } from "./verify-team.mjs";
import { root, base, live, start, session } from "./start.mjs";

const { once } = NodeEvents;
const { join } = NodePath;
const { mkdtempSync, rmSync, readFileSync, mkdirSync } = NodeFS;
NodeAssert.equal(process.env.FIXTURE, "yes", "Only isolated mock adapters may be tested");
const { chromium } = await import(
  process.env.PLAYWRIGHT_PATH || join(root, "apps/web/node_modules/playwright/index.mjs")
);
// A profile under Application Support also leaves a separate Chromium cache on macOS.
// Under the system temporary directory all disposable browser data stays with this run.
const work = mkdtempSync(join(NodeFS.realpathSync(NodeOS.tmpdir()), "divano-verify-")),
  port = 42873;
const team = process.env.TEAM === "yes";
const shots = join(
  process.env.DIVANO_EVIDENCE_DIR || join(base, "验收"),
  team
    ? process.env.TEAM_PROJECT === "yes"
      ? "协作群聊/共用项目"
      : "协作群聊"
    : process.env.REGRESSION === "yes"
      ? "协作群聊/原有功能"
      : "",
);
mkdirSync(shots, { recursive: true });
let ctx, server, p;
const computerLog = join(work, "computer.log");
const attempts = new Map();
const waitingForReceipt = new Set();
let receipts = 0;
const fakeDesktop = (msg) => {
  if (msg.phase === "receipt") {
    NodeAssert.ok(waitingForReceipt.delete(msg.id));
    receipts++;
    return;
  }
  if (msg.phase === "cancel") {
    NodeAssert.ok(
      !waitingForReceipt.has(msg.id),
      "The operation ended without host acknowledgment",
    );
    attempts.delete(msg.id);
    return;
  }
  if (msg.phase === "review") {
    NodeAssert.ok(["codex", "antigravity"].includes(msg.provider));
    if (msg.payload.action === "apps") attempts.set(msg.id, msg.run);
    server.send({
      type: "computerReply",
      id: msg.id,
      phase: msg.phase,
      ok: attempts.has(msg.id),
      text: "fixture-decline",
    });
  } else if (msg.phase === "execute") {
    NodeAssert.ok(attempts.delete(msg.id), "No execution without a matching approval");
    waitingForReceipt.add(msg.id);
    server.send({
      type: "computerReply",
      id: msg.id,
      phase: msg.phase,
      ok: true,
      text: "fixture-only",
    });
  }
};
const screenshot = async (title, page = p) =>
  page.screenshot({ path: join(shots, title + ".png") });
const errors = [];
const summary = async () =>
  console.log(
    (await p.locator("body").innerText()).slice(0, 600).replace(/[\w+.-]+@[\w.-]+/g, "<account>"),
  );
try {
  NodeAssert.ok(!(await live(port)), "Verification port is occupied");
  const { calls, fake, testAgy, trace } = providerFixtures(work, team);
  process.env.HOME = work;
  server = await start(work, port, { codex: fake, agy: testAgy }, team ? fakeDesktop : undefined);
  const chrome = join(
    base,
    "runtime/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
  );
  ctx = await chromium.launchPersistentContext(join(work, "browser"), {
    ...(NodeFS.existsSync(chrome) ? { executablePath: chrome } : {}),
    headless: true,
    args: ["--disable-extensions", "--disable-gpu"],
    serviceWorkers: "block",
    viewport: { width: 1380, height: 874 },
  });
  await ctx.route("**/*", (r) =>
    new URL(r.request().url()).origin === "http://127.0.0.1:" + port ? r.continue() : r.abort(),
  );
  if (team) await ctx.addInitScript(mockNativeConnections);
  p = ctx.pages()[0];
  p.setDefaultTimeout(30000);
  p.on("pageerror", (e) => {
    errors.push(e.message);
    console.log("page error", e.message.slice(0, 180));
  });
  let confirmSend = false;
  const dialogs = [];
  p.on("dialog", (d) => {
    if (
      team &&
      /^(归档这个对话|导出这个对话|导入对话「|删除已保存的团队「|导出团队「|清空当前草稿|放弃预览中的修改|移除助手|删除助手|追加到 )/.test(
        d.message(),
      )
    )
      return d.accept();
    dialogs.push(d.message());
    return confirmSend &&
      (d.message().includes("发送给") || d.message().startsWith("删除这条本机记忆？"))
      ? d.accept()
      : d.dismiss();
  });
  const url = await session(work, port);
  await p.goto(url, { waitUntil: "domcontentloaded" });
  console.log("Connected to the disposable client");
  const home = p.locator("[data-new-team]");
  const board = async () => {
    const back = p.getByRole("button", { name: "返回对话", exact: true }).first();
    if (await back.isVisible()) await back.click();
    await p
      .locator("[data-desk-sidebar]")
      .getByRole("button", { name: /^任务看板/ })
      .click();
    await p.locator("[data-desk-board]").waitFor();
  };
  await home.waitFor({ timeout: 40000 });
  NodeAssert.equal(await p.title(), "Sine", "The loaded workspace must retain the public name");
  console.log("New chat loaded · Sine");
  const measure = async () => {
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(350);
    NodeAssert.ok(
      await p.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          document.querySelector("[data-preview]").getBoundingClientRect().right <= innerWidth &&
          parseFloat(getComputedStyle(document.querySelector("[data-desk-input]")).fontSize) >= 17,
      ),
    );
  };
  if (team && process.env.TEAM_PROJECT !== "yes") {
    await measure();
    await screenshot("新对话");
    await p.emulateMedia({ colorScheme: "dark" });
    await p.waitForTimeout(240);
    await screenshot("新对话-深色");
    for (const [width, height] of [
      [920, 610],
      [390, 844],
    ]) {
      await p.setViewportSize({ width, height });
      await measure();
      await screenshot("新对话-" + width);
    }
    await p.setViewportSize({ width: 1380, height: 874 });
    await p.emulateMedia({ colorScheme: "light" });
  }
  await board();
  await p.waitForFunction(
    () => document.querySelector('[data-product="codex"]')?.innerText.includes("已连接"),
    null,
    { timeout: 30000 },
  );
  NodeAssert.deepEqual(
    await p.locator("[data-product]").evaluateAll((els) => els.map((e) => e.dataset.product)),
    ["codex", "agy"],
  );
  if (team) {
    await verifyTeam({
      ctx,
      p,
      port,
      screenshot,
      dialogs,
      calls,
      trace,
      workspace: process.env.TEAM_PROJECT === "yes" ? join(work, "Workspace") : null,
      setConfirm: (enabled) => {
        confirmSend = enabled;
      },
    });
  } else {
    await p.locator('[data-product="codex"]').click();
    await p.waitForTimeout(2100);
    await summary();
    NodeAssert.ok(readFileSync(calls, "utf8").includes("account/read"));
    NodeAssert.ok(!readFileSync(calls, "utf8").includes("turn/start"));
    const box = p.locator('[contenteditable="true"]:visible').last();
    await box.click();
    await p.keyboard.type("Local offline replay");
    confirmSend = true;
    await p.keyboard.press("Enter");
    await p.getByText("隔离回放已完成", { exact: true }).first().waitFor();
    await summary();
    await screenshot("离线回放");
    console.log("Mock RPC", readFileSync(calls, "utf8").split("\n").slice(-36).join(","));
    NodeAssert.equal(
      readFileSync(calls, "utf8")
        .split("\n")
        .filter((m) => m === "turn/start").length,
      1,
    );
    await p.getByText("隔离回放已完成", { exact: true }).first().waitFor();
    await p.reload();
    await p.getByText("隔离回放已完成", { exact: true }).first().waitFor();
    await board();
    await p.locator('[data-product="codex"]').waitFor();
    await screenshot("回放看板");
    NodeAssert.equal(
      readFileSync(calls, "utf8")
        .split("\n")
        .filter((m) => m === "turn/start").length,
      1,
    );
    NodeAssert.ok(!readFileSync(calls, "utf8").includes("thread/sample"));
    console.log("PASS offline T3 send, persistence, no replay");
    // The simulated Google login is a local stdio exchange against the upstream acp-mock-agent.
    NodeAssert.match(readFileSync(testAgy, "utf8"), /acp-mock-agent/);
    await p.locator('[data-product="agy"]').click();
    const login = p.getByRole("button", { name: "登录", exact: true }).last();
    await login.click();
    await p.waitForTimeout(3200);
    console.log(
      "Test auth view",
      (await p.locator("body").innerText()).slice(-480).replace(/[\w+.-]+@[\w.-]+/g, "<account>"),
    );
    await summary();
    await p.keyboard.press("Escape");
    const agyCard = p.locator('[data-product="agy"]');
    await agyCard.waitFor();
    await p.waitForFunction(
      () => document.querySelector('[data-product="agy"]')?.innerText.includes("已连接"),
      null,
      { timeout: 30000 },
    );
    await agyCard.click();
    await box.waitFor();
    await p.waitForTimeout(650);
    await summary();
    confirmSend = false;
    await box.click();
    await p.keyboard.type("Approval replay");
    await p.keyboard.press("Enter");
    await p.waitForTimeout(1200);
    const prompts = () =>
      readFileSync(trace, "utf8")
        .split("\n")
        .filter((x) => x.includes('"session/prompt"')).length;
    NodeAssert.equal(prompts(), 0);
    if (!(await box.innerText()).includes("Approval replay")) {
      await box.click();
      await p.keyboard.type("Approval replay");
    }
    confirmSend = true;
    await p.keyboard.press("Enter");
    await p
      .getByRole("button", { name: /拒绝|Reject|Decline|Deny/ })
      .first()
      .waitFor();
    await summary();
    console.log("Mock ACP prompts", prompts());
    await screenshot("模拟审批");
    NodeAssert.equal(prompts(), 1);
    await board();
    const pending = p.getByRole("button", { name: /Approval replay.*Antigravity.*待你处理/ });
    await pending.waitFor();
    await p
      .getByRole("button", { name: /^待处理/ })
      .last()
      .click();
    await pending.waitFor();
    await screenshot("待处理");
    await pending.click();
    const reject = p.getByRole("button", { name: /拒绝|Reject|Decline|Deny/ }).first();
    await reject.click();
    await p.getByText("hello from mock", { exact: true }).first().waitFor();
    NodeAssert.equal(prompts(), 1);
    await board();
    await p.locator('[data-product="agy"]').waitFor();
    await screenshot("多任务");
    console.log("PASS offline Antigravity ACP send, cancellation and approval");
    await p.getByRole("button", { name: /Local offline replay.*Codex/ }).click();
    await p.getByText("隔离回放已完成", { exact: true }).first().waitFor();
    NodeAssert.equal(await p.getByText("hello from mock", { exact: true }).count(), 0);
    await box.click();
    await p.keyboard.type("Second offline replay");
    await p.keyboard.press("Enter");
    await p.getByText("第二轮回放已完成", { exact: true }).first().waitFor();
    await p.reload();
    await p.getByText("第二轮回放已完成", { exact: true }).first().waitFor();
    NodeAssert.equal(
      readFileSync(calls, "utf8")
        .split("\n")
        .filter((x) => x === "turn/start").length,
      2,
    );
    NodeAssert.equal(prompts(), 1);
    NodeAssert.ok(!readFileSync(calls, "utf8").includes("thread/sample"));
    console.log("PASS Codex follow-up, provider isolation, pending filter and reload");
    confirmSend = false;
    await p.goto("about:blank");
    const stopped = once(server, "exit");
    server.kill("SIGTERM");
    await stopped;
    server = await start(work, port, { codex: fake, agy: testAgy });
    await p.goto(await session(work, port));
    await board();
    await p
      .getByRole("button", { name: /Approval replay.*Antigravity/ })
      .waitFor({ timeout: 20000 });
    await p.getByRole("button", { name: /Local offline replay.*Codex/ }).click();
    await p.getByText("第二轮回放已完成", { exact: true }).first().waitFor();
    await screenshot("重启恢复");
    NodeAssert.equal(
      readFileSync(calls, "utf8")
        .split("\n")
        .filter((x) => x === "turn/start").length,
      2,
    );
    NodeAssert.equal(prompts(), 1);
    NodeAssert.ok(!readFileSync(calls, "utf8").includes("thread/sample"));
    console.log("PASS server reboot + re-pair, stored replies intact, no resends");
  }
  if (team) {
    NodeAssert.ok(
      receipts >= 2 && waitingForReceipt.size === 0,
      "Both native tool replies acknowledged",
    );
    const markers = readFileSync(computerLog, "utf8").trim().split("\n");
    for (const name of ["codex", "antigravity"])
      for (const step of ["listed", "refused", "executed"])
        NodeAssert.ok(markers.includes(name + " " + step), name + " " + step);
    console.log("PASS both real MCP paths with mock peers: list, approve once, execute, refuse");
  }
  NodeAssert.equal(errors.length, 0);
} catch (e) {
  if (process.env.FIXTURE === "yes") {
    if (NodeFS.existsSync(computerLog))
      console.log("Computer fixture", readFileSync(computerLog, "utf8").slice(0, 530));
    try {
      console.log(
        "Fixture calls",
        readFileSync(join(work, "calls.log"), "utf8").split("\n").slice(-35).join(","),
      );
    } catch {}
  }
  if (p && !p.isClosed()) {
    await screenshot("故障现场").catch(() => {});
    await summary();
    if (team) console.log((await p.locator("body").innerText()).slice(-740));
  }
  console.error(
    String(e.stack ?? e)
      .replace(/token=[^ ]+/g, "token=REDACTED")
      .slice(0, 850),
  );
  process.exitCode = 1;
} finally {
  try {
    await ctx?.close();
  } finally {
    if (server && server.exitCode === null && server.signalCode === null) {
      const done = once(server, "exit");
      server.kill("SIGTERM");
      await done;
    }
    rmSync(work, { recursive: true, force: true });
  }
}
