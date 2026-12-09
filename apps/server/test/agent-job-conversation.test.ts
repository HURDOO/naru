import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import type { Actor, AgentSession } from "@naru/contracts/naru-agent/v1";
import {
  AGENT_NAME_WORDS,
  agentNameWordOf,
  pickAgentNameWord,
} from "../src/agent-platform/agent-names.js";
import { AgentPlatformCore, AgentPlatformError } from "../src/agent-platform/core.js";
import { AGENT_TOOLS } from "../src/agent-platform/tools.js";
import { OrchestratorWakeups, type WakeupBatch } from "../src/agent-platform/wakeups.js";
import { DATABASE_MIGRATIONS, NaruRepository, runDatabaseMigrations } from "../src/database.js";

const HUMAN: Actor = { kind: "human" };
const SYSTEM: Actor = { kind: "system" };
const agent = (agentSessionId: string): Actor => ({ kind: "agent", agentSessionId });

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** Two projects, each with its orchestrator, and a worker in the first (AP-D069, AP-D070). */
function fixture() {
  const repository = new NaruRepository(":memory:");
  cleanups.push(() => repository.close());
  const blog = repository.createProject("/tmp/naru-conversation-blog", "blog");
  const shop = repository.createProject("/tmp/naru-conversation-shop", "shop");
  let tick = Date.parse("2026-12-07T01:00:00.000Z");
  const core = new AgentPlatformCore(repository.agentPlatform, {
    now: () => new Date((tick += 1_000)),
  });
  let ordinal = 0;
  const key = () => `72000000-0000-4000-8000-${String(++ordinal).padStart(12, "0")}`;
  const ctx = (actor: Actor) => ({ actor, idempotencyKey: key() });
  const register = (projectId: string, role: AgentSession["role"]) => {
    const id = core.registerAgentSession(ctx(HUMAN), {
      projectId,
      role,
      runtime: "claude",
      native: false,
      observation: "transcript",
      conversationWriter: "orchestrator",
    }).id;
    core.updateAgentRuntimeState(SYSTEM, { agentSessionId: id, status: "idle" });
    return id;
  };
  const orchestrator = register(blog.id, "project-orchestrator");
  const worker = register(blog.id, "worker");
  const shopOrchestrator = register(shop.id, "project-orchestrator");
  const give = (verbatim: string) =>
    core.createHumanInstruction(ctx(HUMAN), {
      scope: { kind: "project", projectId: blog.id },
      verbatim,
    });
  return {
    repository,
    core,
    blog,
    shop,
    ctx,
    key,
    register,
    orchestrator,
    worker,
    shopOrchestrator,
    give,
  };
}

function expectCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AgentPlatformError);
    expect((error as AgentPlatformError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

describe("agent names (AP-D070)", () => {
  it("keeps a list of distinct, easy words", () => {
    expect(new Set(AGENT_NAME_WORDS).size).toBe(AGENT_NAME_WORDS.length);
    expect(AGENT_NAME_WORDS.length).toBeGreaterThanOrEqual(150);
    for (const word of AGENT_NAME_WORDS) expect(word).toMatch(/^[a-z]{3,10}$/);
  });

  it("picks a free word, and numbers words only when the list ran out", () => {
    const first = pickAgentNameWord("seed", new Set());
    expect(pickAgentNameWord("seed", new Set())).toBe(first);
    expect(pickAgentNameWord("seed", new Set([first]))).not.toBe(first);
    expect(pickAgentNameWord("seed", new Set(AGENT_NAME_WORDS))).toMatch(/^[a-z]+2$/);
    expect(agentNameWordOf(" My-Blog-Maple ")).toBe("maple");
    expect(agentNameWordOf("maple")).toBe("maple");
  });

  it("names every agent with a word no other live agent has, across projects", () => {
    const f = fixture();
    const extra = Array.from({ length: 20 }, (_, index) =>
      f.register(index % 2 === 0 ? f.blog.id : f.shop.id, "worker"),
    );
    const words = [f.orchestrator, f.worker, f.shopOrchestrator, ...extra].map(
      (id) => f.core.getAgentSession(HUMAN, id).nameWord,
    );
    expect(words.every((word) => typeof word === "string" && AGENT_NAME_WORDS.includes(word))).toBe(
      true,
    );
    expect(new Set(words).size).toBe(words.length);
  });

  it("finds an agent by its word or whole name, within the caller's project", () => {
    const f = fixture();
    const word = f.core.getAgentSession(HUMAN, f.worker).nameWord!;
    expect(f.core.resolveAgentReference(agent(f.orchestrator), word)).toBe(f.worker);
    expect(f.core.resolveAgentReference(agent(f.orchestrator), `blog-${word.toUpperCase()}`)).toBe(
      f.worker,
    );
    expect(f.core.resolveAgentReference(agent(f.orchestrator), f.worker)).toBe(f.worker);
    expectCode(
      () => f.core.resolveAgentReference(agent(f.orchestrator), "nosuchword"),
      "AGENT_NOT_FOUND",
    );
    // Another project's agent is out of reach, by name as by id.
    expectCode(
      () => f.core.resolveAgentReference(agent(f.shopOrchestrator), word),
      "AGENT_SCOPE_DENIED",
    );
  });

  it("returns a cleaned-up agent's word to the list, and renames it if it comes back to a taken word", () => {
    const f = fixture();
    const store = f.repository.agentPlatform;
    f.core.updateAgentRuntimeState(SYSTEM, { agentSessionId: f.worker, status: "stopped" });
    const word = f.core.getAgentSession(HUMAN, f.worker).nameWord!;
    expect(store.freeNameWord(f.worker)).not.toBe(word);
    f.core.retireAgentSession(f.ctx(HUMAN), { agentSessionId: f.worker });
    expect(store.freeNameWord(f.worker)).toBe(word);
    expect(store.findLiveAgentSessionByNameWord(word)).toBeNull();

    // Another agent takes the word while the first is cleaned up.
    const taker = f.core.getAgentSession(HUMAN, f.register(f.blog.id, "reviewer"));
    store.insertAgentSession({
      ...taker,
      id: "73000000-0000-4000-8000-000000000001",
      nameWord: word,
    });
    store.unretireAgentSession(f.worker, "2026-12-07T02:00:00.000Z");
    const back = f.core.getAgentSession(HUMAN, f.worker).nameWord!;
    expect(back).not.toBe(word);
    expect(store.findLiveAgentSessionByNameWord(back)?.id).toBe(f.worker);
  });
});

describe("a job's conversation (AP-D069)", () => {
  it("shows a goal given to a project as a job at once, with whom it reached and who read it", async () => {
    const f = fixture();
    const goal = f.give("태그 페이지를 만들어 줘");
    const job = f.core.listJobs(HUMAN).find((item) => item.goal.id === goal.id);
    expect(job).toMatchObject({ tasks: [], followUps: [], replies: [] });

    let conversation = f.core.getJobConversation(HUMAN, goal.id);
    expect(conversation.words.map((word) => word.id)).toEqual([goal.id]);
    expect(conversation.recipientAgentSessionIds).toEqual([f.orchestrator]);
    expect(conversation.receipts).toEqual([]);

    // The wakeup that names the goal starts a turn: delivered.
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
    expect(batches.flatMap((batch) => batch.events.map((event) => event.subjectId))).toContain(
      goal.id,
    );
    conversation = f.core.getJobConversation(HUMAN, goal.id);
    expect(conversation.receipts).toEqual([
      expect.objectContaining({
        instructionId: goal.id,
        agentSessionId: f.orchestrator,
        deliveredAt: expect.any(String) as string,
        readAt: null,
      }),
    ]);

    // Its tool call returns the goal: read. A second read keeps the first time.
    f.core.getDelegatedWork(agent(f.orchestrator));
    const read = f.core.getJobConversation(HUMAN, goal.id).receipts[0]!.readAt;
    expect(read).toEqual(expect.any(String));
    f.core.getInstructionsInForce(agent(f.orchestrator), { projectId: f.blog.id });
    expect(f.core.getJobConversation(HUMAN, goal.id).receipts[0]!.readAt).toBe(read);
    expect(conversation.agents.map((item) => item.id)).toEqual([f.orchestrator]);
  });

  it("keeps what the orchestrator says to the person, verbatim, and wakes nobody for it", () => {
    const f = fixture();
    const goal = f.give("태그 페이지를 만들어 줘");
    const context = f.ctx(agent(f.orchestrator));
    const message = f.core.postJobMessage(context, {
      goalId: goal.id,
      text: "  태그마다 글 목록 페이지를 만드는 것으로 이해했습니다.  ",
    });
    expect(message).toMatchObject({
      goalId: goal.id,
      authorAgentSessionId: f.orchestrator,
      text: "태그마다 글 목록 페이지를 만드는 것으로 이해했습니다.",
    });
    // A retry with the same key is the same message.
    expect(
      f.core.postJobMessage(context, {
        goalId: goal.id,
        text: "  태그마다 글 목록 페이지를 만드는 것으로 이해했습니다.  ",
      }).id,
    ).toBe(message.id);
    expect(f.core.getJobConversation(HUMAN, goal.id).messages).toEqual([message]);
    const event = f.core
      .readEvents(SYSTEM, { afterSeq: 0, limit: 100 })
      .find((item) => item.type === "job.message");
    expect(event).toMatchObject({ subjectId: goal.id, correlationId: message.id });
    for (const id of [f.orchestrator, f.worker, f.shopOrchestrator]) {
      expect(f.core.eventConcernsAgent(event!, id)).toBe(false);
    }
  });

  it("lets the job's orchestrator and its own workers post, only while the job is open", () => {
    const f = fixture();
    const goal = f.give("태그 페이지를 만들어 줘");
    // A worker speaks only for a piece of this job (AP-D057).
    expectCode(
      () => f.core.postJobMessage(f.ctx(agent(f.worker)), { goalId: goal.id, text: "작업자" }),
      "AGENT_SCOPE_DENIED",
    );
    expectCode(
      () =>
        f.core.postJobMessage(f.ctx(agent(f.shopOrchestrator)), {
          goalId: goal.id,
          text: "다른 곳",
        }),
      "AGENT_SCOPE_DENIED",
    );
    expectCode(
      () => f.core.postJobMessage(f.ctx(HUMAN), { goalId: goal.id, text: "사람" }),
      "AGENT_ROLE_DENIED",
    );
    const delegation = f.core.delegate(f.ctx(agent(f.orchestrator)), {
      scope: { kind: "agent", projectId: f.blog.id, agentSessionId: f.worker },
      verbatim: "태그 페이지",
      originUserInstructionId: goal.id,
    });
    // Given the work, the worker reports its piece verbatim, naming the job by what it was given.
    const report = f.core.postJobMessage(f.ctx(agent(f.worker)), {
      goalId: delegation.id,
      text: "태그 목록을 만들고 테스트 3개로 확인했습니다. 남은 것: 빈 태그 숨기기.",
    });
    expect(report).toMatchObject({ goalId: goal.id, authorAgentSessionId: f.worker });
    expect(f.core.getJobConversation(HUMAN, goal.id).messages).toEqual([report]);
    // A job is named by the person's words or the work given for them, not by an agent's own id.
    expectCode(
      () =>
        f.core.postJobMessage(f.ctx(agent(f.orchestrator)), {
          goalId: f.worker,
          text: "에이전트",
        }),
      "AGENT_NOT_FOUND",
    );
    f.core.completeJob(f.ctx(HUMAN), { goalId: goal.id, retireAgentSessionIds: [] });
    expectCode(
      () =>
        f.core.postJobMessage(f.ctx(agent(f.orchestrator)), { goalId: goal.id, text: "끝난 뒤" }),
      "AGENT_INVALID_STATE",
    );
  });

  it("names everyone the job's work went to, its reviewers too, though they say nothing (AP-D085)", () => {
    const f = fixture();
    const goal = f.give("태그 페이지를 만들어 줘");
    const reviewer = f.register(f.blog.id, "reviewer");
    const bystander = f.register(f.blog.id, "reviewer");
    f.core.createTask(f.ctx(agent(f.orchestrator)), {
      projectId: f.blog.id,
      title: "태그 목록",
      purpose: "",
      completionCriteria: ["tests pass"],
      originInstructionId: goal.id,
      assigneeAgentSessionId: f.worker,
    });
    f.core.delegate(f.ctx(agent(f.orchestrator)), {
      scope: { kind: "agent", projectId: f.blog.id, agentSessionId: reviewer },
      verbatim: "태그 목록을 리뷰해 주세요",
      originUserInstructionId: goal.id,
    });
    const conversation = f.core.getJobConversation(HUMAN, goal.id);
    expect(conversation.memberAgentSessionIds).toEqual(
      expect.arrayContaining([f.worker, reviewer]),
    );
    expect(conversation.memberAgentSessionIds).not.toContain(bystander);
    expect(conversation.agents.map((each) => each.id)).toContain(reviewer);
    expect(conversation.messages).toEqual([]);
  });

  it("records the person's reply as the job's instruction without a new round", () => {
    const f = fixture();
    const goal = f.give("태그 페이지를 만들어 줘");
    f.core.postJobMessage(f.ctx(agent(f.orchestrator)), {
      goalId: goal.id,
      text: "태그 목록도 필요할까요?",
    });
    const reply = f.core.replyInJob(f.ctx(HUMAN), { goalId: goal.id, verbatim: "응, 목록도." });
    expect(reply).toMatchObject({
      scope: { kind: "project", projectId: f.blog.id },
      author: { kind: "human" },
      originUserInstructionId: goal.id,
      verbatim: "응, 목록도.",
    });
    const job = f.core.listJobs(HUMAN).find((item) => item.goal.id === goal.id)!;
    expect(job.round).toBe(1);
    expect(job.followUps).toEqual([]);
    expect(job.replies.map((item) => item.id)).toEqual([reply.id]);
    // The orchestrator wakes for it and can post naming the reply.
    const created = f.core
      .readEvents(SYSTEM, { afterSeq: 0, limit: 100 })
      .find((event) => event.type === "instruction.created" && event.subjectId === reply.id)!;
    expect(f.core.eventConcernsAgent(created, f.orchestrator)).toBe(true);
    expect(
      f.core.postJobMessage(f.ctx(agent(f.orchestrator)), { goalId: reply.id, text: "네." }).goalId,
    ).toBe(goal.id);
    const conversation = f.core.getJobConversation(HUMAN, goal.id);
    expect(conversation.words.map((word) => word.id)).toEqual([goal.id, reply.id]);
    expect(conversation.messages).toHaveLength(2);

    // A follow-up after the result is a round; the reply stays a reply.
    const followUp = f.core.followUpJob(f.ctx(HUMAN), {
      goalId: goal.id,
      verbatim: "색을 바꿔 줘",
    });
    const after = f.core.listJobs(HUMAN).find((item) => item.goal.id === goal.id)!;
    expect(after.round).toBe(2);
    expect(after.followUps.map((item) => item.id)).toEqual([followUp.id]);
    expect(after.replies.map((item) => item.id)).toEqual([reply.id]);

    f.core.completeJob(f.ctx(HUMAN), { goalId: goal.id, retireAgentSessionIds: [] });
    expectCode(
      () => f.core.replyInJob(f.ctx(HUMAN), { goalId: goal.id, verbatim: "하나 더" }),
      "AGENT_INVALID_STATE",
    );
    expectCode(
      () => f.core.replyInJob(f.ctx(agent(f.orchestrator)), { goalId: goal.id, verbatim: "x" }),
      "AGENT_ROLE_DENIED",
    );
  });
});

describe("job conversation tools (AP-D069, AP-D070)", () => {
  const tool = (name: string) => AGENT_TOOLS.find((candidate) => candidate.name === name)!;

  it("posts to the job by its goal and gives work to an agent by its word", () => {
    const f = fixture();
    const goal = f.give("태그 페이지를 만들어 줘");
    const message = tool("post_job_message").run(f.core, agent(f.orchestrator), {
      job_id: goal.id,
      text: "이해한 내용: 태그마다 목록 페이지.",
    });
    expect(message).toMatchObject({ goalId: goal.id, authorAgentSessionId: f.orchestrator });
    expect(() =>
      tool("post_job_message").run(f.core, agent(f.orchestrator), { job_id: goal.id, text: " " }),
    ).toThrow();

    const word = f.core.getAgentSession(HUMAN, f.worker).nameWord!;
    const delegation = tool("delegate").run(f.core, agent(f.orchestrator), {
      scope_kind: "agent",
      project_id: f.blog.id,
      agent_session_id: word,
      verbatim: "태그 목록을 만들어 줘",
      origin_user_instruction_id: goal.id,
    });
    expect(delegation).toMatchObject({
      scope: { kind: "agent", agentSessionId: f.worker },
      originUserInstructionId: goal.id,
    });
    expect(() =>
      tool("delegate").run(f.core, agent(f.orchestrator), {
        scope_kind: "agent",
        project_id: f.blog.id,
        agent_session_id: "nosuchword",
        verbatim: "x",
        origin_user_instruction_id: goal.id,
      }),
    ).toThrow(AgentPlatformError);
    const listed = tool("list_agents").run(f.core, agent(f.orchestrator), {}) as AgentSession[];
    expect(listed.find((item) => item.id === f.worker)?.nameWord).toBe(word);
  });
});

describe("a worker's own report (AP-D057)", () => {
  const tool = (name: string) => AGENT_TOOLS.find((candidate) => candidate.name === name)!;

  it("reminds a worker that finishes a run without telling the person, until it does", () => {
    const f = fixture();
    const goal = f.give("태그 페이지를 만들어 줘");
    const task = f.core.createTask(f.ctx(agent(f.orchestrator)), {
      projectId: f.blog.id,
      title: "태그 목록",
      purpose: "",
      completionCriteria: ["tests pass"],
      originInstructionId: goal.id,
      assigneeAgentSessionId: f.worker,
    });
    const run = () =>
      f.core.startRun(f.ctx(agent(f.orchestrator)), {
        taskId: task.id,
        agentSessionId: f.worker,
        runtime: "claude",
      });
    const finish = (id: string) =>
      tool("finish_run").run(f.core, agent(f.worker), { run_id: id, status: "succeeded" }) as {
        reminder?: string;
      };
    expect(finish(run().id).reminder).toContain("post_job_message");
    f.core.postJobMessage(f.ctx(agent(f.worker)), {
      goalId: goal.id,
      text: "태그 목록을 만들었습니다.",
    });
    expect(finish(run().id).reminder).toBeUndefined();
  });
});

describe("asking another project (AP-D077)", () => {
  const ask = (f: ReturnType<typeof fixture>, goalId: string, actor = f.orchestrator) =>
    f.core.delegate(f.ctx(agent(actor)), {
      scope: { kind: "project", projectId: f.shop.id },
      verbatim: "태그 목록 API를 만들어 주세요",
      originUserInstructionId: goalId,
    });

  it("makes another project's help part of the same job and conversation", () => {
    const f = fixture();
    const goal = f.give("태그 페이지를 만들어 줘");
    const request = ask(f, goal.id);
    // The other project's orchestrator gets it with the person's words it serves.
    const work = f.core.getDelegatedWork(agent(f.shopOrchestrator));
    expect(work.instructions.map((item) => item.id)).toContain(request.id);
    expect(work.origins.map((item) => item.verbatim)).toContain("태그 페이지를 만들어 줘");
    // It speaks in that job's conversation; no second job appears.
    f.core.postJobMessage(f.ctx(agent(f.shopOrchestrator)), {
      goalId: goal.id,
      text: "받았습니다. 태그 목록 API를 계획부터 올리겠습니다.",
    });
    const conversation = f.core.getJobConversation(HUMAN, goal.id);
    expect(conversation.job.projectIds).toEqual([f.blog.id, f.shop.id]);
    expect(conversation.requests.map((item) => item.verbatim)).toEqual([
      "태그 목록 API를 만들어 주세요",
    ]);
    expect(conversation.recipientAgentSessionIds).toEqual([f.orchestrator]);
    expect(conversation.joinedAgentSessionIds).toEqual([f.shopOrchestrator]);
    expect(conversation.messages.map((message) => message.authorAgentSessionId)).toEqual([
      f.shopOrchestrator,
    ]);
    expect(f.core.listJobs(HUMAN).map((job) => job.goal.id)).toEqual([goal.id]);
  });

  it("sends the person's words to the orchestrator they name, else to the job's own", () => {
    const f = fixture();
    const goal = f.give("태그 페이지를 만들어 줘");
    ask(f, goal.id);
    const word = f.core.getAgentSession(HUMAN, f.shopOrchestrator).nameWord!;
    const named = f.core.replyInJob(f.ctx(HUMAN), {
      goalId: goal.id,
      verbatim: `${word}야 엔드포인트는 /api/tags로 해 줘`,
    });
    expect(named.scope).toEqual({ kind: "project", projectId: f.shop.id });
    expect(named.originUserInstructionId).toBe(goal.id);
    expect(f.core.instructionRecipients(SYSTEM, named.id).map((item) => item.id)).toEqual([
      f.shopOrchestrator,
    ]);
    const plain = f.core.replyInJob(f.ctx(HUMAN), {
      goalId: goal.id,
      verbatim: "디자인은 지금처럼",
    });
    expect(plain.scope).toEqual({ kind: "project", projectId: f.blog.id });
    // Both words belong to the job's one conversation.
    expect(f.core.getJobConversation(HUMAN, goal.id).words.map((item) => item.id)).toEqual([
      goal.id,
      named.id,
      plain.id,
    ]);
  });

  it("sends the person's words to the 총괄 they chose, never one the job did not ask (AP-D085)", () => {
    const f = fixture();
    const goal = f.give("태그 페이지를 만들어 줘");
    ask(f, goal.id);
    const word = f.core.getAgentSession(HUMAN, f.shopOrchestrator).nameWord!;
    // The choice wins over a name in the words: talking about shop to the job's own 총괄.
    const own = f.core.replyInJob(f.ctx(HUMAN), {
      goalId: goal.id,
      verbatim: `${word} 쪽 결과 나오면 반영해`,
      to: f.blog.id,
    });
    expect(own.scope).toEqual({ kind: "project", projectId: f.blog.id });
    const chosen = f.core.replyInJob(f.ctx(HUMAN), {
      goalId: goal.id,
      verbatim: "엔드포인트는 /api/tags로 해 줘",
      to: f.shop.id,
    });
    expect(chosen.scope).toEqual({ kind: "project", projectId: f.shop.id });
    expect(chosen.originUserInstructionId).toBe(goal.id);
    expect(f.core.instructionRecipients(SYSTEM, chosen.id).map((item) => item.id)).toEqual([
      f.shopOrchestrator,
    ]);

    // A project the job never asked gets nothing, even with a 총괄 of its own.
    const cafe = f.repository.createProject("/tmp/naru-conversation-cafe", "cafe");
    f.register(cafe.id, "project-orchestrator");
    expectCode(
      () => f.core.replyInJob(f.ctx(HUMAN), { goalId: goal.id, verbatim: "x", to: cafe.id }),
      "AGENT_INVALID_REFERENCE",
    );
    // Nor does a project the job asked once its 총괄 is gone.
    f.core.updateAgentRuntimeState(SYSTEM, {
      agentSessionId: f.shopOrchestrator,
      status: "stopped",
    });
    f.core.retireAgentSession(f.ctx(HUMAN), { agentSessionId: f.shopOrchestrator });
    expectCode(
      () => f.core.replyInJob(f.ctx(HUMAN), { goalId: goal.id, verbatim: "y", to: f.shop.id }),
      "AGENT_INVALID_REFERENCE",
    );
    expect(f.core.getJobConversation(HUMAN, goal.id).words.map((item) => item.id)).toEqual([
      goal.id,
      own.id,
      chosen.id,
    ]);
  });

  it("asks only for the asker's own open jobs, never a worktree, and only as an orchestrator", () => {
    const f = fixture();
    const goal = f.give("태그 페이지를 만들어 줘");
    const shopGoal = f.core.createHumanInstruction(f.ctx(HUMAN), {
      scope: { kind: "project", projectId: f.shop.id },
      verbatim: "결제를 고쳐 줘",
    });
    expectCode(
      () =>
        f.core.delegate(f.ctx(agent(f.orchestrator)), {
          scope: { kind: "project", projectId: f.shop.id },
          verbatim: "결제도 봐 주세요",
          originUserInstructionId: shopGoal.id,
        }),
      "AGENT_SCOPE_DENIED",
    );
    // A worker gives no work to anyone.
    expectCode(() => ask(f, goal.id, f.worker), "AGENT_ROLE_DENIED");
    const worktree = f.repository.createProject(
      "/tmp/naru-conversation-shop-wt",
      "shop-wt",
      undefined,
      {
        panes: false,
      },
    );
    f.repository.agentPlatform.insertWorktree({
      projectId: worktree.id,
      parentProjectId: f.shop.id,
      taskId: f.core.createTask(f.ctx(agent(f.shopOrchestrator)), {
        projectId: f.shop.id,
        title: "결제",
        purpose: "",
        completionCriteria: ["done"],
        originInstructionId: shopGoal.id,
      }).id,
      branch: "naru/pay",
      createdByAgentSessionId: f.shopOrchestrator,
      createdAt: new Date().toISOString(),
    });
    expectCode(
      () =>
        f.core.delegate(f.ctx(agent(f.orchestrator)), {
          scope: { kind: "project", projectId: worktree.id },
          verbatim: "여기서 해 주세요",
          originUserInstructionId: goal.id,
        }),
      "AGENT_INVALID_REFERENCE",
    );
    // The projects it can ask: connected projects, not worktrees.
    const projects = AGENT_TOOLS.find((tool) => tool.name === "list_projects")!.run(
      f.core,
      agent(f.orchestrator),
      {},
      undefined,
    ) as Promise<{ name: string }[]> | { name: string }[];
    return Promise.resolve(projects).then((list) =>
      expect(list.map((project) => project.name)).toEqual(["blog", "shop"]),
    );
  });

  it("says which project needs an orchestrator Naru starts, with the asker's runtime", () => {
    const f = fixture();
    const docs = f.repository.createProject("/tmp/naru-conversation-docs", "docs");
    const goal = f.give("문서 사이트도 갱신해 줘");
    const request = f.core.delegate(f.ctx(agent(f.orchestrator)), {
      scope: { kind: "project", projectId: docs.id },
      verbatim: "태그 문서를 써 주세요",
      originUserInstructionId: goal.id,
    });
    expect(f.core.orchestratorNeededFor(SYSTEM, request.id)).toEqual({
      projectId: docs.id,
      runtime: "claude",
    });
    f.register(docs.id, "project-orchestrator");
    expect(f.core.orchestratorNeededFor(SYSTEM, request.id)).toBeNull();
    // Within its own project there is always one: it is the asker.
    expect(f.core.orchestratorNeededFor(SYSTEM, goal.id)).toBeNull();
  });
});

describe("job conversation migration (v28)", () => {
  it("names existing agents, unique among the live ones, and adds the conversation tables", () => {
    const database = new Database(":memory:");
    database.pragma("foreign_keys = ON");
    try {
      runDatabaseMigrations(
        database,
        DATABASE_MIGRATIONS.filter((migration) => migration.version < 28),
      );
      const now = "2026-12-07T00:00:00.000Z";
      const project = "11111111-1111-4111-8111-111111111111";
      database
        .prepare(
          `INSERT INTO project_groups (id, name, kind, created_at, updated_at)
           VALUES (?, 'fixture', 'standalone', ?, ?)`,
        )
        .run(project, now, now);
      database
        .prepare(
          `INSERT INTO projects (id, name, real_path, group_id, created_at, updated_at)
           VALUES (?, 'fixture', '/tmp/fixture', ?, ?, ?)`,
        )
        .run(project, project, now, now);
      const insert = database.prepare(
        `INSERT INTO agent_sessions
          (id, project_id, role, runtime, native, observation, conversation_writer, status,
           retired_at, created_at, updated_at)
         VALUES (?, ?, ?, 'claude', 0, 'transcript', 'orchestrator', 'idle', ?, ?, ?)`,
      );
      const ids = Array.from(
        { length: 6 },
        (_, index) => `44444444-4444-4444-8444-${String(index).padStart(12, "0")}`,
      );
      for (const [index, id] of ids.entries()) {
        insert.run(
          id,
          index === 0 ? null : project,
          index === 0 ? "main-orchestrator" : "worker",
          index === 5 ? now : null,
          now,
          now,
        );
      }

      runDatabaseMigrations(database);
      runDatabaseMigrations(database);

      const rows = database
        .prepare("SELECT id, name_word, retired_at FROM agent_sessions ORDER BY id")
        .all() as { id: string; name_word: string; retired_at: string | null }[];
      expect(rows.every((row) => AGENT_NAME_WORDS.includes(row.name_word))).toBe(true);
      const live = rows.filter((row) => row.retired_at === null).map((row) => row.name_word);
      expect(new Set(live).size).toBe(live.length);
      // Two live agents cannot share a word; a cleaned-up one may.
      const rename = database.prepare("UPDATE agent_sessions SET name_word = ? WHERE id = ?");
      expect(() => rename.run(rows[0]!.name_word, ids[1])).toThrow(/UNIQUE constraint failed/);
      rename.run(rows[0]!.name_word, ids[5]);
      expect(
        database
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'agent_%'")
          .all()
          .map((row) => (row as { name: string }).name),
      ).toEqual(expect.arrayContaining(["agent_job_messages", "agent_instruction_receipts"]));
      expect(database.pragma("foreign_key_check")).toEqual([]);
    } finally {
      database.close();
    }
  });
});
