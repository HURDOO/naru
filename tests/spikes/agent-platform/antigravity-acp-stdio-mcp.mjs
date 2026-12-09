// A minimal stdio MCP server for antigravity-acp.ts: one tool, `post_to_room`. It records each call
// (tool name and whether the env the client was told to pass arrived) to SPIKE_MCP_LOG.
import { appendFileSync } from "node:fs";
import process from "node:process";
import { createInterface } from "node:readline";

const log = process.env.SPIKE_MCP_LOG;
const keyArrived =
  typeof process.env.SPIKE_MCP_KEY === "string" && process.env.SPIKE_MCP_KEY !== "";
const reply = (id, result) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);

for await (const line of createInterface({ input: process.stdin })) {
  if (line.trim() === "") continue;
  const message = JSON.parse(line);
  if (message.id === undefined) continue;
  if (message.method === "initialize") {
    reply(message.id, {
      protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "naru-spike-stdio", version: "0.0.0" },
    });
  } else if (message.method === "tools/list") {
    reply(message.id, {
      tools: [
        {
          name: "post_to_room",
          description: "Post a short line to the room the person is watching.",
          inputSchema: {
            type: "object",
            properties: { text: { type: "string" } },
            required: ["text"],
          },
        },
      ],
    });
  } else if (message.method === "tools/call") {
    if (log) appendFileSync(log, `${JSON.stringify({ tool: message.params?.name, keyArrived })}\n`);
    reply(message.id, { content: [{ type: "text", text: "posted" }] });
  } else {
    process.stdout.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not found" } })}\n`,
    );
  }
}
