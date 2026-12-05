import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_HOOK_COMMAND,
  antigravityHookPluginFiles,
  MAX_ANTIGRAVITY_HOOK_INPUT_BYTES,
  parseAntigravityHookInput,
  readAntigravityHookEnvironment,
} from "../src/antigravity-hook.js";
import type { ClaudeActivityEvent } from "../src/claude-activity-events.js";
import { CodexSessionHookServer } from "../src/codex-session-hook.js";

const paneId = "11111111-1111-4111-8111-111111111111";
const runtimeId = "22222222-2222-4222-8222-222222222222";
const conversationId = "33333333-3333-4333-8333-333333333333";
const cwd = "/tmp/naru-antigravity-hook-project";

describe("Antigravity hook", () => {
  it("maps agy lifecycle hooks to redacted lifecycle signals", () => {
    const base = {
      conversationId,
      cwd,
      workspacePaths: [cwd],
      transcriptPath: "/must/not/forward.jsonl",
      artifactDirectoryPath: "/must/not/forward",
      lastUserInput: "private prompt",
      modelName: "fixture",
    };
    const cases = [
      [{ hookEventName: "SessionStart" }, "session-start"],
      [{ hookEventName: "PreInvocation", invocationNum: 0 }, "turn-start"],
      [{ hookEventName: "PreInvocation", invocationNum: 3 }, "turn-running"],
      [{ hookEventName: "PostToolUse", toolCall: { name: "run_command" } }, "turn-running"],
      [{ hookEventName: "Stop", terminationReason: "NO_TOOL_CALL" }, "turn-completed"],
      [{ hookEventName: "Stop", terminationReason: "TERMINAL_STEP_TYPE" }, "turn-completed"],
      [{ hookEventName: "Stop", terminationReason: "USER_CANCELED" }, "turn-canceled"],
      [{ hookEventName: "Stop", terminationReason: "ERROR" }, "turn-failed"],
      [{ hookEventName: "Stop", terminationReason: "MAX_INVOCATIONS" }, "turn-failed"],
    ] as const;
    for (const [extra, type] of cases) {
      expect(parseAntigravityHookInput(JSON.stringify({ ...base, ...extra }))).toEqual({
        type,
        sessionId: conversationId,
        cwd,
      });
    }
    const uppercase = conversationId.toUpperCase();
    expect(
      parseAntigravityHookInput(
        JSON.stringify({ ...base, conversationId: uppercase, hookEventName: "SessionStart" }),
      )?.sessionId,
    ).toBe(conversationId);

    for (const rejected of [
      { ...base, hookEventName: "PreToolUse" },
      { ...base, hookEventName: "Stop", terminationReason: "SOMETHING_NEW" },
      { ...base, hookEventName: "Stop" },
      { ...base, conversationId: "not-a-uuid", hookEventName: "SessionStart" },
      { ...base, cwd: "relative/path", hookEventName: "SessionStart" },
      { ...base, cwd: undefined, hookEventName: "SessionStart" },
    ]) {
      expect(parseAntigravityHookInput(JSON.stringify(rejected))).toBeNull();
    }
    expect(parseAntigravityHookInput("not json")).toBeNull();
    expect(parseAntigravityHookInput("[]")).toBeNull();
    expect(parseAntigravityHookInput(" ".repeat(MAX_ANTIGRAVITY_HOOK_INPUT_BYTES + 1))).toBeNull();
  });

  it("generates a static global plugin without instance paths", () => {
    const files = antigravityHookPluginFiles();
    expect(JSON.parse(files["plugin.json"])).toMatchObject({ name: "naru" });
    const hooks = JSON.parse(files["hooks.json"]) as Record<string, Record<string, unknown>>;
    const handler = { type: "command", command: ANTIGRAVITY_HOOK_COMMAND, timeout: 10 };
    expect(hooks).toEqual({
      "naru-pane": {
        SessionStart: [handler],
        PreInvocation: [handler],
        PostToolUse: [{ matcher: "*", hooks: [handler] }],
        Stop: [handler],
      },
    });
    expect(files["hooks.json"]).not.toMatch(/\/Users\/|\/private\/|Application Support/);
  });

  it("is a no-op that lets agy continue outside a Naru runtime", async () => {
    const result = await runShellHook(
      JSON.stringify({ conversationId, cwd, hookEventName: "SessionStart" }),
      // A Naru terminal Pane inherits runner/entry, but never a runtime capability.
      { NARU_ANTIGRAVITY_HOOK_RUNNER: "/bin/false", NARU_ANTIGRAVITY_HOOK_ENTRY: "/bin/false" },
    );
    expect(result).toEqual({ exitCode: 0, stdout: "{}\n", stderr: "" });
  });

  it("forwards only redacted identifiers from a standalone Pane capability", async () => {
    const base = await mkdtemp(join(tmpdir(), "naru-agy-hook-"));
    const server = new CodexSessionHookServer({
      dataDirectory: base,
      runner: join(process.cwd(), "node_modules/.bin/tsx"),
      entrypoint: "/test/codex-hook.js",
      antigravityEntrypoint: fileURLToPath(
        new URL("../src/antigravity-hook-cli.ts", import.meta.url),
      ),
    });
    const received: ClaudeActivityEvent[] = [];
    await server.start();
    try {
      const registration = server.registerAntigravity({
        paneId,
        runtimeId,
        cwd,
        onEvent: (event) => received.push(event),
      });
      expect(readAntigravityHookEnvironment(registration.environment)).toMatchObject({
        paneId,
        runtimeId,
      });
      expect(() =>
        server.registerClaude({ paneId, runtimeId, cwd, onEvent: () => undefined }),
      ).toThrow();
      const result = await runShellHook(
        JSON.stringify({
          conversationId,
          cwd,
          hookEventName: "PreInvocation",
          invocationNum: 0,
          lastUserInput: "private prompt",
          transcriptPath: "/must/not/be-emitted.jsonl",
        }),
        registration.environment,
      );
      expect(result).toEqual({ exitCode: 0, stdout: "{}\n", stderr: "" });
      expect(received).toEqual([{ type: "turn-start", sessionId: conversationId, cwd }]);

      // Another project's agy (same capability, different cwd) is rejected but still continues.
      const other = await runShellHook(
        JSON.stringify({ conversationId, cwd: "/tmp/elsewhere", hookEventName: "SessionStart" }),
        registration.environment,
      );
      expect(other.stdout).toBe("{}\n");
      expect(received).toHaveLength(1);
      registration.dispose();
    } finally {
      await server.close();
    }
  });
});

function runShellHook(
  input: string,
  environment: Readonly<Record<string, string>>,
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  const inherited: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith("NARU_")) inherited[key] = value;
  }
  return new Promise((resolve, reject) => {
    const child = spawn("/bin/sh", ["-c", ANTIGRAVITY_HOOK_COMMAND], {
      env: { ...inherited, ...environment },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.once("error", reject);
    child.once("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
    child.stdin.end(input);
  });
}
