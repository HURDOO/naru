import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { orchestrationSkillMarkdown } from "../src/agent-runtime/orchestration-skill.js";

describe("naru-orchestration skill", () => {
  it("keeps skills/naru-orchestration/SKILL.md identical to the managed agents' guidance", async () => {
    const file = await readFile(
      new URL("../../../skills/naru-orchestration/SKILL.md", import.meta.url),
      "utf8",
    );
    expect(file).toBe(orchestrationSkillMarkdown());
  });
});
