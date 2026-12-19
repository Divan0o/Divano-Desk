// Bundled at package time with T3's locked MCP SDK. Only stdio is available.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export async function serve({ inspect, verify, version }) {
  const server = new Server({ name: "divano-desk", version }, { capabilities: { tools: {} } });
  const actions = new Map([
    [
      "desk_inspect",
      {
        run: inspect,
        description:
          "Read local app integrity, version, UI/service match, tool availability and offline checks. No conversation or account data.",
      },
    ],
    [
      "desk_verify",
      {
        run: verify,
        description:
          "Run the bundled offline collaboration tests against synthetic receipts. No provider calls.",
      },
    ],
  ]);
  const running = new Map();
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: Array.from(actions, ([name, action]) => ({
      name,
      description: action.description,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const action = actions.get(params.name);
    if (!action || Object.keys(params.arguments ?? {}).length)
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: "Only desk_inspect and desk_verify with empty arguments are allowed.",
          },
        ],
      };
    try {
      if (!running.has(params.name))
        running.set(
          params.name,
          action.run().finally(() => running.delete(params.name)),
        );
      const report = await running.get(params.name);
      return {
        content: [{ type: "text", text: JSON.stringify(report) }],
        structuredContent: report,
      };
    } catch {
      return { isError: true, content: [{ type: "text", text: "Local check unavailable." }] };
    }
  });
  await server.connect(new StdioServerTransport());
}
