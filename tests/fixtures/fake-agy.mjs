#!/usr/bin/env node
/* global process */
// Fake Antigravity CLI: like agy, it reports lifecycle hooks only once a turn starts, and a
// `--conversation <id>` resume emits no SessionStart.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

const conversationIndex = process.argv.indexOf("--conversation");
const resumedId = conversationIndex === -1 ? null : (process.argv[conversationIndex + 1] ?? null);
const source = resumedId === null ? "startup" : "resume";
const conversationId = resumedId ?? randomUUID();
let sessionStarted = resumedId !== null;

async function emitHook(hookEventName, extra = {}) {
  const runner = process.env.NARU_ANTIGRAVITY_HOOK_RUNNER;
  const entry = process.env.NARU_ANTIGRAVITY_HOOK_ENTRY;
  if (!runner || !entry) return;
  await new Promise((resolve) => {
    const child = spawn(runner, [entry], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.once("error", () => resolve());
    child.once("close", () => resolve());
    child.stdin.end(
      JSON.stringify({
        conversationId,
        cwd: process.cwd(),
        hookEventName,
        lastUserInput: "not forwarded",
        ...extra,
      }),
    );
  });
}

process.stdout.write(`FAKE_AGY_SESSION ${source} ${conversationId}\r\nFAKE_AGY_READY\r\n`);
if (process.stdin.isTTY && typeof process.stdin.setRawMode === "function") {
  process.stdin.setRawMode(true);
}
process.stdin.setEncoding("utf8");
let inputBuffer = "";
process.stdin.on("data", (input) => {
  inputBuffer = `${inputBuffer}${input}`.slice(-256);
  if (inputBuffer.includes("hello")) {
    inputBuffer = "";
    void (async () => {
      if (!sessionStarted) {
        sessionStarted = true;
        await emitHook("SessionStart");
      }
      await emitHook("PreInvocation", { invocationNum: 0 });
      process.stdout.write("FAKE_AGY_RUNNING\r\n");
      await emitHook("Stop", { terminationReason: "NO_TOOL_CALL", executionNum: 0 });
      process.stdout.write("FAKE_AGY_TURN_DONE\r\n");
    })();
    return;
  }
  if (inputBuffer.includes("quit")) {
    inputBuffer = "";
    process.exit(0);
  }
});
process.stdin.resume();
