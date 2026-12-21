import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeHttp from "node:http";
import * as NodeUtil from "node:util";
import * as NodePath from "node:path";

const [test] = process.argv.slice(2);
NodeAssert.ok(test && NodePath.isAbsolute(test));
const schema = NodePath.resolve("apps/server/src/mcp/deskComputer.schema.json");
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
    [String(server.address().port), schema],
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
