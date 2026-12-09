import { lstatSync, mkdirSync, readFileSync, rmSync, type Stats, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ANTIGRAVITY_HOOK_PLUGIN_NAME,
  antigravityHookPluginFiles,
} from "../../../apps/server/src/antigravity-hook.js";

/**
 * Owner-only global Antigravity plugin that lets a Naru Pane learn its agy conversation (D026).
 * It lives beside, and never edits, other tools' `~/.gemini/config/hooks.json`.
 */
export type HookPluginState = "absent" | "current" | "outdated" | "foreign";

export function hookPluginDirectory(homeDirectory: string): string {
  return join(homeDirectory, ".gemini", "config", "plugins", ANTIGRAVITY_HOOK_PLUGIN_NAME);
}

export function inspectHookPlugin(homeDirectory: string): HookPluginState {
  const directory = hookPluginDirectory(homeDirectory);
  const metadata = lstatOrNull(directory);
  if (metadata === null) return "absent";
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) return "foreign";
  const expected: Readonly<Record<string, string>> = antigravityHookPluginFiles();
  let outdated = false;
  for (const [name, content] of Object.entries(expected)) {
    const path = join(directory, name);
    const file = lstatOrNull(path);
    if (file === null) {
      outdated = true;
      continue;
    }
    if (!file.isFile() || file.isSymbolicLink()) return "foreign";
    const current = readFileSync(path, "utf8");
    if (name === "plugin.json" && !isNaruPluginManifest(current)) return "foreign";
    if (current !== content) outdated = true;
  }
  return outdated ? "outdated" : "current";
}

export function installHookPlugin(homeDirectory: string): HookPluginState {
  const state = inspectHookPlugin(homeDirectory);
  if (state === "foreign") {
    throw new Error("A non-Naru Antigravity plugin already uses the Naru plugin directory.");
  }
  if (state === "current") return state;
  for (const segment of [".gemini", ".gemini/config", ".gemini/config/plugins"]) {
    const path = join(homeDirectory, segment);
    const metadata = lstatOrNull(path);
    if (metadata === null) mkdirSync(path, { mode: 0o700 });
    else if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw new Error(`Refusing to install through a non-directory path: ~/${segment}`);
    }
  }
  const directory = hookPluginDirectory(homeDirectory);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const files: Readonly<Record<string, string>> = antigravityHookPluginFiles();
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(directory, name), content, { mode: 0o600 });
  }
  return state;
}

export function removeHookPlugin(homeDirectory: string): HookPluginState {
  const state = inspectHookPlugin(homeDirectory);
  if (state === "foreign") {
    throw new Error("Refusing to remove an Antigravity plugin that Naru did not install.");
  }
  if (state !== "absent") rmSync(hookPluginDirectory(homeDirectory), { recursive: true });
  return state;
}

function isNaruPluginManifest(content: string): boolean {
  try {
    const value = JSON.parse(content) as unknown;
    return (
      typeof value === "object" &&
      value !== null &&
      "name" in value &&
      value.name === ANTIGRAVITY_HOOK_PLUGIN_NAME
    );
  } catch {
    return false;
  }
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}
