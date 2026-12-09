import { DURABLE_SESSION_INTEGRATION_BOOTSTRAP_ENV } from "@naru/durable-session-integration";
import { runAgentChild } from "./agent-child-process.js";
import { requestCodexIntegration } from "./integrations/codex/client.js";
import { NARU_CODEX_INTEGRATION_SOCKET_ENV } from "./integrations/codex/protocol.js";

const bootstrap = process.env[DURABLE_SESSION_INTEGRATION_BOOTSTRAP_ENV];
const socketPath = process.env[NARU_CODEX_INTEGRATION_SOCKET_ENV];
if (bootstrap === undefined || socketPath === undefined) {
  process.stderr.write("NARU_CLAUDE_INTEGRATION_UNAVAILABLE\n");
  process.exitCode = 1;
} else {
  const reply = await requestCodexIntegration(socketPath, {
    version: 1,
    type: "claude-launch",
    bootstrap,
  });
  if (reply?.ok !== true || reply.type !== "claude-launch") {
    process.stderr.write("NARU_CLAUDE_INTEGRATION_DENIED\n");
    process.exitCode = 1;
  } else {
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      NARU_PTY_HOSTED: "1",
      NARU_CLAUDE_HOOK_BOOTSTRAP: bootstrap,
      // A managed agent runner's private channel (AP-T14); the reply schema admits nothing else.
      ...reply.plan.environment,
    };
    delete environment[DURABLE_SESSION_INTEGRATION_BOOTSTRAP_ENV];
    process.exitCode = await runAgentChild(
      reply.plan.executable,
      reply.plan.args,
      environment,
      "NARU_CLAUDE_LAUNCH_FAILED",
    );
  }
}
