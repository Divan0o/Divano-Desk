// Isolated browser test. Only local fixtures may submit; the real profile stops at an empty composer.
import * as NodeEvents from "node:events";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeFS from "node:fs";
import * as NodeAssert from "node:assert/strict";
import { verifyTeam } from "./verify-team.mjs";
import { chrome, root, base, live, start, session } from "./start.mjs";

const { once } = NodeEvents;
const { join } = NodePath;
const { homedir } = NodeOS;
const { mkdtempSync, rmSync, cpSync, readFileSync, writeFileSync, mkdirSync, chmodSync } = NodeFS;
const { chromium } = await import(
  process.env.PLAYWRIGHT_PATH ||
    homedir() +
      "/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs"
);
// A profile under Application Support also leaves a separate Chromium cache on macOS.
// Under the system temporary directory all disposable browser data stays with this run.
const work = mkdtempSync(join(NodeFS.realpathSync(NodeOS.tmpdir()), "divano-verify-")),
  port = 42873;
const ext = join(work, "extension");
cpSync(join(root, "divano/extension"), ext, { recursive: true });
for (const script of ["worker.js", "link.js"]) {
  const path = join(ext, script);
  writeFileSync(path, readFileSync(path, "utf8").replaceAll("41873", String(port)));
}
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
const screenshot = async (title, page = p) =>
  page.screenshot({ path: join(shots, title + ".png") });
const errors = [];
const summary = async () =>
  console.log(
    (await p.locator("body").innerText()).slice(0, 600).replace(/[\w+.-]+@[\w.-]+/g, "<account>"),
  );
try {
  const fixture = process.env.FIXTURE === "yes";
  NodeAssert.ok(!team || fixture, "Team test requires isolated offline fixtures");
  NodeAssert.ok(!(await live(port)), "Verification port is occupied");
  const calls = join(work, "calls.log");
  const fake = join(work, "codex");
  const testAgy = join(work, "agy");
  const trace = join(work, "acp.log");
  if (fixture) {
    const peers = join(root, "apps/server/src/provider/testFixtures");
    const wire = JSON.parse(readFileSync(join(peers, "codexMultiAgentWire.json"), "utf8"));
    const id = wire.rootThreadId;
    const script = join(work, "replay.json");
    writeFileSync(
      script,
      JSON.stringify({
        rootThreadId: id,
        turnIds: [
          wire.responses.turnStart.turn.id,
          ...Array.from({ length: 8 }, () => crypto.randomUUID()),
        ],
        account: { type: "chatgpt", planType: "plus", email: "local@example.invalid" },
        notifications: [
          {
            method: "item/completed",
            params: {
              completedAtMs: Date.now(),
              threadId: id,
              turnId: wire.responses.turnStart.turn.id,
              item: {
                type: "agentMessage",
                id: "example",
                text: "隔离回放已完成",
                phase: "final_answer",
              },
            },
          },
        ],
      }),
    );
    writeFileSync(join(work, "codexMultiAgentWire.json"), JSON.stringify(wire));
    const peer = readFileSync(join(peers, "codexCollabMockPeer.mjs"), "utf8")
      // Count turns across peer restarts when the UI resumes a stored conversation.
      .replace(
        "const turnId = script.turnIds",
        "turnStartCount=NodeFS.readFileSync(" +
          JSON.stringify(calls) +
          ',"utf8").split("turn/start").length-2;const turnId = script.turnIds',
      )
      .replaceAll(
        "params: notification.params",
        'params: {...notification.params,completedAtMs:Date.now(),turnId:activeTurn.id,item:{...notification.params.item,id:activeTurn.id+"-reply",text:turnStartCount===1?"隔离回放已完成":"第二轮回放已完成"}}',
      )
      .replace("t3-collab-mock/0.0.0", "codex-cli/0.162.1")
      .replace(
        'if (method === "skills/list" || method === "model/list")',
        'if (method === "model/list") { write({ id, result: {data: [{id:"gpt-test",model:"gpt-test",displayName:"Local test",description:"fixture",isDefault:true,hidden:false,supportedReasoningEfforts:[],defaultReasoningEffort:"medium",inputModalities:["text"],supportsPersonality:false}],nextCursor:null} }); return; } if (method === "skills/list")',
      )
      .replace(
        "const { id, method } = message;",
        "const { id, method } = message; NodeFS.appendFileSync(" +
          JSON.stringify(calls) +
          ',String(method)+"\\n");if(method==="turn/start")NodeFS.appendFileSync(' +
          JSON.stringify(calls + ".inputs") +
          ',JSON.stringify(message.params.input)+"\\n");',
      );
    writeFileSync(join(work, "peer.mjs"), peer);
    writeFileSync(
      fake,
      '#!/bin/zsh\nif [[ "$1" == "--version" ]]; then echo "codex-cli 0.162.1";exit;fi\nexport T3_CODEX_COLLAB_SCRIPT="' +
        script +
        '"\nexec "' +
        process.execPath +
        '" "' +
        work +
        '/peer.mjs"\n',
    );
    chmodSync(fake, 0o700);
    writeFileSync(
      testAgy,
      [
        "#!/bin/zsh",
        'if [[ "$1" == "--version" ]]; then echo "1.6.1";exit;fi',
        'if [[ "$2" == "--help" ]]; then exit 0;fi',
        'if [[ "$*" == *"--login"* ]]; then exit 0;fi',
        "export T3_ACP_AGENT_VERSION=1.6.1 T3_ACP_ANTIGRAVITY=1 T3_ACP_EMIT_TOOL_CALLS=1",
        'export T3_ACP_REQUEST_LOG_PATH="' + trace + '"',
        'exec "' + process.execPath + '" "' + root + '/apps/server/scripts/acp-mock-agent.ts" "$@"',
      ].join("\n") + "\n",
    );
    chmodSync(testAgy, 0o700);
    process.env.HOME = work;
  }
  server = await start(work, port, fixture ? { codex: fake, agy: testAgy } : {});
  ctx = await chromium.launchPersistentContext(join(work, "browser"), {
    executablePath: chrome,
    headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--disable-extensions-except=" + ext, "--load-extension=" + ext],
    viewport: { width: 1380, height: 874 },
  });
  if (fixture)
    await ctx.route("**/*", (r) =>
      new URL(r.request().url()).hostname === "127.0.0.1" ||
      r.request().url().startsWith("chrome-extension://")
        ? r.continue()
        : r.abort(),
    );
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
      fixture &&
      /^(归档这个群聊|导出这个群聊|导入群聊「|删除已保存的团队「|导出团队「)/.test(d.message())
    )
      return d.accept();
    dialogs.push(d.message());
    return confirmSend && fixture && d.message().includes("发送给") ? d.accept() : d.dismiss();
  });
  const url = await session(work, port);
  await p.goto(url, { waitUntil: "domcontentloaded" });
  await p.locator('[data-product="gemini"]').waitFor({ timeout: 40000 });
  if (
    !(await p
      .locator('[data-product="gemini"]')
      .innerText()
      .then((s) => s.includes("已连接")))
  )
    await p.reload();
  await p.getByText("官网侧栏已连接").waitFor();
  await p
    .waitForFunction(
      () => document.querySelector('[data-product="codex"]')?.innerText.includes("已连接"),
      null,
      { timeout: 30000 },
    )
    .catch(() => {});
  await p.waitForTimeout(800);
  await summary();
  if (!fixture) await screenshot("首页");
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForTimeout(400);
  if (!fixture) await screenshot("窄屏");
  await p.setViewportSize({ width: 1380, height: 874 });
  if (process.env.PUBLIC === "yes") {
    const newTab = ctx.waitForEvent("page");
    await p.locator('[data-product="gemini"]').click();
    const g = await newTab;
    await g.waitForURL("https://gemini.google.com/**", { timeout: 35000 });
    await g.locator('[contenteditable="true"]').first().waitFor({ timeout: 35000 });
    await g.waitForTimeout(1200);
    await screenshot("官网侧栏", g);
    await g.mouse.click(90, 146);
    await p.waitForTimeout(450);
    console.log("Gemini native input and task row", await p.getByText("Gemini 对话 1").count());
    const second = await ctx.newPage();
    await second.goto(await session(work, port));
    await second.getByText("Gemini 对话 1", { exact: true }).first().waitFor({ timeout: 15000 });
    await p.bringToFront();
    await p.getByRole("button", { name: "重命名", exact: true }).first().click();
    await p.getByLabel("会话名称").fill("资料整理");
    await p.getByText("保存", { exact: true }).click();
    await second.getByText("资料整理", { exact: true }).first().waitFor({ timeout: 10000 });
    await second.close();
    console.log("PASS second launch and cross-window bookmark rename");
    await p.reload();
    await p.getByText("资料整理", { exact: true }).first().waitFor();
    await p.locator('button[aria-label="归档"]').click();
    await p.getByRole("button", { name: "已归档", exact: true }).click();
    await p.locator('button[aria-label="恢复"]').click();
    await p.getByRole("button", { name: /^全部/ }).first().click();
    await p.getByText("资料整理", { exact: true }).first().waitFor();
    await g.close();
    // This fresh unsigned profile has no conversation history. Use only a
    // public product name as a selection and leave the native input untouched.
    await p.locator("[data-team-entry]").click();
    await p.getByLabel("这次要一起完成什么？").fill("官网侧栏验证");
    await p.getByRole("button", { name: "创建群聊", exact: true }).click();
    const host = ctx.waitForEvent("page");
    await p.getByRole("button", { name: "Gemini 主聊", exact: true }).first().click();
    const site = await host;
    await site.waitForURL("https://gemini.google.com/**", { timeout: 35000 });
    const editor = site.locator('[contenteditable="true"]').first();
    await editor.waitFor({ timeout: 35000 });
    await site.waitForFunction(() => document.body.style.marginLeft === "250px");
    await site.bringToFront();
    await site.waitForTimeout(800);
    await screenshot("官网群聊侧栏", site);
    const label = site.getByText("Gemini", { exact: true }).filter({ visible: true }).first();
    await label.selectText({ timeout: 5000 });
    NodeAssert.equal(await site.evaluate(() => window.getSelection()?.toString().trim()), "Gemini");
    await site.mouse.click(109, 149);
    const imported = p.getByLabel("Gemini 回复", { exact: true });
    await imported.waitFor({ timeout: 6000 });
    NodeAssert.equal(await imported.inputValue(), "Gemini");
    NodeAssert.equal((await editor.innerText()).trim(), "");
    await p.bringToFront();
    await p.getByRole("button", { name: "取消", exact: true }).first().click();
    await site.close();
    await p.getByRole("button", { name: "返回任务看板", exact: true }).click();
    console.log("PASS public Gemini guest page, explicit label selection, empty composer, no send");
  }
  if (team && fixture) {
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
    if (!fixture) await screenshot("Codex");
    if (fixture) {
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
      await p
        .getByRole("button", { name: /^任务看板/ })
        .first()
        .click();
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
      await p
        .getByRole("button", { name: /^任务看板/ })
        .first()
        .click();
      const pending = p.getByRole("button", { name: /Approval replay.*Antigravity.*待处理/ });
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
      await p
        .getByRole("button", { name: /^任务看板/ })
        .first()
        .click();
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
    } else {
      await p
        .getByRole("button", { name: /^任务看板/ })
        .first()
        .click();
      await p.locator('[data-product="agy"]').click();
      await p.waitForTimeout(2100);
      await summary();
      await screenshot("Antigravity");
    }
  }
  NodeAssert.equal(errors.length, 0);
} catch (e) {
  if (process.env.FIXTURE === "yes") {
    try {
      console.log(
        "Fixture calls",
        readFileSync(join(work, "calls.log"), "utf8").split("\n").slice(-35).join(","),
      );
    } catch {}
  }
  if (p && !p.isClosed()) {
    await screenshot("故障现场");
    await summary();
    if (team) console.log((await p.locator("body").innerText()).slice(-740));
  }
  console.error(
    String(e)
      .replace(/token=[^ ]+/g, "token=REDACTED")
      .slice(0, 440),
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
