import { homedir } from "node:os";
import { inspectHookPlugin, installHookPlugin, removeHookPlugin } from "./hook-plugin.js";

const command = process.argv[2] ?? "check";
const home = homedir();
try {
  switch (command) {
    case "check":
      process.stdout.write(`naru antigravity plugin: ${inspectHookPlugin(home)}\n`);
      break;
    case "install":
      process.stdout.write(`naru antigravity plugin: ${installHookPlugin(home)} -> current\n`);
      break;
    case "remove":
      process.stdout.write(`naru antigravity plugin: ${removeHookPlugin(home)} -> absent\n`);
      break;
    default:
      process.stderr.write("usage: workstation:antigravity:plugin <check|install|remove>\n");
      process.exitCode = 2;
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : "failed"}\n`);
  process.exitCode = 1;
}
