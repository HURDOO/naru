import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Actor, AgentEvent } from "@naru/contracts/naru-agent/v1";
import { AgentPlatformCore, AgentPlatformError } from "../src/agent-platform/core.js";
import { OrchestratorWakeups, type WakeupBatch } from "../src/agent-platform/wakeups.js";
import { OutsideChangeWatch, statusChanges } from "../src/agent-runtime/outside-changes.js";
import { NaruRepository } from "../src/database.js";
import { SystemGitCommandRunner } from "../src/git-metadata.js";

const HUMAN: Actor = { kind: "human" };
const SYSTEM: Actor = { kind: "system" };

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("/usr/bin/git", args, {
    cwd,
    env: {
      PATH: "/usr/bin:/bin",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.test",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.test",
    },
    encoding: "utf8",
  }).trim();
}

/** A project checkout with an open job, its orchestrator, and the watch over it (AP-D071). */
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "naru-outside-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "blog");
  execFileSync("/bin/mkdir", ["-p", path]);
  git(path, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(path, "README.md"), "# blog\n");
  writeFileSync(join(path, ".gitignore"), "*.log\n");
  git(path, "add", ".");
  git(path, "commit", "--quiet", "-m", "initial");

  const repository = new NaruRepository(":memory:");
  cleanups.push(() => repository.close());
  const project = repository.createProject(path, "blog");
  let ordinal = 0;
  const key = () => `74000000-0000-4000-8000-${String(++ordinal).padStart(12, "0")}`;
  const core = new AgentPlatformCore(repository.agentPlatform);
  const ctx = (actor: Actor) => ({ actor, idempotencyKey: key() });
  const orchestrator = core.registerAgentSession(ctx(HUMAN), {
    projectId: project.id,
    role: "project-orchestrator",
    runtime: "claude",
    native: false,
    observation: "transcript",
    conversationWriter: "orchestrator",
  }).id;
  core.updateAgentRuntimeState(SYSTEM, { agentSessionId: orchestrator, status: "idle" });
  const goal = core.createHumanInstruction(ctx(HUMAN), {
    scope: { kind: "project", projectId: project.id },
    verbatim: "태그 페이지를 만들어 줘",
  });
  let working = false;
  const watch = new OutsideChangeWatch({
    core,
    git: new SystemGitCommandRunner(undefined, 8_000),
    checkouts: () =>
      core
        .listOpenJobProjectIds(SYSTEM)
        .map((projectId) => ({ projectId, checkoutProjectId: projectId, path, root })),
    agentWorking: () => working,
  });
  const events: AgentEvent[] = [];
  core.subscribe((event) => {
    if (event.type === "project.changed_outside") events.push(event);
  });
  return {
    path,
    core,
    project,
    orchestrator,
    goal,
    watch,
    events,
    ctx,
    setWorking: (value: boolean) => (working = value),
  };
}

describe("changes outside a job's agents (AP-D071)", () => {
  it("names the paths whose git status appeared, changed or went away", () => {
    expect(
      statusChanges([" M README.md", "?? old.txt"], [" M README.md", "M  src/a.ts", "R  b -> c"]),
    ).toEqual(["c", "old.txt", "src/a.ts"]);
    expect(statusChanges(["?? a"], ["?? a"])).toEqual([]);
  });

  it("tells a settled change once: files in git status, then commits and a branch move", async () => {
    const f = fixture();
    expect(f.core.listOpenJobProjectIds(SYSTEM)).toEqual([f.project.id]);
    expect(await f.watch.tick()).toBe(0); // the first look is the baseline
    writeFileSync(join(f.path, "README.md"), "# blog\n\n사람이 고침\n");
    writeFileSync(join(f.path, "notes.md"), "새 파일\n");
    writeFileSync(join(f.path, "debug.log"), "git이 무시하는 파일\n");
    expect(await f.watch.tick()).toBe(0); // still settling
    expect(await f.watch.tick()).toBe(1);
    expect(await f.watch.tick()).toBe(0); // told once
    expect(f.events.at(-1)).toMatchObject({
      projectId: f.project.id,
      subjectId: f.project.id,
      data: { branch: "main", commits: 0, files: 2, paths: "README.md\nnotes.md" },
    });

    git(f.path, "add", ".");
    git(f.path, "commit", "--quiet", "-m", "person's commit");
    git(f.path, "switch", "--quiet", "-c", "person-branch");
    await f.watch.tick();
    expect(await f.watch.tick()).toBe(1);
    expect(f.events.at(-1)).toMatchObject({
      data: { branch: "person-branch", commits: 1, files: 2 },
    });
    // The job's conversation shows both, in order.
    expect(
      f.core.getJobConversation(HUMAN, f.goal.id).outsideChanges.map((event) => event.data.commits),
    ).toEqual([0, 1]);
  });

  it("leaves alone what the project's agents change in their turns, and completed jobs", async () => {
    const f = fixture();
    await f.watch.tick();
    f.setWorking(true);
    writeFileSync(join(f.path, "README.md"), "# blog\n\n에이전트가 고침\n");
    expect(await f.watch.tick()).toBe(0);
    f.setWorking(false);
    expect(await f.watch.tick()).toBe(0);
    expect(await f.watch.tick()).toBe(0);
    expect(f.events).toEqual([]);

    f.core.completeJob(f.ctx(HUMAN), { goalId: f.goal.id, retireAgentSessionIds: [] });
    expect(f.core.listOpenJobProjectIds(SYSTEM)).toEqual([]);
    writeFileSync(join(f.path, "README.md"), "# blog\n\n끝난 뒤\n");
    await f.watch.tick();
    expect(await f.watch.tick()).toBe(0);
  });

  it("wakes the project's orchestrator and is recorded only by Naru", async () => {
    const f = fixture();
    const batches: WakeupBatch[] = [];
    const wakeups = new OrchestratorWakeups(
      f.core,
      {
        deliver: (batch) => {
          batches.push(batch);
          return Promise.resolve();
        },
      },
      { minIntervalMs: 0 },
    );
    cleanups.push(() => wakeups.close());
    wakeups.register(f.orchestrator);
    await new Promise((resolve) => setTimeout(resolve, 20));
    wakeups.turnCompleted(f.orchestrator);
    f.core.recordOutsideChange(f.ctx(SYSTEM), {
      projectId: f.project.id,
      branch: "main",
      commits: 0,
      paths: Array.from({ length: 40 }, (_, index) => `src/pages/very-long-name-${index}.astro`),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const event = batches
      .flatMap((batch) => batch.events)
      .find((item) => item.type === "project.changed_outside");
    expect(event?.data.files).toBe(40);
    expect(String(event?.data.paths).length).toBeLessThanOrEqual(200);
    expect(() =>
      f.core.recordOutsideChange(f.ctx({ kind: "agent", agentSessionId: f.orchestrator }), {
        projectId: f.project.id,
        branch: null,
        commits: 0,
        paths: [],
      }),
    ).toThrow(AgentPlatformError);
  });
});
