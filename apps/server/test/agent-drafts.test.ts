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
    expect(listed).toEqual([
      expect.objectContaining({ id: draft.id, seq: 1, ref: draft.ref, starred: true }),
    ]);
  });
});

describe("versions and alternatives (AP-D079)", () => {
  const tool = (name: string) => AGENT_TOOLS.find((candidate) => candidate.name === name)!;
  const request = (options: { label: string; description: string; draft_seq?: number }[] = []) => ({
    kind: "product-decision",
    project_id: null as string | null,
    reason: "어느 쪽이 좋을까요?",
    blocking_task_ids: [],
    independent_work_to_continue: [],
    options,
    recommendation: "A",
    risks: [],
    prepared_environment: [],
    resume_condition: "고르면 그 판에서 이어 갑니다",
  });

  it("records the draft a request asks the person to check, and asks again when it changed", async () => {
    const f = fixture({ camera: false });
    const runtime = { drafts: f.drafts };
    const asked = (await tool("request_human_handoff").run(
      f.core,
      agent(f.orchestrator),
      { ...request(), project_id: f.project.id },
      runtime,
    )) as { id: string; draftId: string };
    // No preview: still a version, without a picture.
    const version = f.core.getDraft(HUMAN, asked.draftId);
    expect(version).toMatchObject({ seq: 1, picture: "none" });

    // The agent works on; the person answers what they saw: it is not applied.
    writeFileSync(join(f.path, "index.html"), "<h1>고친 시안</h1>\n");
    await f.drafts.version(f.project.id, f.orchestrator);
    let refused: unknown;
    try {
      f.core.resolveHandoff(f.ctx(HUMAN), {
        handoffId: asked.id,
        decision: "좋아요",
        seenDraftId: version.id,
      });
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({ code: "AGENT_REVISION_STALE" });
    expect(f.core.getHandoff(HUMAN, asked.id).status).toBe("open");
    // Looking at the new draft, the answer goes through and says what was seen.
    const latest = f.core.listDrafts(HUMAN, f.project.id).at(-1)!;
    const answered = f.core.resolveHandoff(f.ctx(HUMAN), {
      handoffId: asked.id,
      decision: "좋아요",
      seenDraftId: latest.id,
    });
    expect(answered.resolution).toMatchObject({ decision: "좋아요", seenDraftId: latest.id });
  });

  it("opens alternatives as drafts side by side and records the one picked with what to add", async () => {
    const f = fixture({ camera: false });
    const runtime = { drafts: f.drafts };
    writeFileSync(join(f.path, "index.html"), "<ul>목록형</ul>\n");
    const a = (await tool("stack_draft").run(
      f.core,
      agent(f.orchestrator),
      { label: "A: 목록형" },
      runtime,
    )) as { draft_seq: number; ref: string };
    writeFileSync(join(f.path, "index.html"), "<div>카드형</div>\n");
    const b = (await tool("stack_draft").run(
      f.core,
      agent(f.orchestrator),
      { label: "B: 카드형" },
      runtime,
    )) as { draft_seq: number };
    expect([a.draft_seq, b.draft_seq]).toEqual([1, 2]);
    expect(git(f.path, "cat-file", "-p", `${a.ref}:index.html`)).toBe("<ul>목록형</ul>");

    const asked = (await tool("request_human_handoff").run(
      f.core,
      agent(f.orchestrator),
      {
        ...request([
          { label: "A", description: "목록형", draft_seq: a.draft_seq },
          { label: "B", description: "카드형", draft_seq: b.draft_seq },
        ]),
        project_id: f.project.id,
      },
      runtime,
    )) as { id: string; draftId: string; payload: { options: { draftId?: string }[] } };
    const drafts = f.core.listDrafts(HUMAN, f.project.id);
    expect(asked.payload.options.map((option) => option.draftId)).toEqual([
      drafts[0]!.id,
      drafts[1]!.id,
    ]);
    expect(drafts.map((draft) => draft.label)).toEqual(["A: 목록형", "B: 카드형"]);
    // Nothing changed since B: the version is B itself, no extra draft.
    expect(asked.draftId).toBe(drafts[1]!.id);

    const answered = f.core.resolveHandoff(f.ctx(HUMAN), {
      handoffId: asked.id,
      decision: "B로 하되 카드 그림자는 빼 주세요",
      chosenOption: "B",
      seenDraftId: drafts[1]!.id,
    });
    expect(answered.resolution).toMatchObject({
      chosenOption: "B",
      decision: "B로 하되 카드 그림자는 빼 주세요",
      seenDraftId: drafts[1]!.id,
    });

    // A draft number that is not there is refused.
    await expect(
      tool("request_human_handoff").run(
        f.core,
        agent(f.orchestrator),
        {
          ...request([{ label: "C", description: "없음", draft_seq: 9 }]),
          project_id: f.project.id,
        },
        runtime,
      ),
    ).rejects.toMatchObject({ code: "AGENT_NOT_FOUND" });
  });

  it("takes an earlier alternative when the answer says the request's draft was seen", async () => {
    const f = fixture({ camera: false });
    const runtime = { drafts: f.drafts };
    writeFileSync(join(f.path, "index.html"), "<ul>목록형</ul>\n");
    const a = (await tool("stack_draft").run(
      f.core,
      agent(f.orchestrator),
      { label: "A: 목록형" },
      runtime,
    )) as { draft_seq: number };
    writeFileSync(join(f.path, "index.html"), "<div>카드형</div>\n");
    const b = (await tool("stack_draft").run(
      f.core,
      agent(f.orchestrator),
      { label: "B: 카드형" },
      runtime,
    )) as { draft_seq: number };
    const asked = (await tool("request_human_handoff").run(
      f.core,
      agent(f.orchestrator),
      {
        ...request([
          { label: "A", description: "목록형", draft_seq: a.draft_seq },
          { label: "B", description: "카드형", draft_seq: b.draft_seq },
        ]),
        project_id: f.project.id,
      },
      runtime,
    )) as { id: string; draftId: string; payload: { options: { draftId?: string }[] } };
    const optionA = asked.payload.options[0]!.draftId!;

    // The alternative's own draft is older than the request's: as "seen" it reads as stale.
    let refused: unknown;
    try {
      f.core.resolveHandoff(f.ctx(HUMAN), {
        handoffId: asked.id,
        decision: "A",
        chosenOption: "A",
        seenDraftId: optionA,
      });
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({ code: "AGENT_REVISION_STALE" });

    expect(() =>
      f.core.resolveHandoff(f.ctx(HUMAN), {
        handoffId: asked.id,
        decision: "A",
        chosenOption: "A",
      }),
    ).toThrow(AgentPlatformError);
    // The screen sends the request's draft (what the person looked at): A goes through.
    const answered = f.core.resolveHandoff(f.ctx(HUMAN), {
      handoffId: asked.id,
      decision: "A",
      chosenOption: "A",
      seenDraftId: asked.draftId,
    });
    expect(answered.resolution).toMatchObject({
      chosenDraftId: optionA,
      chosenOption: "A",
      seenDraftId: asked.draftId,
    });
  });
});
