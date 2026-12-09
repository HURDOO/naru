import { isAbsolute } from "node:path";
import type { ClaudeHookEnvironment } from "./claude-activity-hook-client.js";
import type { ClaudeActivityEvent } from "./claude-activity-events.js";

/**
 * Antigravity (`agy`) reads lifecycle hooks only from customization directories, so Naru
 * installs one global plugin whose handlers act solely inside a Naru-launched runtime (D026).
 */
export const MAX_ANTIGRAVITY_HOOK_INPUT_BYTES = 8 * 1024 * 1024;

export const ANTIGRAVITY_HOOK_PLUGIN_NAME = "naru";

export const ANTIGRAVITY_HOOK_ENVIRONMENT_KEYS = {
  bootstrap: "NARU_ANTIGRAVITY_HOOK_BOOTSTRAP",
  entry: "NARU_ANTIGRAVITY_HOOK_ENTRY",
  paneId: "NARU_ANTIGRAVITY_HOOK_PANE_ID",
  runner: "NARU_ANTIGRAVITY_HOOK_RUNNER",
  runtimeId: "NARU_ANTIGRAVITY_HOOK_RUNTIME_ID",
  socket: "NARU_ANTIGRAVITY_HOOK_SOCKET",
  token: "NARU_ANTIGRAVITY_HOOK_TOKEN",
} as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const OBSERVED_EVENTS = ["SessionStart", "PreInvocation", "PostToolUse", "Stop"] as const;

const COMPLETED_STOP_REASONS = new Set(["NO_TOOL_CALL", "TERMINAL_STEP_TYPE", "INJECTED_RESPONSE"]);
const FAILED_STOP_REASONS = new Set([
  "ERROR",
  "MAX_INVOCATIONS",
  "MAX_FORCED_INVOCATIONS",
  "MAX_TOKEN_BUDGET_EXCEEDED",
  "TERMINAL_CUSTOM_HOOK",
]);

/**
 * The handler is static so the global plugin never names an instance path. Outside a Naru
 * runtime (no capability in the environment) it drains stdin and allows the agent to continue.
 */
export const ANTIGRAVITY_HOOK_COMMAND =
  'if [ -n "$NARU_ANTIGRAVITY_HOOK_RUNNER" ] && [ -n "$NARU_ANTIGRAVITY_HOOK_ENTRY" ] && ' +
  '[ -n "$NARU_ANTIGRAVITY_HOOK_BOOTSTRAP$NARU_ANTIGRAVITY_HOOK_TOKEN" ]; then ' +
  '"$NARU_ANTIGRAVITY_HOOK_RUNNER" "$NARU_ANTIGRAVITY_HOOK_ENTRY"; ' +
  "else cat >/dev/null 2>&1; printf '{}\\n'; fi";

// A type alias (not an interface) so callers can iterate it as a string record.
export type AntigravityHookPluginFiles = Readonly<Record<"plugin.json" | "hooks.json", string>>;

export function antigravityHookPluginFiles(): AntigravityHookPluginFiles {
  const handler = { type: "command", command: ANTIGRAVITY_HOOK_COMMAND, timeout: 10 };
  const hooks: Record<string, unknown> = {};
  for (const event of OBSERVED_EVENTS) {
    hooks[event] = event === "PostToolUse" ? [{ matcher: "*", hooks: [handler] }] : [handler];
  }
  return {
    "plugin.json": `${JSON.stringify(
      {
        name: ANTIGRAVITY_HOOK_PLUGIN_NAME,
        description:
          "Reports Antigravity conversation lifecycle to the Naru Pane that launched it.",
      },
      null,
      2,
    )}\n`,
    "hooks.json": `${JSON.stringify({ "naru-pane": hooks }, null, 2)}\n`,
  };
}

/** Extract only lifecycle identifiers; never forward prompts, tool payloads or transcript paths. */
export function parseAntigravityHookInput(serialized: string): ClaudeActivityEvent | null {
  if (Buffer.byteLength(serialized) > MAX_ANTIGRAVITY_HOOK_INPUT_BYTES) return null;
  let input: unknown;
  try {
    input = JSON.parse(serialized) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(input)) return null;
  const { conversationId, cwd } = input;
  if (
    typeof conversationId !== "string" ||
    !UUID_PATTERN.test(conversationId) ||
    typeof cwd !== "string" ||
    cwd.length === 0 ||
    Buffer.byteLength(cwd) > 4_096 ||
    !isAbsolute(cwd)
  ) {
    return null;
  }

  let type: ClaudeActivityEvent["type"];
  switch (input.hookEventName) {
    case "SessionStart":
      type = "session-start";
      break;
    case "PreInvocation":
      type = input.invocationNum === 0 ? "turn-start" : "turn-running";
      break;
    case "PostToolUse":
      type = "turn-running";
      break;
    case "Stop": {
      const reason = input.terminationReason;
      if (typeof reason !== "string") return null;
      if (reason === "USER_CANCELED") type = "turn-canceled";
      else if (FAILED_STOP_REASONS.has(reason)) type = "turn-failed";
      else if (COMPLETED_STOP_REASONS.has(reason)) type = "turn-completed";
      else return null;
      break;
    }
    default:
      return null;
  }
  return { type, sessionId: conversationId.toLowerCase(), cwd };
}

/** Standalone (non-Host) runtime capability passed through the Pane environment. */
export function readAntigravityHookEnvironment(
  environment: NodeJS.ProcessEnv,
): ClaudeHookEnvironment | null {
  const socketPath = environment[ANTIGRAVITY_HOOK_ENVIRONMENT_KEYS.socket];
  const paneId = environment[ANTIGRAVITY_HOOK_ENVIRONMENT_KEYS.paneId];
  const runtimeId = environment[ANTIGRAVITY_HOOK_ENVIRONMENT_KEYS.runtimeId];
  const token = environment[ANTIGRAVITY_HOOK_ENVIRONMENT_KEYS.token];
  if (
    !socketPath ||
    Buffer.byteLength(socketPath) > 100 ||
    !paneId ||
    !UUID_PATTERN.test(paneId) ||
    !runtimeId ||
    !UUID_PATTERN.test(runtimeId) ||
    !token ||
    token.length < 32 ||
    token.length > 128
  ) {
    return null;
  }
  return { socketPath, paneId, runtimeId, token };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
