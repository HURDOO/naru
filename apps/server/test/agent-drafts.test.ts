import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Actor } from "@naru/contracts/naru-agent/v1";
import { AgentPlatformCore, AgentPlatformError } from "../src/agent-platform/core.js";
import { AGENT_TOOLS } from "../src/agent-platform/tools.js";
import { WorkDrafts } from "../src/agent-runtime/drafts.js";
import { NaruRepository } from "../src/database.js";
import { SystemGitCommandRunner } from "../src/git-metadata.js";

const HUMAN: Actor = { kind: "human" };
const SYSTEM: Actor = { kind: "system" };
const agent = (agentSessionId: string): Actor => ({ kind: "agent", agentSessionId });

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

/** A project in a real git repository with a preview, its orchestrator, and drafts over a fake camera. */
function fixture(options: { camera?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "naru-work-drafts-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "site");
  mkdirSync(path);
  git(path, "init", "-q", "-b", "main");
  writeFileSync(join(path, "index.html"), "<h1>첫 시안</h1>\n");
  git(path, "add", "-A");
  git(path, "commit", "-q", "-m", "start");
  const repository = new NaruRepository(":memory:");
  cleanups.push(() => repository.close());
  const project = repository.createProject(path, "site");
  const core = new AgentPlatformCore(repository.agentPlatform);
  let ordinal = 0;
  const ctx = (actor: Actor) => ({
    actor,
    idempotencyKey: `76000000-0000-4000-8000-${String(++ordinal).padStart(12, "0")}`,
  });
  const orchestrator = core.registerAgentSession(ctx(HUMAN), {
    projectId: project.id,
    role: "project-orchestrator",
    runtime: "claude",
    native: false,
    observation: "transcript",
    conversationWriter: "orchestrator",
  }).id;
  core.updateAgentRuntimeState(SYSTEM, { agentSessionId: orchestrator, status: "idle" });
  const shots: string[] = [];
  const directory = join(root, "data", "drafts");
  const drafts = new WorkDrafts({
    core,
    git: new SystemGitCommandRunner(undefined, 8_000),
    project: (id) => (id === project.id ? { path, root } : undefined),
    directory,
    settleMs: 0,
    ...(options.camera === false
      ? {}
      : {
          camera: {
            shoot: (url: string, file: string) => {
              shots.push(url);
              writeFileSync(file, "jpeg", { mode: 0o600 });
              return Promise.resolve(true);
            },
          },
        }),
  });
  const previewOn = () => {
    const process = core.startSharedProcess(ctx(SYSTEM), {
      projectId: project.id,
      purpose: "미리보기",
      command: "npm start",
      ports: [43_100],
      keep: "keep",
    });
    core.recordPreviewStarted(ctx(SYSTEM), {
      workProjectId: project.id,
      port: 43_100,
      command: "npm start",
      path: "/tags",
      processId: process.id,
      commit: null,
    });
  };
  /** The orchestrator's turn runs and ends, as its runtime reports it. */
  const turn = () => {
    core.updateAgentRuntimeState(SYSTEM, { agentSessionId: orchestrator, status: "active" });
    core.updateAgentRuntimeState(SYSTEM, { agentSessionId: orchestrator, status: "idle" });
  };
  return { path, project, core, ctx, orchestrator, drafts, directory, shots, previewOn, turn };
}

async function settled(drafts: WorkDrafts, workProjectId: string): Promise<void> {
  // A turn's draft runs in the background; taking none after it waits for it.
  await drafts.take(workProjectId, null);
}

describe("work place drafts (AP-D078)", () => {
  it("stacks a draft with a picture when an agent's turn changed the files of a place with a preview", async () => {
    const f = fixture();
    f.drafts.start();
    f.previewOn();
    writeFileSync(join(f.path, "index.html"), "<h1>둘째 시안</h1>\n");
    f.turn();
    await settled(f.drafts, f.project.id);
    const [first, ...rest] = f.core.listDrafts(HUMAN, f.project.id);
    expect(rest).toEqual([]);
    expect(first).toMatchObject({
      seq: 1,
      ref: `refs/naru/drafts/${f.project.id}/1`,
      picture: "taken",
      agentSessionId: f.orchestrator,
      starredAt: null,
    });
    expect(f.shots).toEqual(["http://127.0.0.1:43100/tags"]);
    const picture = f.drafts.picturePath(first!)!;
    expect(existsSync(picture)).toBe(true);
    expect(statSync(picture).mode & 0o077).toBe(0);
    expect(git(f.path, "cat-file", "-p", `${first!.ref}:index.html`)).toBe("<h1>둘째 시안</h1>");

    // A turn that changed nothing stacks nothing; the next change stacks draft 2.
    f.turn();
    await settled(f.drafts, f.project.id);
    expect(f.core.listDrafts(HUMAN, f.project.id)).toHaveLength(1);
    writeFileSync(join(f.path, "index.html"), "<h1>셋째 시안</h1>\n");
    f.turn();
    await settled(f.drafts, f.project.id);
    expect(f.core.listDrafts(HUMAN, f.project.id).map((draft) => draft.seq)).toEqual([1, 2]);
    f.drafts.close();
  });

  it("stacks nothing without a preview, and says so when it has no picture", async () => {
    const f = fixture({ camera: false });
    f.drafts.start();
    writeFileSync(join(f.path, "index.html"), "<h1>둘째 시안</h1>\n");
    f.turn();
    await settled(f.drafts, f.project.id);
    expect(f.core.listDrafts(HUMAN, f.project.id)).toEqual([]);
    f.previewOn();
    f.turn();
    await settled(f.drafts, f.project.id);
    const [draft] = f.core.listDrafts(HUMAN, f.project.id);
    expect(draft).toMatchObject({ seq: 1, picture: "none" });
    expect(f.drafts.picturePath(draft!)).toBeNull();
    f.drafts.close();
  });

  it("lets the person star a draft and agents of the project read drafts with their refs", async () => {
    const f = fixture();
    f.previewOn();
    writeFileSync(join(f.path, "index.html"), "<h1>둘째 시안</h1>\n");
    const draft = (await f.drafts.take(f.project.id, f.orchestrator))!;
    expect(f.core.setDraftStar(HUMAN, { draftId: draft.id, starred: true }).starredAt).toEqual(
      expect.any(String) as string,
    );
    expect(() =>
      f.core.setDraftStar(agent(f.orchestrator), { draftId: draft.id, starred: false }),
    ).toThrow(AgentPlatformError);
    const listed = (await AGENT_TOOLS.find((tool) => tool.name === "list_drafts")!.run(
      f.core,
      agent(f.orchestrator),
      {},
      undefined,
    )) as { seq: number; ref: string; starred: boolean }[];
    expect(listed).toEqual([expect.objectContaining({ seq: 1, ref: draft.ref, starred: true })]);
  });
});
