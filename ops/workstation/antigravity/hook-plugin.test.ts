import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  hookPluginDirectory,
  inspectHookPlugin,
  installHookPlugin,
  removeHookPlugin,
} from "./hook-plugin.js";

describe("Naru Antigravity hook plugin", () => {
  it("installs owner-only files beside other tools' hooks and removes only its own", () => {
    const home = mkdtempSync(join(tmpdir(), "naru-agy-home-"));
    mkdirSync(join(home, ".gemini", "config"), { recursive: true });
    const otherHooks = join(home, ".gemini", "config", "hooks.json");
    writeFileSync(otherHooks, '{"other-tool":{}}\n');

    expect(inspectHookPlugin(home)).toBe("absent");
    expect(installHookPlugin(home)).toBe("absent");
    expect(inspectHookPlugin(home)).toBe("current");
    expect(installHookPlugin(home)).toBe("current");
    const directory = hookPluginDirectory(home);
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(statSync(join(directory, "hooks.json")).mode & 0o777).toBe(0o600);

    writeFileSync(join(directory, "hooks.json"), "{}\n");
    expect(inspectHookPlugin(home)).toBe("outdated");
    expect(installHookPlugin(home)).toBe("outdated");
    expect(inspectHookPlugin(home)).toBe("current");

    expect(removeHookPlugin(home)).toBe("current");
    expect(inspectHookPlugin(home)).toBe("absent");
    expect(readFileSync(otherHooks, "utf8")).toBe('{"other-tool":{}}\n');
  });

  it("refuses foreign or symlinked plugin directories", () => {
    const home = mkdtempSync(join(tmpdir(), "naru-agy-home-"));
    const directory = hookPluginDirectory(home);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "plugin.json"), '{"name":"someone-else"}');
    expect(inspectHookPlugin(home)).toBe("foreign");
    expect(() => installHookPlugin(home)).toThrow(/non-Naru/);
    expect(() => removeHookPlugin(home)).toThrow(/did not install/);

    const linkedHome = mkdtempSync(join(tmpdir(), "naru-agy-home-"));
    mkdirSync(join(linkedHome, ".gemini", "config", "plugins"), { recursive: true });
    symlinkSync(directory, hookPluginDirectory(linkedHome));
    expect(inspectHookPlugin(linkedHome)).toBe("foreign");
  });
});
