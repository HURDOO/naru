// Stand-in Claude Agent SDK for the UI sandbox (AP-T17, AP-T20). Each agent's runner loads it in
// its own process. Turns produce Claude-shaped history (thinking, tool calls with results, a
// markdown answer), and keywords in the turn or in the delegated work act through the agent's own
// Naru MCP capability, so everything the screens show went through the real agent path:
//   project orchestrator: says what it understood of a goal, and answers the person's later words,
//   in the job's conversation (AP-D069); SLOW in them keeps it in its turn for a while first
//   PLAN (project orchestrator): intent contract, plan, two workers and a reviewer, four tasks,
//   and the plan in the job's conversation
//   WORK (worker): edits, a test run, a test artifact, progress, review status, and its own report
//   in the job's conversation (AP-D057)
//   APPROVE: asks the person to allow a command; ASK: asks for a product decision
//   DEMO: starts a shared process and asks for a manual test; SLOW: a long turn
//   ALTS (project orchestrator): two alternatives stacked as drafts, then a decision with them as
//   options, side by side (AP-D079); "N번 판" in the person's later words restores that draft
//   (AP-D076)
//   MAP (project orchestrator): reads the conversation map and tells the person's own
//   conversations the preview's address by name (AP-D080)
//   HELP (project orchestrator): asks another connected project as part of the job, whose
//   orchestrator (started by Naru) answers in the same conversation (AP-D077)
//   PASSWORD (project orchestrator): a deploy terminal asking for a password, handed over with
//   terminal-control, then a dashboard button (security-or-external) (AP-D074)
//   CHECK: a check request with a checklist and attachments; FIX in a later reply sends its next
//   round (AP-D050)
//   REPORT (with PLAN FINISH), or Naru's job.report_requested: serves the result on the internal
//   network and reports it with report_job_result (AP-D052)
//   with PLAN (AP-D034): QUIET workers never ask (the team can stall), LIVE workers stay on one
//   tool call for a while, MISDELEGATE sends a review the wrong way and records the refusal,
//   FINISH marks every task done at once
/* global setTimeout, AbortController, process */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SESSION = randomUUID();
/** Saved conversations, so a resumed agent continues its own as Claude's transcripts let it. */
const STORE = join(tmpdir(), "naru-ui-sandbox-sdk");
let session = SESSION;
const said = [];

/** Like Claude, a conversation is saved from its first prompt on, each message with its uuid. */
function remember(message) {
  said.push({ ...message, uuid: message.uuid ?? randomUUID() });
  try {
    mkdirSync(STORE, { recursive: true });
    writeFileSync(join(STORE, `${session}.json`), JSON.stringify(said));
  } catch {
    // The sandbox still works without saved history.
  }
}

function saved(sessionId) {
  try {
    return JSON.parse(readFileSync(join(STORE, `${sessionId}.json`), "utf8"));
  } catch {
    return [];
  }
}
/** Instructions already acted on: a later wakeup about other events must not redo them. */
const handled = new Set();
/** Naru's last refusal of a tool call, for telling the person what went wrong. */
let lastRefusal = "";

function naru(options, tool, args) {
  const server = options.mcpServers.naru;
  return new Promise((resolve) => {
    const socket = createConnection(server.env.NARU_AGENT_SOCKET);
    let buffered = "";
    socket.on("connect", () =>
      socket.write(
        JSON.stringify({
          version: 1,
          capability: server.env.NARU_AGENT_CAPABILITY,
          tool,
          arguments: args,
        }) + "\n",
      ),
    );
    socket.on("data", (chunk) => {
      buffered += chunk;
    });
    socket.on("end", () => {
      try {
        const reply = JSON.parse(buffered);
        if (reply.ok === false) lastRefusal = `${tool}: ${reply.code} ${reply.message ?? ""}`;
        resolve(reply.result);
      } catch {
        resolve(undefined);
      }
    });
    socket.on("error", () => resolve(undefined));
  });
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Asks Naru to allow a command the way the real SDK does: with the rule it proposes for "always
 * allow", and reports how the person answered.
 */
async function ask(options, command) {
  const result = await options.canUseTool(
    "Bash",
    { command },
    {
      signal: new AbortController().signal,
      suggestions: [
        {
          type: "addRules",
          rules: [{ toolName: "Bash", ruleContent: `${command.split(" ")[0]}:*` }],
          behavior: "allow",
          destination: "localSettings",
        },
      ],
    },
  );
  if (result.behavior !== "allow") return "거부됨";
  return result.updatedPermissions?.every((update) => update.destination === "session")
    ? "이 세션 동안 허용됨"
    : "한 번 허용됨";
}

function assistant(content) {
  remember({ type: "assistant", message: { role: "assistant", content } });
}

function think(text) {
  assistant([{ type: "thinking", thinking: text }]);
}

/** One tool call and its result, the way Claude's session records them. */
function tool(name, input, result, isError = false) {
  const id = `toolu_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
  assistant([{ type: "tool_use", id, name, input }]);
  remember({
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content: result, is_error: isError }],
    },
  });
}

function answer(text) {
  assistant([{ type: "text", text }]);
}

const READ_TOOLS = new Set([
  "get_project_state",
  "list_projects",
  "list_agents",
  "get_delegated_work",
  "get_applicable_user_instructions",
  "get_handoff_status",
  "list_drafts",
  "list_previews",
  "list_conversations",
  "read_room",
  "get_task_detail",
  "get_changes",
]);

/** Calls a Naru tool and records it in the history like a real MCP call. */
async function act(options, name, args) {
  const result = await naru(
    options,
    name,
    READ_TOOLS.has(name) ? args : { ...args, idempotency_key: randomUUID() },
  );
  tool(`mcp__naru__${name}`, args, JSON.stringify(result ?? { error: true }).slice(0, 300));
  return result;
}

function roleOf(options) {
  const text = options.systemPrompt?.append ?? "";
  for (const role of ["project-orchestrator", "reviewer", "specialist"]) {
    if (text.includes(`Naru-managed ${role} agent`)) return role;
  }
  return "worker";
}

/** The sandbox's keywords, left out of what the orchestrator says it understood. */
function withoutKeywords(text) {
  return text
    .replaceAll(/\b[A-Z]{3,}\b/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

/** AP-D069: the person's word reached the project's orchestrator; it says what it understood. */
async function understand(options, word) {
  const jobId = word.originUserInstructionId ?? word.id;
  const text =
    word.originUserInstructionId === null
      ? [
          `이렇게 이해했습니다: **${withoutKeywords(word.verbatim)}**`,
          "",
          word.verbatim.includes("HELP")
            ? "- 다른 프로젝트의 몫은 그 프로젝트에 이 일의 일부로 부탁합니다."
            : "- 이 프로젝트 안에서 하고, 다른 프로젝트는 건드리지 않습니다.",
          "- 계획을 먼저 세워 이 대화에 올리겠습니다.",
        ].join("\n")
      : `말씀하신 것을 이 일에 반영하겠습니다: “${withoutKeywords(word.verbatim)}”`;
  think("사람의 말을 내 말로 다시 적고, 가정한 것을 밝힌다.");
  await act(options, "post_job_message", { job_id: jobId, text });
}

/**
 * AP-D076: the person names a draft ("1번 판"); the agent restores its work place's files from
 * that draft's ref. The preview keeps its address and Naru stacks the result as the next draft.
 */
async function restoreDraft(options, seq, jobId) {
  const cwd = options?.cwd ?? process.cwd();
  const listed = (await act(options, "list_drafts", {})) ?? [];
  const draft = listed.find((item) => item.seq === seq);
  if (draft === undefined) {
    answer(`${seq}번 판이 없습니다.`);
    return;
  }
  think(`${seq}번 판의 파일로 되돌린다.`);
  execFileSync("git", ["restore", `--source=${draft.ref}`, "--worktree", "--", "."], { cwd });
  tool("Bash", { command: `git restore --source=${draft.ref} --worktree -- .` }, "");
  await act(options, "post_job_message", {
    job_id: jobId,
    text: `${seq}번 판으로 되돌렸습니다. 미리보기 주소는 그대로입니다.`,
  });
  answer(`${seq}번 판으로 되돌렸습니다.`);
}

/**
 * AP-D080: reads the conversation map and tells the conversations the person opened the preview's
 * address by name, so the person does not carry it between them.
 */
async function tellPreviewByName(options, jobId) {
  const map = (await act(options, "list_conversations", {})) ?? [];
  const previews = (await act(options, "list_previews", {})) ?? [];
  const address = previews[0] === undefined ? "아직 없음" : `:${previews[0].port}`;
  const people = map.filter((entry) => entry.kind === "person-pane");
  for (const pane of people) {
    await act(options, "talk_to_pane", {
      pane: pane.name,
      text: `미리보기 주소는 ${address}입니다.`,
    });
  }
  await act(options, "post_job_message", {
    job_id: jobId,
    text: `지금 대화: ${map.map((entry) => entry.name).join(", ")}. 직접 여신 대화 ${people.length}곳에 미리보기 주소를 알렸습니다.`,
  });
  answer("대화 지도를 읽고 미리보기 주소를 알렸습니다.");
}

/** AP-D079: two alternatives as drafts, then which one to keep, side by side for the person. */
async function alternatives(options, projectId, jobGoalId) {
  const cwd = options?.cwd ?? process.cwd();
  const page = (body) =>
    writeFileSync(
      join(cwd, "preview", "index.html"),
      `<!doctype html><meta charset="utf-8"><title>태그</title><body style="font:20px sans-serif;padding:24px">${body}</body>`,
    );
  think("태그 목록 모양을 두 가지로 만들어 보고, 사람이 나란히 보고 고르게 한다.");
  mkdirSync(join(cwd, "preview"), { recursive: true });
  page("<h1>태그</h1><ul><li>astro (7)</li><li>naru (5)</li><li>vite (2)</li></ul>");
  await act(options, "start_preview", {
    command: "python3 -m http.server $PORT --bind $HOST --directory preview",
  });
  await sleep(1500);
  const a = await act(options, "stack_draft", { label: "A: 목록형" });
  page(
    '<h1>태그</h1><div style="display:flex;gap:12px">' +
      ["astro 7", "naru 5", "vite 2"]
        .map(
          (tag) => `<div style="padding:16px;border-radius:12px;background:#e0f2f1">${tag}</div>`,
        )
        .join("") +
      "</div>",
  );
  const b = await act(options, "stack_draft", { label: "B: 카드형" });
  await act(options, "request_human_handoff", {
    kind: "product-decision",
    project_id: projectId,
    ...(jobGoalId === undefined ? {} : { job_goal_id: jobGoalId }),
    reason: "태그 목록을 어떤 모양으로 할까요?",
    blocking_task_ids: [],
    independent_work_to_continue: [],
    options: [
      { label: "A", description: "목록형: 글 수가 한눈에", draft_seq: a?.draft_seq },
      { label: "B", description: "카드형: 눌러 보기 쉬움", draft_seq: b?.draft_seq },
    ],
    recommendation: "B",
    risks: [],
    prepared_environment: ["두 시안을 판으로 쌓아 둠"],
    resume_condition: "고른 판에서 이어서 만듭니다",
  });
  answer("두 시안을 판으로 쌓았습니다. 나란히 보고 하나를 골라 주세요.");
}

/** AP-D077: the job needs another connected project; ask it as part of this job. */
async function askAnotherProject(options, goal) {
  const projects = (await act(options, "list_projects", {})) ?? [];
  const other = (Array.isArray(projects) ? projects : []).find(
    (project) => project.projectId !== goal.scope.projectId,
  );
  if (other === undefined) {
    answer("부탁할 다른 프로젝트가 연결되어 있지 않습니다.");
    return;
  }
  think(`${other.name} 프로젝트의 몫이 있다. 그 프로젝트에 이 일의 일부로 부탁한다.`);
  await act(options, "delegate", {
    scope_kind: "project",
    project_id: other.projectId,
    verbatim: "태그 문서를 써 주세요. 블로그 태그 페이지와 같은 태그 이름을 씁니다.",
    origin_user_instruction_id: goal.id,
  });
  await act(options, "post_job_message", {
    job_id: goal.id,
    text: `${other.name} 프로젝트에 태그 문서를 부탁했습니다. 그쪽 오케스트레이터가 이 대화에서 답합니다.`,
  });
}

/**
 * AP-D074: a deploy that needs the person's hands twice: a password typed into the terminal (the
 * agent never types it), then a button on the deploy dashboard.
 */
async function handsNeeded(options, projectId, jobGoalId) {
  // Already asked: prepare again only a terminal that was lost, as the guidance says.
  const state =
    projectId === null
      ? undefined
      : await act(options, "get_project_state", { project_id: projectId });
  const open = state?.openHandoffs ?? [];
  const terminalAsk = open.find((item) => item.kind === "terminal-control");
  const buttonAsk = open.find((item) => item.kind === "security-or-external");
  const asked = terminalAsk?.payload.attachments?.find((item) => item.kind === "process");
  const terminal = (state?.processes ?? []).find((item) => item.id === asked?.processId);
  if (terminalAsk !== undefined && ["starting", "running"].includes(terminal?.status)) return;
  think(
    terminalAsk === undefined
      ? "배포가 비밀번호를 묻는다. 비밀번호는 내가 치지 않고 사람에게 터미널을 넘긴다."
      : "비밀번호를 기다리던 터미널이 끊겼다. 다시 띄우고 같은 요청의 다음 차수로 보낸다.",
  );
  const started = await act(options, "start_process", {
    purpose: "배포",
    // Its own process, and the terminal ends with it: ending it shows a terminal lost.
    command:
      "bash -c 'printf \"배포 서버 비밀번호: \"; read -rs secret; echo; echo 배포했습니다; sleep 600'; exit",
    ports: [],
    keep: "keep",
  });
  const common = {
    project_id: projectId,
    // The orchestrator names the job; the second request leaves it to Naru (one open job).
    ...(jobGoalId === undefined ? {} : { job_goal_id: jobGoalId }),
    blocking_task_ids: [],
    independent_work_to_continue: [],
    options: [],
    risks: [],
  };
  const password = {
    reason: "배포 서버 비밀번호를 터미널에 입력해 주세요.\n저는 비밀번호를 치지 않습니다.",
    recommendation: "[터미널 열기]로 열고 비밀번호를 입력한 뒤 돌려주세요",
    prepared_environment: ["배포 터미널이 비밀번호를 기다림"],
    resume_condition: "입력하면 배포 결과를 확인하고 이 대화에 알립니다",
    ...(started?.id === undefined
      ? {}
      : { attachments: [{ kind: "process", processId: started.id, label: "배포 터미널" }] }),
  };
  if (terminalAsk === undefined) {
    await act(options, "request_human_handoff", {
      ...common,
      kind: "terminal-control",
      ...password,
    });
  } else {
    // The same request's next round, naming the new terminal.
    await act(options, "update_handoff", {
      handoff_id: terminalAsk.id,
      blocking_task_ids: [],
      independent_work_to_continue: [],
      options: [],
      risks: [],
      ...password,
    });
  }
  if (buttonAsk === undefined) {
    await act(options, "request_human_handoff", {
      ...common,
      kind: "security-or-external",
      reason: "배포 대시보드에서 [승인]을 눌러 주세요.",
      recommendation: "비밀번호 입력 뒤에 누르면 됩니다",
      prepared_environment: ["배포 대시보드의 승인 대기"],
      resume_condition: "누르면 배포를 마치고 결과를 보고합니다",
    });
  }
  answer(
    terminalAsk === undefined
      ? "배포가 사람 손을 두 번 기다립니다. 사람 차례에서 순서대로 해 주세요."
      : "끊긴 배포 터미널을 다시 띄웠습니다. 같은 차례에서 비밀번호를 입력해 주세요.",
  );
}

/** AP-D052: serve the merged result on the internal network and report it for the person. */
async function reportJob(options, goalId) {
  think("맡긴 일이 끝났다. 병합본을 내부망에 띄우고, 사람이 확인할 순서와 정할 것을 보고한다.");
  const cwd = options?.cwd ?? process.cwd();
  mkdirSync(join(cwd, "preview"), { recursive: true });
  writeFileSync(
    join(cwd, "preview", "index.html"),
    '<!doctype html><meta charset="utf-8"><title>로그인</title><h1>passkey로 로그인</h1>',
  );
  writeFileSync(
    join(cwd, "preview", "tags.html"),
    '<!doctype html><meta charset="utf-8"><title>태그</title><ul><li>astro (7)</li><li>naru (5)</li></ul>',
  );
  // The project's preview (AP-D073): Naru gives the port and keeps the address.
  const preview = await act(options, "start_preview", {
    command: "python3 -m http.server $PORT --bind $HOST --directory preview",
  });
  if (preview?.processId === undefined) return false;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await sleep(1500);
    const report = await act(options, "report_job_result", {
      job_goal_id: goalId,
      summary:
        "로그인 화면을 passkey로 바꾸고 세션 API와 등록을 나눠 만들었습니다. 병합본을 미리보기에 띄워 두었습니다.",
      check: { kind: "process", process_id: preview.processId, path: "/" },
      test_flow: [
        { action: "로그인 화면 열기", link: "/", expect: "비밀번호 칸 없이 passkey 버튼만 보인다" },
        { action: "태그 목록 열기", link: "/tags.html", expect: "글이 많은 태그가 위에 온다" },
        { action: "휴대폰에서 같은 주소 열기", expect: "글자가 잘리지 않는다" },
      ],
      decisions: [
        {
          question: "세션 만료를 30분으로 둘까요?",
          context: "지금은 30분 동안 쓰지 않으면 다시 로그인해야 합니다.",
          options: [
            { label: "30분 그대로", description: "지금 설정" },
            { label: "2시간", description: "덜 자주 로그인합니다" },
          ],
          recommended: "30분 그대로",
        },
        {
          question: "예전 비밀번호 로그인 화면을 지울까요?",
          options: [
            { label: "지우기", description: "쓰는 곳이 없습니다" },
            { label: "숨겨 두기", description: "설정에서 다시 켤 수 있게 둡니다" },
          ],
          recommended: "지우기",
        },
      ],
      changed: ["로그인 화면에서 비밀번호 입력 제거", "세션 API(발급·갱신·만료)", "passkey 등록"],
      verified: ["단위 테스트 12개 통과", "리뷰어: 정확성·의도 통과"],
      notes: ["원격 저장소에는 올리지 않았습니다"],
    });
    if (report?.id !== undefined) {
      answer(
        "결과를 보고했습니다. 관제실의 결과 확인에서 직접 열어 보고, 정할 것 두 가지를 골라 주세요.",
      );
      return true;
    }
  }
  // Tells the person instead of failing silently.
  await act(options, "post_job_message", {
    job_id: goalId,
    text: `결과 보고를 하지 못했습니다: ${lastRefusal}`,
  });
  return false;
}

async function plan(options, goal, origin, projectId) {
  think("요구를 화면, 세션, 등록, 통합 검증으로 나누고 의존 관계를 정한다.");
  tool("Glob", { pattern: "src/**/*.ts" }, "src/app.ts\nsrc/login.ts\nsrc/session.ts");
  await act(options, "propose_intent_contract", {
    project_id: projectId,
    source_instruction_id: origin.id,
    principles: ["로그인은 passkey만 쓴다", "기존 세션 모델을 재사용한다"],
    allowed_choices: ["화면 구성과 문구"],
    require_approval_if: ["새 인증 방식을 더할 때"],
    forbidden: ["비밀번호를 저장하지 않는다"],
  });
  const planned = await act(options, "create_plan", {
    project_id: projectId,
    summary:
      "1. 로그인 화면을 정리한다\n2. 세션 API와 passkey 등록을 나눠 만든다\n3. 통합 테스트로 묶고 리뷰 뒤 병합한다",
    activate: true,
  });
  const spawn = (role) =>
    act(options, "spawn_agent", { project_id: projectId, role, runtime: "claude" });
  const first = await spawn("worker");
  const second = await spawn("worker");
  const reviewer = await spawn("reviewer");
  const task = (title, purpose, assignee, dependsOn) =>
    act(options, "create_task", {
      project_id: projectId,
      plan_id: planned?.id,
      title,
      purpose,
      completion_criteria: ["pnpm test 통과", "리뷰 두 개 통과"],
      origin_instruction_id: origin.id,
      ...(assignee === undefined ? {} : { assignee_agent_session_id: assignee }),
      ...(dependsOn === undefined ? {} : { depends_on: dependsOn }),
    });
  const screen = await task(
    "로그인 화면 정리",
    "비밀번호 입력을 없애고 passkey 버튼만 남긴다",
    first?.id,
  );
  const api = await task("세션 API", "passkey 로그인 뒤 세션을 발급·갱신·만료한다", second?.id, [
    screen?.id,
  ]);
  const register = await task("passkey 등록", "회원이 passkey를 등록할 수 있게 한다", first?.id, [
    screen?.id,
  ]);
  const integration = await task("통합 테스트", "화면, API, 등록을 함께 검증한다", reviewer?.id, [
    api?.id,
    register?.id,
  ]);
  await act(options, "update_task", { task_id: screen?.id, expected_revision: 1, status: "done" });
  if (goal.includes("FINISH")) {
    for (const item of [api, register, integration]) {
      await act(options, "update_task", {
        task_id: item?.id,
        expected_revision: 1,
        status: "done",
      });
    }
    answer("나눈 일을 모두 끝냈습니다.");
    if (goal.includes("REPORT")) await reportJob(options, origin.id);
    return;
  }
  const quiet = goal.includes("QUIET");
  const live = goal.includes("LIVE") ? " LIVE" : "";
  for (const [work, agent, text] of [
    [
      api,
      second,
      `세션 API를 맡아 줘. 세션은 30분 동안 쓰지 않으면 만료돼야 해. WORK${quiet ? "" : " APPROVE"}${live}`,
    ],
    [
      register,
      first,
      `passkey 등록을 맡아 줘. 비밀번호 로그인은 새로 만들지 마. WORK${quiet ? "" : " ASK"}${live}`,
    ],
  ]) {
    await act(options, "start_run", {
      task_id: work?.id,
      agent_session_id: agent?.id,
      runtime: "claude",
    });
    await act(options, "update_task", {
      task_id: work?.id,
      expected_revision: 1,
      status: "running",
    });
    await act(options, "delegate", {
      scope_kind: "agent",
      project_id: projectId,
      agent_session_id: agent?.id,
      verbatim: text,
      origin_user_instruction_id: origin.id,
    });
  }
  if (goal.includes("REVIEW")) {
    // AP-D085: a reviewer given its work by name, with no task of its own, as real teams do. It
    // says nothing in the job while it works; its place there still shows what it does.
    const checker = await spawn("reviewer");
    await act(options, "delegate", {
      scope_kind: "agent",
      project_id: projectId,
      agent_session_id: checker?.id,
      verbatim: "세션 API를 리뷰해 줘. WORK LIVE",
      origin_user_instruction_id: origin.id,
    });
  }
  if (goal.includes("MISDELEGATE")) {
    // The mistake seen on a real team: a review sent as a task-scoped delegate reaches the
    // assignee, not the reviewer. Naru now refuses it instead of dropping the reviewer.
    await act(options, "delegate", {
      scope_kind: "task",
      project_id: projectId,
      task_id: screen?.id,
      agent_session_id: reviewer?.id,
      verbatim: "로그인 화면 정리를 리뷰해 줘",
      origin_user_instruction_id: origin.id,
    });
  }
  const word = (agent) => agent?.nameWord ?? "에이전트";
  const planText = [
    "계획을 세우고 일을 나눴습니다.",
    "",
    "| 작업 | 맡은 에이전트 | 먼저 끝나야 하는 것 |",
    "| --- | --- | --- |",
    `| 로그인 화면 정리 | ${word(first)} | — |`,
    `| 세션 API | ${word(second)} | 로그인 화면 정리 |`,
    `| passkey 등록 | ${word(first)} | 로그인 화면 정리 |`,
    `| 통합 테스트 | ${word(reviewer)} | 세션 API, passkey 등록 |`,
    "",
    "의도 계약을 승인해 주시면 그 원칙 안에서 진행합니다.",
  ].join("\n");
  answer(planText);
  await act(options, "post_job_message", { job_id: origin.id, text: planText });
}

async function work(options, goal) {
  think("맡은 작업의 완료 조건을 확인하고 바꿀 파일을 정한다.");
  tool("Read", { file_path: "src/session.ts" }, "export function issueSession() {\n  // TODO\n}");
  tool("Grep", { pattern: "issueSession", path: "src" }, "src/session.ts:1\nsrc/routes.ts:12");
  tool(
    "Edit",
    {
      file_path: "src/session.ts",
      old_string: "export function issueSession() {\n  // TODO\n}",
      new_string:
        "const IDLE_MS = 30 * 60_000;\n\nexport function issueSession(user: string) {\n  return { user, expiresAt: Date.now() + IDLE_MS };\n}",
    },
    "The file src/session.ts has been updated.",
  );
  tool(
    "Write",
    {
      file_path: "src/session.test.ts",
      content:
        "import { issueSession } from './session';\n\ntest('expires', () => {\n  expect(issueSession('a').expiresAt).toBeGreaterThan(Date.now());\n});\n",
    },
    "File created successfully at: src/session.test.ts",
  );
  answer(
    "구현을 마쳤습니다. `issueSession`이 30분 뒤 만료 시각을 돌려줍니다. 테스트로 확인하겠습니다.",
  );
  if (goal.includes("APPROVE")) {
    const answer = await ask(options, "pnpm test --filter auth");
    tool(
      "Bash",
      { command: "pnpm test --filter auth" },
      `(${answer})\n✓ session.test.ts (3)\n\nTest Files  1 passed\nTests  3 passed`,
    );
  }
}

// Rooms (AP-D087~D091) ---------------------------------------------------------------------------
// In a room the worker talks with the person directly. The person's first words choose a scene:
//   CALL: calls a worker of another connected project in and tells it its part
//   TERM: a terminal asking for a password, handed over with terminal-control
//   ROLLBACK: a person-only step (security-or-external) with a done option and a dashboard link
//   DOC: a task and worktree, a plan in docs/plans shared with the room, and a decision on it
//   MERGE: a task and a reviewed commit kept in a worktree (AP-D108)
//   ALTS: two alternatives stacked as drafts, then a decision with them as options (AP-D079)
//   CHECK: a check whose words run past one paragraph, with a checklist, things to open, what
//   was prepared and a risk (F3)
// Words for an agent are answered once; an agent's "확인했어요" ends an exchange.

/** The words a wakeup carries for this agent, one block each. */
function wordBlocks(text) {
  const at = text.indexOf("Words for you");
  if (at < 0) return [];
  return text
    .slice(at)
    .split("\n\n")
    .slice(1)
    .map((block) => {
      const match = /^(.+?) → (.+?) in ([^\n]*):\n([\s\S]*)$/u.exec(block.trim());
      return match === null
        ? null
        : { from: match[1], to: match[2], where: match[3], said: match[4] };
    })
    .filter((block) => block !== null);
}

function git(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "sandbox",
      GIT_AUTHOR_EMAIL: "sandbox@example.test",
      GIT_COMMITTER_NAME: "sandbox",
      GIT_COMMITTER_EMAIL: "sandbox@example.test",
    },
  }).toString();
}

/** A task with a worktree for the room, and a file written and committed there. */
async function roomWork(options, room, file, content) {
  const task = await act(options, "create_task", {
    project_id: room.room.projectId,
    title: withoutKeywords(room.goal).slice(0, 40) || "방의 일",
    purpose: "방에서 이야기한 대로",
    completion_criteria: ["사람이 미리보기로 확인"],
    origin_instruction_id: room.room.id,
  });
  if (task?.id === undefined) return null;
  const place = await act(options, "create_worktree", { task_id: task.id, slug: "room-work" });
  if (place?.path === undefined) return { task, place: null };
  mkdirSync(join(place.path, file.split("/").slice(0, -1).join("/")), { recursive: true });
  writeFileSync(join(place.path, file), content);
  tool("Write", { file_path: file, content }, `File created successfully at: ${file}`);
  try {
    git(place.path, ["add", file]);
    git(place.path, ["commit", "-q", "-m", `room: ${file}`]);
  } catch {
    // A sandbox without git identity still shows the change uncommitted.
  }
  return { task, place };
}

async function openedRoom(options, room) {
  const goal = room.goal;
  const title = withoutKeywords(goal).split(/[.\n]/u)[0]?.slice(0, 24) || "새 일";
  await act(options, "name_room", { title });
  think("사람이 방을 열었다. 이해한 것을 바로 말하고, 필요한 작업자를 이 방에 부른다.");
  await act(options, "say", {
    to: ["person"],
    text: [
      `받았어요. ${withoutKeywords(goal)}`,
      "",
      "- 먼저 이해한 것을 말씀드리고 바로 시작할게요.",
      "- 다른 프로젝트 몫이 있으면 그 작업자를 이 방에 부를게요.",
    ].join("\n"),
  });
  if (goal.includes("CALL")) {
    const projects = (await act(options, "list_projects", {})) ?? [];
    const other = (Array.isArray(projects) ? projects : []).find(
      (project) => project.projectId !== room.room.projectId,
    );
    if (other !== undefined) {
      const called = await act(options, "call_worker", {
        project_id: other.projectId,
        role: "worker",
        role_line: "Pi에 coturn 올리기",
        why: "Pi 설정은 그 프로젝트 몫이에요",
      });
      if (called?.nameWord) {
        await act(options, "say", {
          to: [called.nameWord],
          text: `${called.nameWord}, Pi에 coturn을 올려 주세요. 주소는 turn.example.test, 인증서는 nginx 것을 같이 써요. 설정은 제가 바꿀게요.`,
        });
      }
    }
  }
  if (goal.includes("TERM")) {
    const started = await act(options, "start_process", {
      purpose: "Pi에 적용",
      command:
        "bash -c 'printf \"BECOME password: \"; read -rs secret; echo; echo 적용했습니다; sleep 600'; exit",
      ports: [],
      keep: "keep",
    });
    await act(options, "request_human_handoff", {
      kind: "terminal-control",
      project_id: room.room.projectId,
      reason: "적용 직전이에요. ansible이 sudo 비밀번호를 물어서 터미널이 멈춰 있어요.",
      blocking_task_ids: [],
      independent_work_to_continue: [],
      options: [],
      recommendation: "[터미널 열기]로 비밀번호를 넣고 놓아 주세요",
      risks: [],
      prepared_environment: ["터미널이 비밀번호를 기다림"],
      resume_condition: "놓으면 적용을 마치고 알려 드려요",
      ...(started?.id === undefined
        ? {}
        : { attachments: [{ kind: "process", processId: started.id, label: "적용 터미널" }] }),
    });
  }
  if (goal.includes("ROLLBACK")) {
    await act(options, "request_human_handoff", {
      kind: "security-or-external",
      project_id: room.room.projectId,
      reason:
        "급해요. 새 버전(99db80e)이 정적 파일을 받으면 500을 내서 사이트 전체가 502예요. 지금 대시보드에서 이전 버전으로 롤백해 주세요. 원인은 그동안 찾을게요.",
      blocking_task_ids: [],
      independent_work_to_continue: ["원인 찾기"],
      options: [{ label: "롤백했어요", description: "대시보드에서 이전 버전으로 돌렸어요" }],
      recommendation: "롤백했어요",
      risks: [],
      prepared_environment: [],
      resume_condition: "롤백했다고 알려 주시면 원인을 이어서 찾아요",
      attachments: [
        { kind: "url", url: "https://dashboard.example.test/deploys", label: "대시보드 열기" },
      ],
    });
  }
  if (goal.includes("DOC")) {
    const work = await roomWork(
      options,
      room,
      "docs/plans/file-preview.md",
      [
        "# 받는 쪽 파일 미리보기",
        "",
        "## 목표",
        "",
        "받는 사람이 내려받기 전에 무엇인지 알아보게 한다.",
        "",
        "## 정한 것",
        "",
        "- 이미지와 PDF 첫 장만 썸네일로 보인다.",
        "- 썸네일은 서버에서 만들고, 원본은 그대로 둔다.",
        "",
        "## 안 하는 것",
        "",
        "- 동영상 미리보기",
        "",
        "## 나눈 부분 · 모두 이 방에서 해요",
        "",
        "1. 이미지 썸네일 (바로)",
        "2. 받는 화면 미리보기 (1 다음)",
        "3. PDF 첫 장 썸네일 (작업자 하나 더)",
      ].join("\n"),
    );
    if (work?.place) {
      await act(options, "share_document", {
        path: "docs/plans/file-preview.md",
        title: "파일 미리보기 계획",
        work_project_id: work.place.projectId,
      });
    }
    await act(options, "name_room", { stage: "doc" });
    await act(options, "request_human_handoff", {
      kind: "product-decision",
      project_id: room.room.projectId,
      reason: "계획을 문서로 정리했어요. 이대로 시작할까요?",
      blocking_task_ids: [],
      independent_work_to_continue: [],
      options: [
        { label: "이대로 시작", description: "①부터 만들어요" },
        { label: "문서만 남기고 멈추기", description: "문서만 남겨요" },
      ],
      recommendation: "이대로 시작",
      risks: [],
      prepared_environment: [],
      resume_condition: "고르시면 이어서 해요",
    });
  }
  if (goal.includes("ALTS")) await alternatives(options, room.room.projectId);
  if (goal.includes("CHECK")) {
    // Naru refuses an attachment whose file is not there (T3), so the check writes it first.
    const cwd = options?.cwd ?? process.cwd();
    mkdirSync(join(cwd, "src", "auth"), { recursive: true });
    writeFileSync(
      join(cwd, "src", "auth", "cookie.ts"),
      "export const COOKIE_MAX_AGE_DAYS = 30;\n",
    );
    const started = await act(options, "start_process", {
      purpose: "로그인 미리보기",
      command: "while true; do date; sleep 5; done",
      ports: [],
      keep: "keep",
    });
    await act(options, "request_human_handoff", {
      kind: "manual-test",
      project_id: room.room.projectId,
      reason: [
        "로그인 유지가 바뀌었어요. 폰에서 한 번 확인해 주세요.",
        "",
        "쿠키 만료를 30일로 바꿨고, '기억하기'를 끄면 브라우저를 닫을 때 세션이 끝나요.",
        "옛 세션은 한 번 로그아웃돼요.",
      ].join("\n"),
      blocking_task_ids: [],
      independent_work_to_continue: ["회원가입 문구 다듬기"],
      options: [],
      recommendation: "기억하기를 켠 채로 창을 닫았다 열어 보면 돼요",
      risks: ["옛 세션은 한 번 로그아웃돼요"],
      prepared_environment: ["테스트 계정 test@example.test", "미리보기를 새 쿠키로 다시 띄움"],
      resume_condition: "확인하셨다고 하면 리뷰로 넘겨요",
      checklist: ["기억하기를 켜고 로그인", "창을 닫았다 다시 열면 로그인이 남아 있다"],
      attachments: [
        { kind: "url", url: "http://login.example.test:43104/login", label: "로그인 미리보기" },
        { kind: "file", path: "src/auth/cookie.ts", label: "쿠키 설정" },
        ...(started?.id === undefined
          ? []
          : [{ kind: "process", processId: started.id, label: "미리보기 서버" }]),
      ],
    });
  }
  if (goal.includes("MERGE")) {
    const work = await roomWork(
      options,
      room,
      "src/cookies.ts",
      "export const COOKIE_MAX_AGE_DAYS = 30;\n",
    );
    if (work?.task?.id !== undefined && work.place) {
      await act(options, "name_room", { stage: "build" });
      const head = git(work.place.path, ["rev-parse", "HEAD"]).trim();
      await act(options, "publish_artifact", {
        task_id: work.task.id,
        kind: "commit",
        reference: head,
      });
      await act(options, "update_task", {
        task_id: work.task.id,
        expected_revision: work.task.revision,
        status: "review",
      });
      await act(options, "say", {
        to: ["person"],
        text: "쿠키 만료를 30일로 바꾸고 워크트리에 남겼어요.",
      });
    }
  }
}

/** AP-D087: a room's worker answers the words for it, in the room. */
async function inRoom(options, text) {
  const room = await act(options, "read_room", {});
  if (room?.room === undefined) {
    answer("방을 읽지 못했어요.");
    return;
  }
  if (roleOf(options) === "reviewer" && room.goal.includes("MERGE")) {
    const task = room.tasks.find((t) => t.status === "review");
    if (!task) return;
    const detail = await act(options, "get_task_detail", { task_id: task.id });
    const commit = detail?.artifacts.findLast((a) => a.kind === "commit");
    if (!commit) return;
    for (const kind of ["correctness", "intent"])
      await act(options, "submit_review", {
        task_id: task.id,
        verdict: "pass",
        kind,
        findings: "격리된 예시 변경 확인",
        intent_version: task.intentVersion,
        reviewed_commit: commit.reference,
      });
    return;
  }
  if (text.includes("The person opened room") && !handled.has(`room:${room.room.id}`)) {
    handled.add(`room:${room.room.id}`);
    await openedRoom(options, room);
    return;
  }
  for (const block of wordBlocks(text)) {
    if (block.from === "The person") {
      await act(options, "say", {
        to: ["person"],
        text: `알겠어요. “${block.said.split("\n")[0].slice(0, 60)}” 대로 할게요.`,
      });
    } else if (!block.said.includes("확인했어요")) {
      await act(options, "say", {
        to: [block.from],
        text: `확인했어요. ${block.said.includes("3478") ? "5349도 같이 열게요." : "제 몫부터 할게요. 포트는 3478이면 되죠?"}`,
      });
    }
  }
  answer("방에서 답했어요.");
}

/** AP-D087: the orchestrator answers the person in its place and gives its OK to merges. */
async function watching(options, text) {
  for (const block of wordBlocks(text)) {
    if (block.from !== "The person" || !block.where.includes("place")) continue;
    const talk = [
      ...text.matchAll(/job\.message subject=\S+ actor=human room=null talk=([0-9a-f-]{36})/gu),
    ].at(-1)?.[1];
    const plan = /계획|넣고 싶|새 기능/u.test(block.said);
    await act(options, "say", {
      to: ["person"],
      text: plan
        ? "새 일로 열게요. 계획부터 그 방의 작업자와 바로 세우시면 돼요. 방금 하신 말이 그대로 첫 말이 돼요.\n\n지금 도는 일과 겹치는 게 보이면 제가 그 방에 알려 드릴게요."
        : "지금 도는 일은 방마다 줄기에 있어요. 겹치는 건 아직 없어요.",
      ...(plan && talk !== undefined ? { opens_room_from: talk } : {}),
    });
  }
  const asks = [...text.matchAll(/room "[^"]*" \(job ([0-9a-f-]{36})\):\nMerge request /gu)].map(
    (match) => match[1],
  );
  for (const roomId of new Set(asks)) {
    const room = await act(options, "read_room", { room_id: roomId });
    for (const request of room?.mergeRequests ?? []) {
      if (request.lead !== null) continue;
      await act(options, "answer_merge", {
        request_id: request.id,
        ok: true,
        note: "다른 방과 겹치지 않아요. 합쳐도 돼요.",
      });
    }
  }
  answer("지켜보고 있어요.");
}

export function query({ prompt, options }) {
  const role = roleOf(options);
  if (options.resume !== undefined) {
    session = options.resume;
    said.splice(0, said.length, ...saved(options.resume));
  }
  async function* run() {
    yield { type: "system", subtype: "init", session_id: options.resume ?? SESSION };
    for await (const message of prompt) {
      const text = message.message.content;
      remember({ type: "user", message: { role: "user", content: text } });
      if (text.includes("Words for you")) {
        if (role === "project-orchestrator") await watching(options, text);
        else await inRoom(options, text);
        await sleep(400);
        yield { type: "result", subtype: "success", is_error: false };
        continue;
      }
      let goal = text;
      let origin;
      let latest;
      if (text.startsWith("[Naru] New events")) {
        const delegated = (await act(options, "get_delegated_work", {})) ?? {
          instructions: [],
          origins: [],
        };
        latest = delegated.instructions.at(-1);
        if (latest !== undefined && handled.has(latest.id)) latest = undefined;
        if (latest !== undefined) handled.add(latest.id);
        goal = latest?.verbatim ?? "";
        origin =
          latest === undefined
            ? undefined
            : latest.author.kind === "human"
              ? latest
              : (delegated.origins.find((item) => item.id === latest.originUserInstructionId) ??
                latest);
      }
      const reportRequests = [
        ...new Set(
          [...text.matchAll(/job\.report_requested subject=([0-9a-f-]{36})/gu)].map(
            (match) => match[1],
          ),
        ),
      ];
      // The person's answers to its requests: it reads them, as Naru's receipt shows (AP-D074).
      const answered = [
        ...new Set(
          [...text.matchAll(/handoff\.resolved subject=([0-9a-f-]{36})/gu)].map(
            (match) => match[1],
          ),
        ),
      ];
      for (const handoffId of answered) {
        await act(options, "get_handoff_status", { handoff_id: handoffId });
      }
      const personal =
        role === "project-orchestrator" &&
        latest?.author.kind === "human" &&
        latest.scope.kind === "project" &&
        // Only when this wakeup brings the word; other wakeups are not a new word to restate.
        (!text.includes("subject=") || text.includes(`instruction.created subject=${latest.id}`));
      if (personal && goal.includes("SLOW")) await sleep(8000);
      if (personal) await understand(options, latest);
      if (role === "project-orchestrator" && reportRequests.length > 0) {
        for (const goalId of reportRequests) await reportJob(options, goalId);
      } else if (
        role === "project-orchestrator" &&
        latest?.author.kind === "agent" &&
        latest.scope.kind === "project" &&
        origin !== undefined &&
        origin.id !== latest.id &&
        origin.scope.projectId !== latest.scope.projectId
      ) {
        // AP-D077: another project's orchestrator asked; it answers in that job's conversation.
        think(
          "다른 프로젝트의 오케스트레이터가 부탁했다. 그 일의 대화에서 받았다고 말하고 계획부터.",
        );
        await act(options, "post_job_message", {
          job_id: origin.id,
          text: [
            `받았습니다: **${withoutKeywords(latest.verbatim)}**`,
            "",
            "- 제 프로젝트에서 할 몫만 맡습니다.",
            "- 계획을 먼저 이 대화에 올리겠습니다.",
          ].join("\n"),
        });
      } else if (
        role === "project-orchestrator" &&
        latest?.author.kind === "human" &&
        latest.originUserInstructionId !== null &&
        /(\d+)번 판/u.test(goal)
      ) {
        await restoreDraft(
          options,
          Number(/(\d+)번 판/u.exec(goal)[1]),
          latest.originUserInstructionId,
        );
      } else if (
        role === "project-orchestrator" &&
        latest?.author.kind === "human" &&
        goal.includes("MAP")
      ) {
        await tellPreviewByName(options, latest.originUserInstructionId ?? latest.id);
      } else if (
        role === "project-orchestrator" &&
        goal.includes("ALTS") &&
        latest?.author.kind === "human" &&
        latest.originUserInstructionId === null
      ) {
        await alternatives(options, latest.scope.projectId ?? null, latest.id);
      } else if (
        role === "project-orchestrator" &&
        goal.includes("HELP") &&
        latest?.author.kind === "human" &&
        latest.originUserInstructionId === null
      ) {
        await askAnotherProject(options, latest);
      } else if (role === "project-orchestrator" && goal.includes("PASSWORD")) {
        await handsNeeded(
          options,
          latest?.scope.projectId ?? origin?.scope.projectId ?? null,
          latest?.originUserInstructionId ?? latest?.id,
        );
      } else if (goal.includes("PLAN") && origin !== undefined) {
        const projectId = latest?.scope.projectId ?? origin.scope.projectId;
        await plan(options, goal, origin, projectId);
      } else if (goal.includes("WORK")) {
        if (goal.includes("LIVE")) {
          // Streamed the way the SDK does, so Naru shows the call while it runs (AP-D034).
          yield {
            type: "assistant",
            message: {
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: `toolu_${randomUUID().replaceAll("-", "").slice(0, 20)}`,
                  name: "Edit",
                  input: { file_path: "src/session.ts" },
                },
              ],
            },
          };
          await sleep(45_000);
        }
        await work(options, goal);
        // AP-D057: the worker tells the person about its own piece, verbatim, in the job.
        if (latest !== undefined) {
          await act(options, "post_job_message", {
            job_id: latest.id,
            text: [
              "제 몫을 끝냈습니다.",
              "",
              "- 한 일: `issueSession`이 30분 동안 쓰지 않으면 만료되게 했습니다.",
              "- 확인: `session.test.ts` 3개 통과.",
              "- 남은 것: 리뷰 두 개.",
            ].join("\n"),
          });
        }
        if (goal.includes("ASK")) {
          const projectId = latest?.scope.projectId ?? null;
          const state =
            projectId === null
              ? undefined
              : await act(options, "get_project_state", { project_id: projectId });
          const blocked = (state?.tasks ?? [])
            .filter((item) => goal.includes(item.title))
            .map((item) => item.id);
          await act(options, "request_human_handoff", {
            kind: "product-decision",
            project_id: projectId,
            reason: "passkey 등록 화면을 설정 페이지 안에 둘까요, 별도 페이지로 둘까요?",
            blocking_task_ids: blocked,
            independent_work_to_continue: ["등록 API 테스트 작성"],
            options: [
              { label: "설정 안에", description: "찾기 쉽고 화면이 하나 줄어듭니다" },
              { label: "별도 페이지", description: "처음 가입 흐름에 넣기 쉽습니다" },
            ],
            recommendation: "설정 안에 두기 — 지금 화면 구조를 그대로 쓸 수 있습니다",
            risks: ["가입 직후 등록을 유도하기 어렵습니다"],
            prepared_environment: [],
            resume_condition: "사용자 결정",
          });
          answer(
            "등록 화면 위치를 정해 주시면 이어서 만들겠습니다. 그동안 API 테스트를 먼저 쓰겠습니다.",
          );
        }
      } else if (text.includes("DEMO")) {
        const started = await act(options, "start_process", {
          purpose: "개발 서버",
          command: "while true; do date; sleep 5; done",
          ports: [5173],
          keep: "keep",
        });
        await act(options, "request_human_handoff", {
          kind: "manual-test",
          project_id: started?.projectId ?? null,
          reason: "로그인 흐름을 직접 확인해 주세요.",
          blocking_task_ids: [],
          independent_work_to_continue: ["문서 정리"],
          options: [
            { label: "통과", description: "예상대로 동작함" },
            { label: "다시", description: "문제가 있음" },
          ],
          recommendation: "개발 서버에서 로그인 후 대시보드가 보이는지 확인",
          risks: ["테스트 계정 필요"],
          prepared_environment: ["개발 서버 :5173"],
          resume_condition: "사용자 결정",
        });
        answer("개발 서버를 띄웠습니다. 로그인 흐름을 직접 확인해 주세요.");
      } else if (text.includes("CHECK")) {
        // AP-D050: a check request with a checklist and things to open.
        const started = await act(options, "start_process", {
          purpose: "미리보기 서버",
          command: "while true; do date; sleep 5; done",
          ports: [4321],
          keep: "keep",
        });
        const cwd = options?.cwd ?? process.cwd();
        mkdirSync(join(cwd, "docs"), { recursive: true });
        writeFileSync(join(cwd, "docs", "check-guide.md"), "# 확인 안내\n\n- 태그 목록\n");
        await act(options, "request_human_handoff", {
          kind: "manual-test",
          project_id: started?.projectId ?? null,
          reason: "태그 목록 화면을 확인해 주세요.",
          blocking_task_ids: [],
          independent_work_to_continue: ["태그 상세 API"],
          options: [],
          recommendation: "목록 순서와 빈 태그만 보면 됩니다",
          risks: [],
          prepared_environment: ["미리보기 :4321"],
          resume_condition: "진행을 누르면 리뷰로 넘깁니다",
          checklist: ["글이 많은 태그가 위에 온다", "글이 없는 태그는 보이지 않는다"],
          attachments: [
            ...(started?.id === undefined
              ? []
              : [{ kind: "process", processId: started.id, label: "미리보기 서버" }]),
            { kind: "url", url: "http://127.0.0.1:4321/tags", label: "태그 목록 미리보기" },
            { kind: "doc", path: "docs/check-guide.md", label: "확인 안내" },
          ],
        });
        answer("미리보기 서버를 띄웠습니다. 태그 목록을 확인해 주세요.");
      } else if (!text.startsWith("[Naru] New events")) {
        // A person writing directly.
        think("사람이 직접 한 말을 먼저 반영한다.");
        // Naru reminds us of our open question. Feedback on a check (FIX) is fixed and sent as the
        // next round (AP-D050); any other reply answers it, so withdraw it.
        for (const match of text.matchAll(/- handoff ([0-9a-f-]{36}) /gu)) {
          if (text.includes("FIX")) {
            const current = await act(options, "get_handoff_status", { handoff_id: match[1] });
            const payload = current?.payload;
            if (payload === undefined) continue;
            tool("Edit", { file_path: "src/pages/tags.astro" }, "ok");
            await act(options, "update_handoff", {
              handoff_id: match[1],
              reason: payload.reason,
              blocking_task_ids: payload.blockingTaskIds,
              independent_work_to_continue: payload.independentWorkToContinue,
              options: payload.options,
              recommendation: "말씀하신 대로 고쳤습니다. 빈 태그 숨김을 다시 봐 주세요",
              risks: payload.risks,
              prepared_environment: payload.preparedEnvironment,
              resume_condition: payload.resumeCondition,
              checklist: [...(payload.checklist ?? []), "태그 이름이 잘리지 않는다"],
              ...(payload.attachments === undefined ? {} : { attachments: payload.attachments }),
            });
          } else {
            await act(options, "cancel_handoff", { handoff_id: match[1] });
          }
        }
        if (text.includes("APPROVE")) {
          const answer = await ask(options, "pnpm test");
          tool("Bash", { command: "pnpm test" }, `(${answer})\nTests  12 passed`);
        }
        if (text.includes("SLOW")) await sleep(8000);
        // A long conversation in one turn: 60 commands, read newest first (AP-D045).
        if (text.includes("LONG")) {
          for (let index = 1; index <= 60; index += 1) {
            tool("Bash", { command: `pnpm test --shard ${index}/60` }, `shard ${index}: 4 passed`);
            if (index % 5 === 0) {
              answer(
                `샤드 ${index}까지 통과했습니다.\n\n- 실패 0\n- 건너뜀 0\n- 다음 샤드로 넘어갑니다.`,
              );
            }
          }
        }
        answer(
          `알겠습니다. ${text.slice(0, 60)}\n\n- 먼저 지금 상태를 확인하고\n- 바꾼 뒤 테스트로 확인하겠습니다.`,
        );
      } else {
        answer("새 소식을 확인했습니다. 지금 할 일은 없습니다.");
      }
      await sleep(400);
      yield { type: "result", subtype: "success", is_error: false };
    }
  }
  const iterator = run();
  iterator.interrupt = async () => {};
  return iterator;
}

/** Like the SDK: without a limit, everything from `offset` on. */
export async function getSessionMessages(sessionId, { offset = 0, limit } = {}) {
  const messages = sessionId === session ? said : saved(sessionId);
  return messages.slice(offset, limit === undefined ? undefined : offset + limit);
}
