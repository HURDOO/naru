import { afterEach, describe, expect, it } from "vitest";
import type { Actor, AgentEvent, AgentSession } from "@naru/contracts/naru-agent/v1";
import { AgentPlatformCore, AgentPlatformError } from "../src/agent-platform/core.js";
import { JobReportMonitor } from "../src/agent-platform/job-reports.js";
import { AGENT_TOOLS, type AgentToolRuntime } from "../src/agent-platform/tools.js";
import { OrchestratorWakeups, type WakeupBatch } from "../src/agent-platform/wakeups.js";
import {
  isPrivateIPv4,
  privateIPv4,
  reachOf,
  tailnetIPv4,
} from "../src/agent-runtime/lan-address.js";
import { NaruRepository } from "../src/database.js";

const HUMAN: Actor = { kind: "human" };
const SYSTEM: Actor = { kind: "system" };
const agent = (agentSessionId: string): Actor => ({ kind: "agent", agentSessionId });
const LAN = "10.20.30.40";
const TAILNET = "100.90.1.2";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** A project team whose job's two tasks are reviewed and done, with a preview process running. */
function fixture() {
  const repository = new NaruRepository(":memory:");
  cleanups.push(() => repository.close());
  const project = repository.createProject("/tmp/naru-reports/blog", "blog");
  const other = repository.createProject("/tmp/naru-reports/shop", "shop");
  let tick = Date.parse("2026-10-30T01:00:00.000Z");
  const now = () => tick;
  const core = new AgentPlatformCore(repository.agentPlatform, {
    now: () => new Date((tick += 1_000)),
  });
  let ordinal = 0;
  const key = () => `74000000-0000-4000-8000-${String(++ordinal).padStart(12, "0")}`;
  const ctx = (actor: Actor) => ({ actor, idempotencyKey: key() });
  const register = (role: AgentSession["role"], projectId: string | null = project.id) => {
    const id = core.registerAgentSession(ctx(HUMAN), {
      projectId: role === "main-orchestrator" ? null : projectId,
      role,
      runtime: "claude",
      native: false,
      observation: "transcript",
      conversationWriter: "orchestrator",
    }).id;
    core.updateAgentRuntimeState(SYSTEM, { agentSessionId: id, status: "idle" });
    return id;
  };
  const orchestrator = register("project-orchestrator");
  const elsewhere = register("project-orchestrator", other.id);
  const worker = register("worker");
  const reviewer = register("reviewer");
  const goal = core.createHumanInstruction(ctx(HUMAN), {
    scope: { kind: "project", projectId: project.id },
    verbatim: "태그 페이지를 만들어 줘",
  });
  const task = (title: string) =>
    core.createTask(ctx(agent(orchestrator)), {
      projectId: project.id,
      title,
      purpose: "",
      completionCriteria: ["tests pass"],
      originInstructionId: goal.id,
      assigneeAgentSessionId: worker,
    });
  const finish = (taskId: string) => {
    for (const kind of ["correctness", "intent"] as const) {
      core.submitReview(ctx(agent(reviewer)), { taskId, kind, verdict: "pass", findings: "ok" });
    }
    core.updateTask(ctx(agent(orchestrator)), {
      taskId,
      status: "done",
      expectedRevision: core.getTaskDetail(HUMAN, taskId).task.revision,
    });
  };
  const api = task("태그 목록 API");
  const page = task("태그 목록 화면");
  const preview = core.startSharedProcess(ctx(agent(orchestrator)), {
    projectId: project.id,
    purpose: "미리보기 서버",
    command: "pnpm preview --host 0.0.0.0",
    ports: [4321],
    keep: "keep",
  });
  const events: AgentEvent[] = [];
  core.subscribe((event) => events.push(event));
  const answered: string[] = [];
  const runtime = (
    answers = true,
    address: string | null = LAN,
    tailnet: string | null = TAILNET,
  ): AgentToolRuntime => ({
    network: {
      privateAddress: () => address,
      tailnetAddress: () => tailnet,
      reachOf,
      answers: (url) => {
        answered.push(url);
        return Promise.resolve(answers);
      },
    },
  });
  return {
    repository,
    core,
    project,
    other,
    ctx,
    now,
    advance: (ms: number) => (tick += ms),
    orchestrator,
    elsewhere,
    worker,
    reviewer,
    goal,
    api,
    page,
    finish,
    preview,
    events,
    answered,
    runtime,
  };
}

const tool = (name: string) => AGENT_TOOLS.find((candidate) => candidate.name === name)!;

function reportArgs(goalId: string, processId: string) {
  return {
    job_goal_id: goalId,
    summary: "태그 목록 페이지와 API를 만들었습니다.",
    check: { kind: "process", process_id: processId, path: "/tags" },
    test_flow: [
      { action: "태그 목록 열기", link: "/tags", expect: "글이 많은 태그가 위에 온다" },
      { action: "휴대폰에서 열기", expect: "긴 이름이 잘리지 않는다" },
    ],
    decisions: [
      {
        question: "태그 목록을 페이지로 나눌까요?",
        context: "지금 태그는 41개입니다.",
        options: [
          { label: "지금은 두기", description: "필요해질 때 따로 맡깁니다" },
          { label: "지금 나누기", description: "작업이 하나 더 생깁니다" },
        ],
        recommended: "지금은 두기",
      },
    ],
    changed: ["태그별 글 수 API", "/tags 페이지"],
    verified: ["단위 테스트 24개 통과"],
    notes: ["RSS에는 아직 태그가 없습니다"],
  };
}

async function expectCode(action: () => unknown, code: string): Promise<void> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AgentPlatformError);
    expect((error as AgentPlatformError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

describe("job result reports (AP-D052)", () => {
  it("records a report with the preview's internal-network address and its decisions", async () => {
    const f = fixture();
    f.finish(f.api.id);
    f.finish(f.page.id);
    const before = f.events.length;
    const report = (await tool("report_job_result").run(
      f.core,
      agent(f.orchestrator),
      reportArgs(f.goal.id, f.preview.id),
      f.runtime(),
    )) as ReturnType<AgentPlatformCore["reportJob"]>;
    expect(f.answered).toEqual([`http://${LAN}:4321/tags`]);
    expect(report).toMatchObject({
      goalId: f.goal.id,
      round: 1,
      reportedBy: f.orchestrator,
      check: {
        kind: "process",
        processId: f.preview.id,
        path: "/tags",
        url: `http://${LAN}:4321/tags`,
        reach: "lan",
      },
      testFlow: [{ link: "/tags" }, { action: "휴대폰에서 열기" }],
      changed: ["태그별 글 수 API", "/tags 페이지"],
    });
    expect(report.checkedAt).not.toBeNull();
    // The decision is a question of the job, asked by the orchestrator, with its recommendation.
    const [decisionId] = report.decisionHandoffIds;
    const decision = f.core.getHandoff(HUMAN, decisionId!);
    expect(decision).toMatchObject({
      kind: "product-decision",
      status: "open",
      jobGoalId: f.goal.id,
      requestedBy: { kind: "agent", agentSessionId: f.orchestrator },
      payload: {
        reason: "태그 목록을 페이지로 나눌까요?\n\n지금 태그는 41개입니다.",
        recommendation: "지금은 두기",
      },
    });
    const reported = f.events.slice(before);
    expect(reported.map((event) => event.type)).toEqual(["handoff.requested", "job.reported"]);
    expect(reported[0]!.data.report).toBe(true);
    // The job and its record show it; the record has the tasks' runs, reviews and the question.
    const job = f.core.listJobs(HUMAN).find((item) => item.goal.id === f.goal.id)!;
    expect(job.report?.id).toBe(report.id);
    const record = f.core.getJobRecord(HUMAN, f.goal.id);
    expect(record.tasks.map((detail) => detail.reviews.length)).toEqual([2, 2]);
    expect(record.handoffs.map((handoff) => handoff.id)).toEqual([decisionId]);
    expect(record.reports).toHaveLength(1);
  });

  it("opens it only on this computer or on the tailnet when the orchestrator says why", async () => {
    const f = fixture();
    const args = reportArgs(f.goal.id, f.preview.id);
    const report = (check: object) =>
      tool("report_job_result").run(
        f.core,
        agent(f.orchestrator),
        { ...args, check },
        f.runtime(),
      ) as Promise<{ check: Record<string, unknown> }>;
    const local = await report({
      ...args.check,
      open_on: "localhost",
      note: "관리자 화면이라 이 컴퓨터에서만 엽니다",
    });
    expect(local.check).toMatchObject({
      url: "http://127.0.0.1:4321/tags",
      reach: "local",
      note: "관리자 화면이라 이 컴퓨터에서만 엽니다",
    });
    const tailnet = await report({
      ...args.check,
      open_on: "tailscale",
      note: "밖에서도 봐야 합니다",
    });
    expect(tailnet.check).toMatchObject({ url: `http://${TAILNET}:4321/tags`, reach: "tailnet" });
    // A url the orchestrator gives is read for who can open it, localhost included.
    expect((await report({ kind: "url", url: "http://localhost:4321/tags" })).check).toMatchObject({
      reach: "local",
    });
    expect(
      (await report({ kind: "url", url: "https://preview.example.test/" })).check,
    ).toMatchObject({
      reach: "other",
    });
    expect((await report(args.check)).check).toMatchObject({ reach: "lan" });
  });

  it("refuses an address nobody can open and needs a running process of its own project", async () => {
    const f = fixture();
    const run = (args: object, runtime = f.runtime()) =>
      tool("report_job_result").run(f.core, agent(f.orchestrator), args, runtime);
    const args = reportArgs(f.goal.id, f.preview.id);
    // Bound to localhost: nothing answers on the internal network.
    await expectCode(() => run(args, f.runtime(false)), "AGENT_INVALID_STATE");
    await expectCode(() => run(args, f.runtime(true, null)), "AGENT_RUNTIME_UNAVAILABLE");
    await expectCode(
      () =>
        run(
          { ...args, check: { ...args.check, open_on: "tailscale" } },
          f.runtime(true, LAN, null),
        ),
      "AGENT_RUNTIME_UNAVAILABLE",
    );
    await expectCode(
      () => run({ ...args, decisions: [{ ...args.decisions[0], recommended: "다른 것" }] }),
      "AGENT_INVALID_REFERENCE",
    );
    // Another project's orchestrator cannot report this job, nor use this project's process.
    await expectCode(
      () => tool("report_job_result").run(f.core, agent(f.elsewhere), args, f.runtime()),
      "AGENT_SCOPE_DENIED",
    );
    await expectCode(
      () =>
        tool("report_job_result").run(
          f.core,
          agent(f.elsewhere),
          { ...args, check: { kind: "command", command: "pnpm test" } },
          f.runtime(),
        ),
      "AGENT_NOT_FOUND",
    );
    // Workers do not report jobs.
    await expectCode(
      () => tool("report_job_result").run(f.core, agent(f.worker), args, f.runtime()),
      "AGENT_ROLE_DENIED",
    );
    f.core.updateSharedProcessState(SYSTEM, {
      processId: f.preview.id,
      status: "exited",
      exitCode: 0,
    });
    await expectCode(() => run(args), "AGENT_INVALID_STATE");
    // A command needs no address.
    const report = (await run({ ...args, check: { kind: "command", command: "pnpm test" } })) as {
      check: unknown;
      checkedAt: unknown;
    };
    expect(report).toMatchObject({
      check: { kind: "command", command: "pnpm test" },
      checkedAt: null,
    });
  });

  it("applies a retried report once, without checking the address again", async () => {
    const f = fixture();
    const args = {
      ...reportArgs(f.goal.id, f.preview.id),
      idempotency_key: "74100000-0000-4000-8000-000000000001",
    };
    const first = (await tool("report_job_result").run(
      f.core,
      agent(f.orchestrator),
      args,
      f.runtime(),
    )) as { id: string };
    const again = (await tool("report_job_result").run(
      f.core,
      agent(f.orchestrator),
      args,
      f.runtime(false),
    )) as { id: string };
    expect(again.id).toBe(first.id);
    expect(f.core.getJobRecord(HUMAN, f.goal.id).reports).toHaveLength(1);
  });

  it("asks for a missing report once per round, after the orchestrators' turns and a grace", () => {
    const f = fixture();
    let working = true;
    const monitor = new JobReportMonitor({
      core: f.core,
      working: (id) => working && id === f.orchestrator,
      graceMs: 60_000,
      now: f.now,
    });
    f.finish(f.api.id);
    expect(monitor.tick()).toEqual([]);
    f.finish(f.page.id);
    // Just done, and its orchestrator is still in the turn that may report it.
    expect(monitor.tick()).toEqual([]);
    f.advance(120_000);
    expect(monitor.tick()).toEqual([]);
    working = false;
    expect(monitor.tick()).toEqual([f.goal.id]);
    expect(monitor.tick()).toEqual([]);
    const requested = f.events.filter((event) => event.type === "job.report_requested");
    expect(requested).toMatchObject([
      { projectId: f.project.id, subjectId: f.goal.id, data: { round: 1 } },
    ]);
    expect(f.core.listJobs(HUMAN)[0]!.reportRequestedAt).toBe(requested[0]!.createdAt);
  });

  it("starts the next round when the person asks for changes, and the old report stops counting", async () => {
    const f = fixture();
    f.finish(f.api.id);
    f.finish(f.page.id);
    await tool("report_job_result").run(
      f.core,
      agent(f.orchestrator),
      reportArgs(f.goal.id, f.preview.id),
      f.runtime(),
    );
    const followUp = f.core.followUpJob(f.ctx(HUMAN), {
      goalId: f.goal.id,
      verbatim: "태그 옆에 글 수도 보여 주세요",
    });
    expect(followUp).toMatchObject({
      originUserInstructionId: f.goal.id,
      author: { kind: "human" },
    });
    const job = f.core.listJobs(HUMAN).find((item) => item.goal.id === f.goal.id)!;
    expect(job).toMatchObject({ round: 2, report: null, completedAt: null });
    expect(job.followUps.map((item) => item.id)).toEqual([followUp.id]);
    expect(f.events.map((event) => event.type).slice(-2)).toEqual([
      "job.follow_up",
      "instruction.created",
    ]);
    // Only the person asks for changes, and not on a completed job.
    await expectCode(
      () => f.core.followUpJob(f.ctx(agent(f.orchestrator)), { goalId: f.goal.id, verbatim: "x" }),
      "AGENT_ROLE_DENIED",
    );
    await expectCode(
      () => f.core.requestJobReport(f.ctx(agent(f.orchestrator)), { goalId: f.goal.id }),
      "AGENT_ROLE_DENIED",
    );
  });

  it("wakes the project orchestrator for a report request but not for the report", async () => {
    const f = fixture();
    const delivered: WakeupBatch[] = [];
    const wakeups = new OrchestratorWakeups(
      f.core,
      {
        deliver: (batch) => {
          delivered.push(batch);
          return Promise.resolve();
        },
      },
      { minIntervalMs: 0, setTimer: (callback) => (callback(), { cancel: () => undefined }) },
    );
    cleanups.push(() => wakeups.close());
    f.finish(f.api.id);
    f.finish(f.page.id);
    wakeups.register(f.orchestrator);
    await new Promise((resolve) => setImmediate(resolve));
    delivered.length = 0;
    wakeups.turnCompleted(f.orchestrator);
    f.core.requestJobReport(f.ctx(SYSTEM), { goalId: f.goal.id });
    await new Promise((resolve) => setImmediate(resolve));
    expect(delivered.flatMap((batch) => batch.events.map((event) => event.type))).toContain(
      "job.report_requested",
    );
    wakeups.turnCompleted(f.orchestrator);
    delivered.length = 0;
    await tool("report_job_result").run(
      f.core,
      agent(f.orchestrator),
      reportArgs(f.goal.id, f.preview.id),
      f.runtime(),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(delivered).toEqual([]);
  });
});

describe("internal-network address (AP-D052)", () => {
  it("takes a private IPv4 address, wired or Wi-Fi first", () => {
    const entry = (address: string, internal = false) => ({
      address,
      netmask: "255.255.255.0",
      family: "IPv4" as const,
      mac: "00:00:00:00:00:00",
      internal,
      cidr: null,
    });
    expect(
      privateIPv4({
        lo0: [entry("127.0.0.1", true)],
        bridge100: [entry("192.168.64.1")],
        utun4: [entry("100.80.1.2")],
        en0: [entry("10.20.30.40")],
      }),
    ).toBe("10.20.30.40");
    expect(privateIPv4({ utun4: [entry("100.80.1.2")] })).toBeNull();
    expect(tailnetIPv4({ en0: [entry("10.20.30.40")], utun4: [entry("100.80.1.2")] })).toBe(
      "100.80.1.2",
    );
    expect(tailnetIPv4({ en0: [entry("10.20.30.40")] })).toBeNull();
    expect(
      [
        "10.0.0.5",
        "localhost",
        "127.0.0.1",
        "[::1]",
        "100.80.1.2",
        "box.tail1234.ts.net",
        "example.test",
      ].map(reachOf),
    ).toEqual(["lan", "local", "local", "local", "tailnet", "tailnet", "other"]);
    expect(["10.0.0.1", "172.16.0.1", "172.31.255.1", "192.168.1.1"].every(isPrivateIPv4)).toBe(
      true,
    );
    expect(
      ["172.32.0.1", "100.64.0.1", "8.8.8.8", "192.169.0.1", "10.0.0"].some(isPrivateIPv4),
    ).toBe(false);
  });
});
