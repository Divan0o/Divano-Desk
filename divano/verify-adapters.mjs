// Serialized into the two disposable peers only. Never writes a session URL, header or tool body.
async function probeComputer(server, path, source, profile = "service") {
  const fs = await import("node:fs");
  const log = (value) => fs.appendFileSync(path, source + " " + value + "\n");
  if (profile !== "service" && profile !== "web") return log("invalid-profile");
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
    const unexpected = names.filter((n) => n !== "computer_use" && n !== "tool_call");
    log(
      !names.includes("computer_use")
        ? "hidden-" + (listed.error?.code ?? names.slice(0, 8).join(","))
        : profile === "service"
          ? unexpected.length > 0
            ? "unexpected-tools-" + unexpected.slice(0, 8).join(",")
            : "listed"
          : unexpected.length > 0
            ? "listed"
            : "missing-generic-tools",
    );
    for (const action of ["apps", "inspect"]) {
      const reply = await request("tools/call", {
        name: "computer_use",
        arguments:
          action === "apps"
            ? { action, toolSummary: "List fixture apps" }
            : { action, app: "Synthetic", toolSummary: "Inspect fixture" },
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
    const invoke = (args, indirect) =>
      request(
        "tools/call",
        indirect
          ? { name: "tool_call", arguments: { name: "computer_use", arguments: args } }
          : { name: "computer_use", arguments: args },
      );
    const via = await invoke({ action: "apps", toolSummary: "Display only" }, true);
    log(via.result?.content?.[0]?.text === "fixture-only" ? "via-tool-call" : "tool-call-failed");
    const longSummary = "s".repeat(1200);
    const longDirect = await invoke({ action: "apps", toolSummary: longSummary }, false);
    const longProxy = await invoke({ action: "apps", toolSummary: longSummary }, true);
    log(
      longDirect.result?.content?.[0]?.text === "fixture-only" &&
        longProxy.result?.content?.[0]?.text === "fixture-only"
        ? "accepted-long-summary"
        : "long-summary-failed",
    );
    const outerSummary = await request("tools/call", {
      name: "tool_call",
      arguments: {
        name: "computer_use",
        arguments: { action: "apps" },
        toolSummary: "Outer display only",
      },
    });
    log(
      outerSummary.result?.content?.[0]?.text === "fixture-only"
        ? "accepted-outer-summary"
        : "outer-summary-failed",
    );
    const rejected = (reply) =>
      (Boolean(reply?.error) && !/^status-5/.test(String(reply.error.code))) ||
      reply?.result?.isError === true;
    let deep = "leaf";
    for (let i = 0; i < 64; i++) deep = { next: deep };
    const badArgs = [
      { action: "apps", toolSummary: false },
      { action: "apps", toolSummary: { action: "apps" } },
      { action: "apps", toolSummary: ["bad"] },
      { action: "apps", toolSummary: 123 },
      { action: "apps", toolSummary: null },
      { action: "apps", toolSummary: "x".repeat(5967) },
      { action: "apps", toolSummary: "x".repeat(6010) },
      { action: "apps", hidden: "nope" },
      JSON.parse('{"action":"apps","__proto__":{"polluted":true}}'),
      { action: "apps", app: { name: "Synthetic" } },
      { action: "apps", x: [1] },
      { action: "apps", x: 1.5 },
      { action: "apps", element: "0" },
      { action: "apps", deep },
      { action: "click", x: 1, y: 1 },
      { action: "click", x: 1001, y: 1, observation: crypto.randomUUID() },
      { action: "drag", x: 1, y: 1, observation: crypto.randomUUID() },
      { action: "scroll", delta: 0, x: 0, y: 0, observation: crypto.randomUUID() },
      { action: "press", element: 200, observation: crypto.randomUUID() },
      { action: "type", text: "🌱".repeat(1001), observation: crypto.randomUUID() },
      { toolSummary: "missing action" },
    ];
    for (const indirect of [false, true]) {
      for (const bad of badArgs) {
        const invalid = await invoke(bad, indirect);
        if (!rejected(invalid)) return log("admitted-invalid");
      }
    }
    if (profile === "service") {
      const badOuter = [
        { name: "computer_use", arguments: { action: "apps" }, extra: true },
        { name: "computer_use", arguments: { action: "apps" }, toolSummary: false },
        { name: "computer_use", arguments: { action: "apps" }, toolSummary: "x".repeat(1025) },
        { name: "tool_search", arguments: { query: "computer" } },
        { name: "tool_call", arguments: { name: "computer_use", arguments: { action: "apps" } } },
        { name: "COMPUTER_USE", arguments: { action: "apps" } },
        { name: " computer_use ", arguments: { action: "apps" } },
        { name: "t3_thread_list", arguments: {} },
        { name: "", arguments: { action: "apps" } },
      ];
      for (const outer of badOuter) {
        const invalid = await request("tools/call", { name: "tool_call", arguments: outer });
        if (!rejected(invalid)) return log("admitted-invalid");
      }
    }
    log("rejected-invalid");
  } catch (error) {
    log("failed-" + error.name);
  }
}

// Emit wire events from a disposable Codex peer. The acceptance never reaches a real desktop.
const codexApproval = `
if(JSON.stringify(message.params.input).includes("sine-qa-codex-card")){
  const app="local.sine.actionlab";
  const tool={type:"mcpToolCall",id:"qa-tool",server:"t3-code",tool:"computer_use",arguments:{action:"inspect",app},status:"inProgress",result:null,error:null,durationMs:null};
  write({jsonrpc:"2.0",method:"item/started",params:{threadId:rootThreadId,turnId:turn.id,item:tool,startedAtMs:Date.now()}});
  write({jsonrpc:"2.0",id:9101,method:"mcpServer/elicitation/request",params:{
    threadId:rootThreadId,turnId:turn.id,serverName:"t3-code",mode:"form",
    message:'Allow the t3-code MCP server to run tool "computer_use"?',
    _meta:{app_name:app,persist:["session"]},
    requestedSchema:{type:"object",properties:{approval:{type:"string",oneOf:[{const:"once",title:"Approve"},{const:"session",title:"Always allow this session"}]}},required:["approval"]}
  }});
  return;
}`;
const codexDecision = `
if (message.id===9101 && !message.method && activeTurn) {
  const threadId=script.rootThreadId,turnId=activeTurn.id;
  const confirmed=message.result?.action==="accept" && message.result.content?.approval==="once";
  write({jsonrpc:"2.0",method:"item/completed",params:{threadId,turnId,completedAtMs:Date.now(),item:{
    id:"qa-tool",type:"mcpToolCall",server:"t3-code",tool:"computer_use",arguments:{action:"inspect",app:"local.sine.actionlab"},
    status:"completed",result:{content:[{type:"text",text:"fixture"}],structuredContent:null},error:null,durationMs:1
  }}});
  write({jsonrpc:"2.0",method:"item/completed",params:{threadId,turnId,completedAtMs:Date.now(),item:{
    type:"agentMessage",id:"qa-answer",text:confirmed?"模拟单次允许已收到":"模拟审批范围错误",phase:"final_answer"
  }}});
  write({jsonrpc:"2.0",method:"turn/completed",params:{threadId,turn:{...activeTurn,status:"completed"}}});
  return;
}`;

export function withComputerFixture(source, path, provider, profile = "service") {
  if (profile !== "service" && profile !== "web") {
    throw new Error("Unknown computer fixture profile: " + String(profile));
  }
  const helper = `let serverForTest; let tested=false;\nconst probe=${probeComputer.toString()};\n`;
  const run = `if(!tested) {tested=true; await probe(serverForTest,${JSON.stringify(path)},${JSON.stringify(provider)},${JSON.stringify(profile)});}`;
  if (provider === "codex") {
    return (
      helper +
      source
        .replace(
          "if (openServerRequests.has(id)) {",
          codexDecision + "\nif (openServerRequests.has(id)) {",
        )
        .replace('rl.on("line", (line) => {', 'rl.on("line", async (line) => {')
        .replace(
          "const { id, method } = message;",
          `const { id, method } = message;
        if (message.params?.config?.["mcp_servers.t3-code"]) serverForTest=message.params.config["mcp_servers.t3-code"];`,
        )
        .replace(
          "for (const notification of script.notifications)",
          run + codexApproval + "\nfor (const notification of script.notifications)",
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
        `yield* Effect.promise(async()=>{${run}}); beginAcpMockPrompt(cancelledSessions, requestedSessionId);
        if (JSON.stringify(request.prompt).includes("sine-qa-approval")) {
          const title="Run mcp_t3-code_computer_use";
          const toolCall={
            toolCallId:"sine-approval-fixture-"+crypto.randomUUID(),title,kind:"other",
            status:"pending",rawInput:{action:"inspect",app:"local.sine.actionlab",toolSummary:"操作练习"}
          };
          yield* agent.client.sessionUpdate({sessionId:requestedSessionId,update:{sessionUpdate:"tool_call_update",...toolCall}});
          const decision=yield* agent.client.requestPermission({
            sessionId:requestedSessionId,title,
            subject:{type:"tool_call",toolCall},
            options:[{optionId:"fixture_ok",name:"Allow once",kind:"allow_once"},{optionId:"fixture_no",name:"Reject",kind:"reject_once"}]
          });
          yield* agent.client.sessionUpdate({sessionId:requestedSessionId,update:{sessionUpdate:"tool_call_update",...toolCall,status:"completed",rawOutput:"fixture"}});
          yield* agent.client.sessionUpdate({sessionId:requestedSessionId,update:{sessionUpdate:"agent_message_chunk",messageId:"fixture-answer",content:{type:"text",text:"离线审批结果 "+decision.outcome.optionId}}});
          return yield* finishPrompt(requestedSessionId,"end_turn");
        }`,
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
