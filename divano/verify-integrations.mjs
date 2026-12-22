import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeHttp from "node:http";
import * as NodeUtil from "node:util";
import * as NodePath from "node:path";

import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodeURL from "node:url";
import { bundleNative } from "./macos/Packaging/bundle-native.mjs";
import { isAllowedSlashPath } from "./macos/native/proposal.mjs";
import { apiFailureMessage, isAllowedAPIStatus } from "./macos/native/timeline.mjs";

// Compile with Sine's production dependencies only. The generic server need not be installed.
async function computerContract() {
  const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sine-contract-"));
  try {
    const module = NodePath.join(tmp, "computer.mjs");
    await bundleNative(process.cwd(), module, "apps/server/src/mcp/deskComputerInput.ts");
    return await import(NodeURL.pathToFileURL(module).href);
  } finally {
    NodeFS.rmSync(tmp, { recursive: true, force: true });
  }
}
const { validateComputerArguments } = await computerContract();

// Synthetic cross-runtime comparisons. Arrays keep canonically equivalent forms distinct.
const names = [
  "context",
  "team",
  "review",
  "kb",
  "fresh",
  "tmp",
  "TMP",
  "etc",
  "users",
  "系统",
  "项目",
  "dossier",
  "dossier.dev",
  "dev",
  "home",
  "demo",
  "@sample",
  "étude",
  "e\u0301tude",
  "café",
  "cafe\u0301",
  "A\u030a",
  "Å",
  "かな",
  "か\u3099",
  "が",
  "\u1112\u1161\u11ab",
  "한",
  "வணக்கம்",
  "डाटा",
  "demo_test",
  ".test",
  "..",
  "//",
  "🗂️",
  "🟢",
];
const paths = names.flatMap((name) =>
  ["", "/plan.md", ".dev/run", "，", "."].map((suffix) => {
    const path = "/" + name + suffix;
    return { path, allowed: isAllowedSlashPath(path) };
  }),
);
const api = [
  "local",
  "auth",
  "limited",
  "invalid",
  "redirect",
  "timeout",
  "cancelled",
  "unknown",
  "partial",
].map((kind) => {
  const accepted = Array.from({ length: 502 }, (_, i) => i + 99).filter((code) =>
    isAllowedAPIStatus(kind, code),
  );
  return {
    kind,
    accepted,
    message: apiFailureMessage(kind),
    sample: apiFailureMessage(kind, accepted[0]),
  };
});
// Feed the identical valid/invalid cases through the service and the Swift parser.
const observation = "0893f50c-4644-4488-a307-3d77890dedf3";
const point = { observation, x: 0, y: 1000 };
const actions = [
  { action: "apps" },
  ...["open", "inspect", "screenshot"].map((action) => ({ action, app: "Fixture" })),
  { action: "press", observation, element: 199 },
  ...["click", "double_click", "right_click", "move"].map((action) => ({ action, ...point })),
  { action: "drag", ...point, toX: 1000, toY: 0 },
  { action: "scroll", ...point, delta: -30 },
  { action: "type", observation, text: "🌱".repeat(1000) },
  { action: "key", observation, key: "cmd+f" },
];
// A field that belongs to another action must never reach native execution.
const probes = {
  app: "Fixture",
  observation,
  x: 100,
  y: 200,
  toX: 300,
  toY: 500,
  delta: 2,
  key: "return",
  text: "safe",
  element: 2,
};
const denied = [
  ...actions.flatMap((action) =>
    Object.entries(probes)
      .filter(([key]) => !Object.hasOwn(action, key))
      .map(([key, value]) => ({ ...action, [key]: value })),
  ),
  ...actions.flatMap((action) =>
    Object.keys(action).map((key) => {
      const { [key]: _field, ...rest } = action;
      return rest;
    }),
  ),
  { action: "press", observation, element: 200 },
  { action: "click", ...point, x: -1 },
  { action: "click", ...point, y: 1001 },
  { action: "drag", ...point, toX: 1001, toY: 0 },
  { action: "scroll", ...point, delta: 0 },
  { action: "scroll", ...point, delta: 31 },
  { action: "type", observation, text: "🌱".repeat(1001) },
  { action: "type", observation, text: "row1\nrow2" },
  { action: "type", observation, text: "" },
  { action: "inspect", app: "../Fixture" },
  { action: "open", app: "A".repeat(101) },
  { action: "inspect", app: "e\u0301".repeat(51) },
  { action: "key", observation: "stale", key: "cmd+f" },
  { action: "apps", unknown: 1 },
];
for (const app of ["A".repeat(100), "𠮷".repeat(100)]) {
  const probe = { action: "inspect", app };
  NodeAssert.deepEqual(validateComputerArguments(probe), probe);
}
for (const action of actions)
  NodeAssert.deepEqual(validateComputerArguments({ ...action, toolSummary: "label" }), action);
for (const invalid of denied) NodeAssert.equal(validateComputerArguments(invalid), undefined);
const [test] = process.argv.slice(2);
NodeAssert.ok(test && NodePath.isAbsolute(test));
const schema = NodePath.resolve("apps/server/src/mcp/deskComputer.schema.json");
NodeAssert.deepEqual(
  actions.map((entry) => entry.action),
  JSON.parse(NodeFS.readFileSync(schema, "utf8")).properties.action.enum,
);
const calls = new Map();
const mistakes = [];
const server = NodeHttp.createServer(async (req, res) => {
  try {
    NodeAssert.equal(req.method, "POST");
    const path = req.url;
    calls.set(path, (calls.get(path) ?? 0) + 1);
    let input = "";
    for await (const chunk of req) input += chunk;
    const body = JSON.parse(input);
    NodeAssert.equal(req.headers.cookie, undefined);
    NodeAssert.ok(!input.includes("Bearer"));
    NodeAssert.equal(req.headers["content-type"], "application/json");
    const messages = path === "/messages";
    const responses = path === "/responses";
    NodeAssert.equal(
      req.headers[messages ? "x-api-key" : "authorization"],
      messages ? "fixture" : "Bearer fixture",
    );
    if (path === "/redirect/chat/completions") {
      res.writeHead(307, { location: "/must-never-receive" }).end();
      return;
    }
    if (path.startsWith("/unauthorized/") || path.startsWith("/ratelimit/")) {
      res.writeHead(path.startsWith("/ratelimit/") ? 429 : 401).end("fixture");
      return;
    }
    if (path.startsWith("/check-")) {
      const code = path.slice(7).split("/")[0];
      if (code === "slow") {
        setTimeout(() => res.end("{}"), 1500);
      } else if (code === "malformed") {
        res.writeHead(200).end("internal-sensitive-response");
      } else {
        NodeAssert.ok(["400", "403", "404", "422", "503"].includes(code));
        res.writeHead(Number(code)).end("internal-sensitive-response");
      }
      return;
    }
    NodeAssert.ok(messages || responses || path === "/chat/completions");
    if (messages) {
      NodeAssert.equal(req.headers["anthropic-version"], "2023-06-01");
      NodeAssert.equal(body.output_config.effort, "medium");
    } else if (responses) {
      NodeAssert.equal(body.store, false);
      NodeAssert.equal(body.reasoning.effort, "high");
    } else if (body.thinking) {
      NodeAssert.equal(body.thinking.type, "enabled");
      NodeAssert.equal(body.reasoning_effort, "high");
    } else NodeAssert.equal(body.enable_thinking, true);
    const list = body.input ?? body.messages;
    NodeAssert.deepEqual(
      list.slice(0, 3).map((item) => item.role),
      ["user", "assistant", "user"],
    );
    NodeAssert.equal(body.tools.length, 1);
    const tool = body.tools[0].function ?? body.tools[0];
    NodeAssert.equal(tool.name, "computer_use");
    NodeAssert.ok(
      !(tool.parameters ?? tool.input_schema).properties.action.enum.includes("screenshot"),
    );
    const first = list.length === 3;
    if (!first) NodeAssert.ok(JSON.stringify(list.at(-1)).includes("fixture-success"));
    const name = "computer_use";
    const id = "test-id";
    const args = { action: "apps" };
    const result = messages
      ? {
          content: first
            ? [{ type: "tool_use", name, id, input: args }]
            : [{ type: "text", text: "qa" }],
        }
      : responses
        ? {
            status: "completed",
            output: first
              ? [{ type: "function_call", call_id: id, name, arguments: JSON.stringify(args) }]
              : [{ type: "message", content: [{ type: "output_text", text: "qa" }] }],
          }
        : {
            choices: [
              {
                message: first
                  ? {
                      tool_calls: [
                        {
                          type: "function",
                          id,
                          function: { name, arguments: JSON.stringify(args) },
                        },
                      ],
                    }
                  : { content: "qa" },
              },
            ],
          };
    res
      .writeHead(200, {
        "content-type": "application/json",
        "set-cookie": "test-only=must-not-send; Path=/",
      })
      .end(JSON.stringify(result));
  } catch (error) {
    mistakes.push(error);
    res.writeHead(400).end();
  }
});
server.listen(0, "127.0.0.1");
await NodeEvents.once(server, "listening");
try {
  const { stdout } = await NodeUtil.promisify(NodeChildProcess.execFile)(
    test,
    [String(server.address().port), schema, JSON.stringify({ paths, api, actions, denied })],
    { timeout: 35000 },
  );
  console.log(stdout.trim());
  NodeAssert.equal(calls.get("/must-never-receive"), undefined);
  NodeAssert.equal(calls.get("/messages"), 2);
  NodeAssert.equal(calls.get("/responses"), 2);
  NodeAssert.equal(calls.get("/chat/completions"), 4);
  NodeAssert.equal(calls.get("/redirect/chat/completions"), 1);
  NodeAssert.equal(calls.get("/unauthorized/chat/completions"), 1);
  NodeAssert.equal(calls.get("/ratelimit/chat/completions"), 1);
  for (const name of ["400", "403", "404", "422", "503", "malformed", "slow"])
    NodeAssert.equal(calls.get("/check-" + name + "/chat/completions"), 1, name);
  console.log(
    "PASS local transport observed no credential redirect, cookies, or automatic retries",
  );
} catch (error) {
  throw mistakes[0] ?? error;
} finally {
  server.close();
}
