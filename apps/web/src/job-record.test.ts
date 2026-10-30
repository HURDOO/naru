import type {
  AgentTaskDetail,
  Artifact,
  Handoff,
  Instruction,
  JobReport,
  Review,
  Run,
} from "@naru/contracts/naru-agent/v1";
import { describe, expect, it } from "vitest";
import type { AgentJob, JobRecord } from "./api";
import {
  jobTimeline,
  reportDecisions,
  resultState,
  stepHref,
  taskChips,
  taskStages,
} from "./job-record";

const PROJECT = "a0000000-0000-4000-8000-000000000001";
const id = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (minute: number) => new Date(Date.UTC(2026, 9, 30, 1, minute)).toISOString();
const ORCHESTRATOR = id(1);
const WORKER = id(2);
const OTHER = id(3);

const goal: Instruction = {
  id: id(100),
  scope: { kind: "project", projectId: PROJECT },
  author: { kind: "human" },
  channel: "naru-ui",
  originUserInstructionId: null,
  supersedesId: null,
  verbatim: "태그 페이지를 만들어 줘",
  forgottenAt: null,
  createdAt: at(0),
};

function run(task: number, start: number, end: number | null): Run {
  return {
    id: id(300 + task * 10 + start),
    taskId: id(200 + task),
    agentSessionId: WORKER,
    runtime: "claude",
    model: null,
    status: end === null ? "running" : "succeeded",
    attempt: 1,
    errorClass: null,
    summary: null,
    startedAt: at(start),
    finishedAt: end === null ? null : at(end),
  };
}

function review(
  task: number,
  kind: Review["kind"],
  verdict: Review["verdict"],
  minute: number,
): Review {
  return {
    id: id(400 + task * 10 + minute),
    taskId: id(200 + task),
    runId: null,
    reviewerAgentSessionId: OTHER,
    kind,
    verdict,
    findings: verdict === "pass" ? "ok" : "빈 목록 안내가 없습니다\n자세히",
    createdAt: at(minute),
  };
}

function artifact(task: number, kind: Artifact["kind"], exitCode: number | null = null): Artifact {
  return {
    id: id(500 + task * 10 + (kind === "commit" ? 1 : 2)),
    taskId: id(200 + task),
    runId: null,
    kind,
    reference: kind === "commit" ? "a3f91c2" : "pnpm test",
    summary: null,
    exitCode,
    createdAt: at(20),
  };
}

function detail(
  task: number,
  title: string,
  runs: Run[],
  extra: Partial<AgentTaskDetail> = {},
  status: AgentTaskDetail["task"]["status"] = "done",
): AgentTaskDetail {
  return {
    task: {
      id: id(200 + task),
      projectId: PROJECT,
      planId: id(150),
      title,
      purpose: "",
      completionCriteria: [],
      status,
      priority: 0,
      assigneeAgentSessionId: task === 3 ? OTHER : WORKER,
      originInstructionId: goal.id,
      intentContractId: null,
      dependsOn: [],
      revision: 1,
      createdAt: at(4),
      updatedAt: at(60),
    },
    runs,
    reviews: [],
    artifacts: [],
    mergeGate: { open: false, reasons: [] },
    ...extra,
  };
}

function handoff(n: number, patch: Partial<Handoff> = {}): Handoff {
  return {
    id: id(600 + n),
    projectId: PROJECT,
    kind: "manual-test",
    status: "resolved",
    requestedBy: { kind: "agent", agentSessionId: WORKER },
    payload: {
      reason: "태그 목록 화면을 확인해 주세요",
      blockingTaskIds: [],
      independentWorkToContinue: [],
      options: [],
      recommendation: "진행",
      risks: [],
      preparedEnvironment: [],
      resumeCondition: "진행",
    },
    resolution: { decision: "진행", chosenOption: null },
    jobGoalId: goal.id,
    round: 2,
    createdAt: at(41),
    updatedAt: at(52),
    resolvedAt: at(55),
    ...patch,
  };
}

const report: JobReport = {
  id: id(700),
  goalId: goal.id,
  round: 1,
  reportedBy: ORCHESTRATOR,
  summary: "태그 목록 페이지를 만들었습니다.\n\n자세히",
  check: {
    kind: "process",
    processId: id(800),
    path: "/tags",
    url: "http://10.0.0.5:4321/tags",
    reach: "lan",
  },
  checkedAt: at(80),
  testFlow: [
    { action: "열기", link: "/tags/astro", expect: "글 7개" },
    { action: "외부", link: "https://example.test/x", expect: "열림" },
    { action: "휴대폰", expect: "안 잘림" },
  ],
  changed: [],
  verified: [],
  notes: [],
  decisionHandoffIds: [id(699)],
  createdAt: at(80),
};

function job(patch: Partial<AgentJob> = {}): AgentJob {
  return {
    goal,
    projectIds: [PROJECT],
    delegatedAt: null,
    tasks: [],
    followUps: [],
    round: 1,
    completedAt: null,
    report: null,
    reportRequestedAt: null,
    ...patch,
  };
}

describe("job record (AP-D052)", () => {
  const api = detail(1, "태그 목록 API", [run(1, 5, 31)], {
    reviews: [review(1, "correctness", "pass", 30), review(1, "intent", "pass", 31)],
    artifacts: [artifact(1, "commit"), artifact(1, "test-result", 0)],
  });
  const page = detail(2, "태그 목록 화면", [run(2, 6, 40), run(2, 45, 58)], {
    reviews: [review(2, "correctness", "needs-changes", 40), review(2, "correctness", "pass", 58)],
  });
  const integration = detail(3, "통합 테스트", [run(3, 62, 75)]);
  const record: JobRecord = {
    job: job(),
    delegations: [],
    plans: [
      {
        id: id(150),
        projectId: PROJECT,
        version: 1,
        status: "active",
        ownerAgentSessionId: ORCHESTRATOR,
        summary: "",
        intentContractId: null,
        createdAt: at(3),
      },
    ],
    tasks: [integration, page, api],
    handoffs: [handoff(1), handoff(99, { id: id(699), kind: "product-decision", status: "open" })],
    reports: [report],
  };

  it("reads the job in order and leaves the report's own questions to the report", () => {
    const timeline = jobTimeline(record);
    expect(timeline.map((entry) => entry.title)).toEqual([
      "맡김",
      "계획 v1 · 작업 3개로 나눔",
      "태그 목록 API",
      "태그 목록 화면",
      "확인 요청 · 2차",
      "통합 테스트",
      "결과 보고",
    ]);
    const check = timeline.find((entry) => entry.title.startsWith("확인 요청"))!;
    expect(check).toMatchObject({
      toPerson: true,
      until: at(55),
      chips: [{ label: "내 답: 진행" }],
    });
    expect(timeline.find((entry) => entry.title === "결과 보고")).toMatchObject({
      quote: "태그 목록 페이지를 만들었습니다.",
      chips: [{ label: "주소 열림 확인", tone: "green" }],
    });
    expect(timeline.find((entry) => entry.title === "태그 목록 화면")?.quote).toBe(
      "리뷰 지적: 빈 목록 안내가 없습니다",
    );
  });

  it("names what a task left, a review passed after a fix included", () => {
    expect(taskChips(api).map((chip) => chip.label)).toEqual([
      "커밋 1",
      "테스트 통과",
      "리뷰 정확성 통과",
      "리뷰 의도 통과",
      "끝남",
    ]);
    expect(taskChips(page)).toContainEqual({ label: "리뷰 정확성 고친 뒤 통과", tone: "amber" });
  });

  it("groups tasks that ran at the same time into one step", () => {
    const stages = taskStages(record.tasks, Date.parse(at(90)));
    expect(stages.map((stage) => stage.tasks.map((item) => item.task.title))).toEqual([
      ["태그 목록 API", "태그 목록 화면"],
      ["통합 테스트"],
    ]);
    expect(stages.map((stage) => stage.together)).toEqual([true, false]);
    // A task comes after what it depends on, even when the work overlapped in time.
    const first = detail(5, "화면", [run(5, 10, 11)]);
    const second = detail(6, "API", [run(6, 10, 11)], {
      task: { ...detail(6, "API", []).task, dependsOn: [first.task.id] },
    });
    const third = detail(7, "등록", [run(7, 10, 11)], {
      task: { ...detail(7, "등록", []).task, dependsOn: [first.task.id] },
    });
    expect(
      taskStages([third, second, first], Date.parse(at(90))).map((stage) =>
        stage.tasks.map((item) => item.task.title),
      ),
    ).toEqual([["화면"], ["등록", "API"]]);
    // A task still running reaches up to now.
    const running = detail(4, "더 할 일", [run(4, 70, null)], {}, "running");
    expect(taskStages([integration, running], Date.parse(at(90)))).toHaveLength(1);
  });

  it("opens test steps on the check address and keeps whole addresses", () => {
    expect(report.testFlow.map((step) => stepHref(report.check, step))).toEqual([
      "http://10.0.0.5:4321/tags/astro",
      "https://example.test/x",
      null,
    ]);
    expect(stepHref({ kind: "command", command: "pnpm test" }, report.testFlow[0]!)).toBeNull();
    expect(reportDecisions(report, record.handoffs).map((item) => item.id)).toEqual([id(699)]);
  });

  it("tells a job waiting for a report from one waiting for the person", () => {
    const done = { task: api.task, reviews: {}, latestRun: null };
    expect(resultState(job())).toBe("working");
    expect(resultState(job({ tasks: [done] }))).toBe("awaiting-report");
    expect(resultState(job({ tasks: [done], report }))).toBe("check");
    expect(resultState(job({ tasks: [done], report, completedAt: at(99) }))).toBe("completed");
  });
});
