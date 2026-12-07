import type {
  AgentSession,
  AgentTask,
  Handoff,
  Instruction,
  JobMessage,
  JobReport,
  PaneConversation,
} from "@naru/contracts/naru-agent/v1";
import { describe, expect, it } from "vitest";
import type { InboxItem } from "./agent-model";
import type { AgentJob, AgentPendingApproval, AgentWorking, WorkPreviewView } from "./api";
import type { ConversationItem } from "./job-conversation";
import {
  foldText,
  headStateLabel,
  itemJob,
  jobEndable,
  jobPreviews,
  listEntries,
  liveActivity,
  mainLine,
  oneLine,
  startingJob,
  threadHeads,
} from "./next-model";

const PROJECT = "a0000000-0000-4000-8000-000000000001";
const id = (n: number) => `b0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AT = "2026-12-07T04:11:00.000Z";

function agent(n: number, role: AgentSession["role"], word: string): AgentSession {
  return {
    id: id(n),
    projectId: PROJECT,
    role,
    runtime: "claude",
    runtimeSessionRef: null,
    parentAgentSessionId: null,
    native: false,
    observation: "transcript",
    conversationWriter: "orchestrator",
    humanHoldSince: null,
    status: "idle",
    paneId: null,
    launchMode: "runner",
    nameWord: word,
    createdAt: AT,
    updatedAt: AT,
  };
}

const lead = agent(1, "project-orchestrator", "honey");
const ginger = agent(2, "worker", "ginger");
const plum = agent(3, "worker", "plum");
const mesa = agent(4, "reviewer", "mesa");
const agents = [lead, ginger, plum, mesa];
const byId = (agentSessionId: string | null) => agents.find((each) => each.id === agentSessionId);

function task(n: number, assignee: AgentSession, status: AgentTask["status"]): AgentTask {
  return {
    id: id(100 + n),
    projectId: PROJECT,
    planId: null,
    title: `작업 ${n}`,
    purpose: "",
    completionCriteria: [],
    status,
    priority: 0,
    assigneeAgentSessionId: assignee.id,
    originInstructionId: id(999),
    intentContractId: null,
    dependsOn: [],
    revision: 1,
    createdAt: `2026-12-07T04:1${n}:00.000Z`,
    updatedAt: `2026-12-07T04:1${n}:00.000Z`,
  };
}

const goal: Instruction = {
  id: id(999),
  scope: { kind: "project", projectId: PROJECT },
  author: { kind: "human" },
  channel: "naru-ui",
  originUserInstructionId: null,
  supersedesId: null,
  verbatim: "로그인을 passkey로 바꿔 줘",
  forgottenAt: null,
  createdAt: AT,
};

const tasks = [
  task(1, ginger, "done"),
  task(2, plum, "running"),
  task(3, ginger, "running"),
  task(4, mesa, "pending"),
];
const job: AgentJob = {
  goal,
  projectIds: [PROJECT],
  delegatedAt: AT,
  tasks: tasks.map((value) => ({ task: value, reviews: {}, latestRun: null })),
};

function message(n: number, author: AgentSession, text: string): JobMessage {
  return { id: id(200 + n), goalId: goal.id, authorAgentSessionId: author.id, text, createdAt: AT };
}

function handoff(n: number, by: AgentSession, status: Handoff["status"] = "open"): Handoff {
  return {
    id: id(300 + n),
    projectId: PROJECT,
    kind: "product-decision",
    status,
    requestedBy: { kind: "agent", agentSessionId: by.id },
    payload: {
      reason: "등록 화면을 어디에 둘까요?",
      blockingTaskIds: [],
      independentWorkToContinue: [],
      options: [],
      recommendation: "설정 안에 두기",
      risks: [],
      preparedEnvironment: [],
      resumeCondition: "사용자 결정",
    },
    resolution: null,
    jobGoalId: goal.id,
    createdAt: AT,
    resolvedAt: null,
  };
}

const approval: AgentPendingApproval = {
  agentSessionId: plum.id,
  requestId: "r1",
  kind: "command",
  summary: "pnpm test --filter auth",
};

function working(of: AgentSession, tool: string, target: string | null): AgentWorking {
  return {
    agentSessionId: of.id,
    turnStartedAt: AT,
    activity: { tool, target, since: AT },
  };
}

describe("liveActivity", () => {
  it("says what the running tool does in words, with a short target", () => {
    expect(liveActivity(working(ginger, "Bash", "pnpm test passkey"))).toBe(
      "테스트를 돌리는 중 · pnpm test passkey",
    );
    expect(liveActivity(working(ginger, "Edit", "src/settings/PasskeySection.tsx"))).toBe(
      "고치는 중 · settings/PasskeySection.tsx",
    );
    expect(liveActivity(working(ginger, "exec_command", "pnpm typecheck"))).toBe(
      "검사하는 중 · pnpm typecheck",
    );
  });

  it("says which of Naru's own tools runs, hides their targets and names a turn without a tool", () => {
    // The runners report an MCP call as "<server> <tool>" (claude/runner.ts toolActivity, codex
    // codexActivity); the raw Claude name is read too.
    expect(liveActivity(working(ginger, "naru post_job_message", "x"))).toBe("대화에 쓰는 중");
    expect(liveActivity(working(ginger, "naru get_applicable_user_instructions", null))).toBe(
      "사람 말을 다시 읽는 중",
    );
    expect(liveActivity(working(ginger, "naru delegate", null))).toBe("일을 맡기는 중");
    expect(liveActivity(working(ginger, "mcp__naru__list_agents", null))).toBe(
      "작업자들을 살펴보는 중",
    );
    expect(liveActivity(working(ginger, "naru a_new_tool", null))).toBe("Naru를 쓰는 중");
    expect(liveActivity({ agentSessionId: ginger.id, turnStartedAt: AT, activity: null })).toBe(
      "생각하는 중",
    );
    expect(liveActivity(undefined)).toBeNull();
  });
});

describe("foldText", () => {
  it("shows the first paragraph as written and folds the rest", () => {
    const reply = [
      "브랜치를 만들었어요. 기존 폴더의 `src/app/Page.tsx`, `page.css` 수정은 안 따라왔는데, 가져올까요?",
      "",
      "- 브랜치: `sample/new-facts`",
      "- 작업 폴더: /tmp/example/new-facts",
    ].join("\n");
    expect(foldText(reply)).toEqual({
      lead: "브랜치를 만들었어요. 기존 폴더의 `src/app/Page.tsx`, `page.css` 수정은 안 따라왔는데, 가져올까요?",
      folded: true,
      long: false,
    });
  });

  it("stops the first paragraph where a list starts, without a blank line", () => {
    const reply = [
      "새 브랜치를 만들었습니다.",
      "- 브랜치: `sample/new-facts` (기존 브랜치에서 분기)",
      "- 작업 폴더: /tmp/example/new-facts",
      "",
      "참고: 수정(src/app/Page.tsx, page.css)은 새 브랜치에 들어가지 않았습니다.",
    ].join("\n");
    expect(foldText(reply)).toMatchObject({ lead: "새 브랜치를 만들었습니다.", folded: true });
  });

  it("leaves out a heading before the first paragraph, and the whole text keeps it", () => {
    const report = ["## 요약", "제 몫을 끝냈습니다.", "세션은 30분 뒤 만료됩니다."].join("\n");
    expect(foldText(report)).toEqual({
      lead: "제 몫을 끝냈습니다.\n세션은 30분 뒤 만료됩니다.",
      folded: true,
      long: false,
    });
  });

  it("keeps a list that opens the message as its first paragraph", () => {
    const reply = ["- 한 일: 세션 만료", "  (30분)", "- 확인: 테스트 3개", "", "다음은 리뷰예요."];
    expect(foldText(reply.join("\n")).lead).toBe(
      "- 한 일: 세션 만료\n  (30분)\n- 확인: 테스트 3개",
    );
  });

  it("marks a long first paragraph so the screen shows only its first lines", () => {
    const paragraph = "세션 만료를 고쳤어요. ".repeat(20).trim();
    expect(foldText(paragraph)).toEqual({ lead: paragraph, folded: true, long: true });
  });

  it("leaves a short message whole", () => {
    expect(foldText("세션 만료 다 했어요. 리뷰만 남았어요.")).toEqual({
      lead: "세션 만료 다 했어요. 리뷰만 남았어요.",
      folded: false,
      long: false,
    });
    expect(foldText("## 제목만")).toEqual({ lead: "## 제목만", folded: false, long: false });
  });
});

describe("threadHeads", () => {
  const heads = threadHeads({
    job,
    messages: [
      message(1, lead, "계획이에요."),
      message(2, ginger, "끝났어요."),
      message(3, ginger, "물어볼게요."),
    ],
    handoffs: [handoff(1, ginger), handoff(2, ginger, "resolved")],
    agentById: byId,
    approvals: [approval],
    working: new Map([[ginger.id, working(ginger, "Edit", "src/a.ts")]]),
  });

  it("gives each worker one place, in task order, and none to the orchestrator", () => {
    expect(heads.map((head) => head.agent?.nameWord)).toEqual(["ginger", "plum", "mesa"]);
  });

  it("shows a worker's current task first and its other tasks under it", () => {
    const first = heads[0]!;
    expect(first.task?.id).toBe(tasks[2]!.id);
    expect(first.otherTasks.map((value) => value.id)).toEqual([tasks[0]!.id]);
    expect(first.last?.text).toBe("물어볼게요.");
    expect(first.said).toBe(2);
  });

  it("puts what waits for the person ahead of the live line", () => {
    expect(heads.map((head) => head.state)).toEqual(["question", "approval", "waiting"]);
    expect(heads[0]!.questions).toHaveLength(1);
    expect(heads[0]!.live).toBe("고치는 중 · src/a.ts");
  });
});

describe("headStateLabel", () => {
  it("says a worker whose task has not started is before its start, and a blocked one is stuck", () => {
    expect(headStateLabel("waiting")).toBe("시작 전");
    expect(headStateLabel("blocked")).toBe("막힘");
  });
});

describe("mainLine", () => {
  it("keeps everyone's words in order; a worker's open question waits in its place", () => {
    const items: ConversationItem[] = [
      { kind: "agent", key: "a", at: AT, message: message(1, lead, "계획") },
      { kind: "agent", key: "b", at: AT, message: message(2, ginger, "끝") },
      { kind: "handoff", key: "c", at: AT, handoff: handoff(1, ginger) },
      { kind: "handoff", key: "d", at: AT, handoff: handoff(3, lead) },
      { kind: "handoff", key: "e", at: AT, handoff: handoff(4, ginger, "resolved") },
    ];
    expect(mainLine(items, byId).map((item) => item.key)).toEqual(["a", "b", "d", "e"]);
  });
});

describe("oneLine", () => {
  it("reads a message's first paragraph as one line without markdown marks", () => {
    expect(
      oneLine(
        "**보내기·받기**를 `live.mjs`에\n[붙였어요](https://example.test).\n\n- 시험: CLI↔CLI 통과",
      ),
    ).toBe("보내기·받기를 live.mjs에 붙였어요.");
    expect(oneLine("## 요약\n- 끝냈어요\n- 시험 통과")).toBe("끝냈어요 시험 통과");
  });
});

describe("listEntries", () => {
  const done: AgentJob = {
    ...job,
    goal: { ...goal, id: id(998), verbatim: "예전 일", createdAt: "2026-12-06T00:00:00.000Z" },
    completedAt: AT,
  };
  const pane = {
    paneId: id(500),
    projectId: PROJECT,
    kind: "claude",
    nameWord: "kayak",
    title: "설정 화면 시안",
    roleLine: null,
    status: "running",
    activity: "running",
    waitingMessages: 0,
    createdAt: AT,
  } as unknown as PaneConversation;
  const inbox: InboxItem[] = [
    {
      kind: "handoff",
      key: "h",
      projectId: PROJECT,
      handoff: handoff(1, ginger),
      requester: ginger,
    },
  ];

  it("puts what waits first and finished jobs last", () => {
    const entries = listEntries({ jobs: [done, job], inbox, working: new Map(), panes: [pane] });
    expect(entries.map((entry) => [entry.title, entry.state])).toEqual([
      ["로그인을 passkey로 바꿔 줘", "waiting"],
      ["설정 화면 시안", "working"],
      ["예전 일", "done"],
    ]);
    expect(entries[0]!.sub).toBe("작업 4개 중 1개 끝남");
  });

  it("finds the job an approval waits in from its agent's task", () => {
    const item: InboxItem = {
      kind: "approval",
      key: "a",
      projectId: PROJECT,
      agent: plum,
      approval,
    };
    expect(itemJob(item, [job])).toBe(goal.id);
  });
});

describe("startingJob", () => {
  // Jobs come newest first: the person spoke in `latest` last, `older` long before.
  const latest: AgentJob = { ...job, goal: { ...goal, id: id(990) } };
  const older: AgentJob = { ...job, goal: { ...goal, id: id(991) } };
  const done: AgentJob = { ...job, goal: { ...goal, id: id(992) }, completedAt: AT };

  it("opens the open job the person spoke in last, not the oldest", () => {
    expect(startingJob([latest, older], null)).toBe(id(990));
    expect(startingJob([done, older], null)).toBe(id(991));
  });

  it("comes back to the job this device had open while it is listed", () => {
    expect(startingJob([latest, older], id(991))).toBe(id(991));
    expect(startingJob([latest, done], id(992))).toBe(id(992));
    expect(startingJob([latest, older], id(999))).toBe(id(990));
  });

  it("has none when every job is finished", () => {
    expect(startingJob([done], null)).toBeNull();
    expect(startingJob([], null)).toBeNull();
  });
});

const report: JobReport = {
  id: id(700),
  goalId: goal.id,
  round: 1,
  reportedBy: id(1),
  summary: "다 됐어요.",
  check: {
    kind: "process",
    processId: id(800),
    url: "http://192.0.2.10:43109/",
    reach: "lan",
  },
  checkedAt: AT,
  testFlow: [{ action: "연다", expect: "보인다" }],
  changed: [],
  verified: [],
  notes: [],
  decisionHandoffIds: [],
  createdAt: AT,
};

function withTasks(...statuses: AgentTask["status"][]): AgentJob {
  return {
    ...job,
    completedAt: null,
    tasks: statuses.map((status, index) => ({
      task: task(index + 1, ginger, status),
      reviews: {},
      latestRun: null,
    })),
  };
}

describe("jobEndable", () => {
  const quiet = { deciding: false, lastAnswerAt: null, asking: false };
  const answered = { ...quiet, lastAnswerAt: "2026-12-07T05:10:00.000Z" };

  it("lets the person end a job whose tasks are finished or that has a result", () => {
    expect(jobEndable(withTasks("done", "cancelled"), quiet)).toBe(true);
    expect(jobEndable(withTasks("done", "failed"), quiet)).toBe(true);
    expect(jobEndable({ ...withTasks(), report }, quiet)).toBe(true);
  });

  it("lets the person end a job without tasks once 총괄 answered and asks nothing", () => {
    expect(jobEndable(withTasks(), quiet)).toBe(false);
    expect(jobEndable(withTasks(), answered)).toBe(true);
    expect(jobEndable(withTasks(), { ...answered, asking: true })).toBe(false);
  });

  it("does not offer it while a task is open, 총괄 decides, or it already ended", () => {
    for (const status of ["pending", "ready", "running", "blocked", "review"] as const) {
      expect(jobEndable({ ...withTasks("done", status), report }, quiet)).toBe(false);
    }
    expect(jobEndable(withTasks("done"), { ...answered, deciding: true })).toBe(false);
    expect(jobEndable({ ...withTasks("done"), completedAt: AT }, quiet)).toBe(false);
  });

  it("waits in a reopened round for something new, not the earlier round's tasks", () => {
    // Reopened at 05:00; the tasks last moved at 04:11.
    const reopened: AgentJob = {
      ...withTasks("done"),
      report: null,
      followUps: [{ ...goal, id: id(998), createdAt: "2026-12-07T05:00:00.000Z" }],
    };
    expect(jobEndable(reopened, quiet)).toBe(false);
    expect(jobEndable(reopened, { ...quiet, lastAnswerAt: AT })).toBe(false);
    expect(jobEndable(reopened, answered)).toBe(true);
    expect(jobEndable({ ...reopened, report }, quiet)).toBe(true);
  });
});

describe("jobPreviews", () => {
  function preview(n: number, projectId: string, processId: string | null): WorkPreviewView {
    return {
      workProjectId: id(600 + n),
      projectId,
      port: 43100 + n,
      command: "pnpm dev",
      path: "/",
      processId,
      commit: null,
      startedAt: AT,
      stoppedAt: null,
      updatedAt: AT,
      name: `자리 ${n}`,
      state: "running",
      paneId: null,
      exitCode: null,
      url: `http://192.0.2.10:${43100 + n}/`,
      tailnetUrl: null,
      currentCommit: null,
    };
  }
  const other = "a0000000-0000-4000-8000-000000000002";

  it("lists the job's own work places, the one its result points to first", () => {
    const list = [
      preview(1, PROJECT, id(801)),
      preview(2, other, null),
      preview(3, PROJECT, id(800)),
    ];
    expect(jobPreviews(list, { ...job, report }).map((each) => each.name)).toEqual([
      "자리 3",
      "자리 1",
    ]);
    expect(jobPreviews(list, job).map((each) => each.name)).toEqual(["자리 1", "자리 3"]);
    expect(jobPreviews([], job)).toEqual([]);
  });
});
