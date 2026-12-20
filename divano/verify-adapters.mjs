// Serialized into the two disposable peers only. Never writes a session URL, header or tool body.
async function probeComputer(server, path, source) {
  const fs = await import("node:fs");
  const log = (value) => fs.appendFileSync(path, source + " " + value + "\n");
  if (!server?.url) return log("unavailable-" + (server?.type || "missing"));
  const endpoint = new URL(server.url);
  if (endpoint.origin !== "http://127.0.0.1:42873" || endpoint.pathname !== "/mcp")
    return log("wrong-fixture-endpoint");
  const headers = Array.isArray(server.headers)
    ? Object.fromEntries(server.headers.map((h) => [h.name, h.value]))
    : (server.http_headers ?? server.headers);
  async function request(method, params) {
    const version = "2026-07-28";
    const info = {
      "io.modelcontextprotocol/protocolVersion": version,
      "io.modelcontextprotocol/clientCapabilities": {},
      "io.modelcontextprotocol/clientInfo": { name: "desk-qa", version: "1.0" },
    };
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(4500),
      headers: {
        ...headers,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-method": method,
        "mcp-protocol-version": version,
        ...(params.name ? { "mcp-name": params.name } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: info } }),
    });
    if (!response.ok) return { error: { code: "status-" + response.status } };
    const data = await response.text();
    return JSON.parse(
      data.startsWith("event:") || data.startsWith("data:")
        ? data
            .split("\n")
            .find((s) => s.startsWith("data:"))
            .slice(5)
        : data,
    );
  }
  try {
    const listed = await request("tools/list", {});
    const names = listed?.result?.tools?.map((t) => t.name) ?? [];
    log(
      names.includes("computer_use")
        ? "listed"
        : "hidden-" + (listed.error?.code ?? names.slice(0, 8).join(",")),
    );
    for (const action of ["apps", "inspect"]) {
      const reply = await request("tools/call", {
        name: "computer_use",
        arguments: action === "apps" ? { action } : { action, app: "Synthetic" },
      });
      const content = reply.result?.content?.[0]?.text;
      log(
        content === "fixture-only"
          ? "executed"
          : content === "fixture-decline" && reply.result?.isError
            ? "refused"
            : "blocked-" +
              (reply.error?.code ??
                (content?.includes("No active")
                  ? "inactive"
                  : content?.includes("local active")
                    ? "no-caller"
                    : "other")),
      );
    }
  } catch (error) {
    log("failed-" + error.name);
  }
}

export function withComputerFixture(source, path, provider) {
  const helper = `let serverForTest; let tested=false;\nconst probe=${probeComputer.toString()};\n`;
  const run = `if(!tested) {tested=true; await probe(serverForTest,${JSON.stringify(path)},${JSON.stringify(provider)});}`;
  if (provider === "codex") {
    return (
      helper +
      source
        .replace('rl.on("line", (line) => {', 'rl.on("line", async (line) => {')
        .replace(
          "const { id, method } = message;",
          `const { id, method } = message;
        if (message.params?.config?.["mcp_servers.t3-code"]) serverForTest=message.params.config["mcp_servers.t3-code"];`,
        )
        .replace(
          "for (const notification of script.notifications)",
          run + "\nfor (const notification of script.notifications)",
        )
    );
  }
  return (
    helper +
    source
      .replace("#!/usr/bin/env node", "")
      .replace("agent.handleCreateSession(() =>", "agent.handleCreateSession((info) =>")
      .replace(
        "if (newSessionErrorData !== undefined) {",
        'serverForTest=info.mcpServers?.find(s=>s.name==="t3-code"); if (newSessionErrorData !== undefined) {',
      )
      .replace(
        "beginAcpMockPrompt(cancelledSessions, requestedSessionId);",
        `yield* Effect.promise(async()=>{${run}}); beginAcpMockPrompt(cancelledSessions, requestedSessionId);`,
      )
  );
}

export function mockAgyQuota() {
  const reset_time = new Date(Date.now() + 600000).toISOString();
  const groups = [
    {
      name: "Gemini Models",
      buckets: [
        { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.43, reset_time },
        { id: "gemini-5h", window: "5h", remaining_fraction: 0.61, reset_time },
      ],
    },
  ];
  return `if [[ "$*" == *"usage --json"* ]]; then echo '${JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups } } })}';exit 0;fi`;
}

export const mockCodexQuota = `if(method==="config/read"){write({id,result:{config:{model_provider:"openai"},origins:{},layers:null}});return;}
if(method==="account/rateLimits/read") {
  const resetsAt=Math.floor(Date.now()/1000)+7200;
  const rateLimits={limitId:"codex",limitName:null,planType:"plus",credits:null,rateLimitReachedType:null,
    primary:{usedPercent:22,windowDurationMins:300,resetsAt},secondary:{usedPercent:9,windowDurationMins:10080,resetsAt}};
  write({id,result:{rateLimits,rateLimitsByLimitId:{codex:rateLimits}}});return;
}`;
