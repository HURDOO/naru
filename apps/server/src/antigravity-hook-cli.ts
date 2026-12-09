/**
 * Global Antigravity plugin hook. It always allows the agent to continue (`{}`), parses input
 * locally, and sends only redacted lifecycle identifiers to the Naru runtime that launched it.
 */
import {
  ANTIGRAVITY_HOOK_ENVIRONMENT_KEYS,
  MAX_ANTIGRAVITY_HOOK_INPUT_BYTES,
  parseAntigravityHookInput,
  readAntigravityHookEnvironment,
} from "./antigravity-hook.js";
import { sendClaudeActivityEvent } from "./claude-activity-hook-client.js";
import { requestCodexIntegration } from "./integrations/codex/client.js";
import { NARU_CODEX_INTEGRATION_SOCKET_ENV } from "./integrations/codex/protocol.js";

try {
  const input = await readStandardInput();
  const event = input === null ? null : parseAntigravityHookInput(input);
  if (event !== null) {
    const bootstrap = process.env[ANTIGRAVITY_HOOK_ENVIRONMENT_KEYS.bootstrap];
    const socketPath = process.env[NARU_CODEX_INTEGRATION_SOCKET_ENV];
    if (bootstrap !== undefined && socketPath !== undefined) {
      await requestCodexIntegration(socketPath, {
        version: 1,
        type: "antigravity-hook",
        bootstrap,
        event,
      });
    } else {
      const environment = readAntigravityHookEnvironment(process.env);
      if (environment !== null) await sendClaudeActivityEvent(event, environment);
    }
  }
} catch {
  // Observation must not affect Antigravity's tool, invocation or stop decisions.
}
process.stdout.write("{}\n");

async function readStandardInput(): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  let oversized = false;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.length;
    // Keep draining so the writer never blocks on a closed pipe.
    if (size > MAX_ANTIGRAVITY_HOOK_INPUT_BYTES) oversized = true;
    if (!oversized) chunks.push(bytes);
  }
  return oversized ? null : Buffer.concat(chunks).toString("utf8");
}
