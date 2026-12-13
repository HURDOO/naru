/**
 * A scripted worker for the isolated return-to-work browser test. Only the language model
 * is replaced. Requests, snapshots, previews and wakeups use the runtime's own Naru socket.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import type * as BriefActors from "./now-sdk.js";

export interface Options {
  readonly resume?: string;
  readonly cwd: string;
  readonly mcpServers: { naru: { env: Record<string, string> } };
  readonly systemPrompt?: { append?: string };
}
type Json = Record<string, unknown>;

export function call<T = Json>(
  options: Options,
  tool: string,
  input: Json = {},
  read = false,
): Promise<T> {
  const { env } = options.mcpServers.naru;
  return new Promise((resolve, reject) => {
    const socket = createConnection(env.NARU_AGENT_SOCKET!);
    let bytes = "";
    socket.on("connect", () =>
      socket.write(
        JSON.stringify({
          version: 1,
          capability: env.NARU_AGENT_CAPABILITY,
          tool,
          arguments: read ? input : { ...input, idempotency_key: randomUUID() },
        }) + "\n",
      ),
    );
    socket.on("error", reject);
    socket.on("data", (chunk: Buffer) => {
      bytes += chunk.toString();
    });
    socket.on("end", () => {
      try {
        const reply = JSON.parse(bytes) as { ok: boolean; result: T; code?: string };
        if (!reply.ok) reject(new Error(tool + " " + (reply.code ?? "failed")));
        else resolve(reply.result);
      } catch {
        reject(new Error("Invalid fixture reply"));
      }
    });
  });
}

function graph(cwd: string, sorted: boolean) {
  const data = [
    { name: "돈가스", count: 3 },
    { name: "김치찌개", count: 6 },
    { name: "쌀국수", count: 2 },
    { name: "샐러드", count: 1 },
  ];
  if (sorted) data.sort((a, b) => b.count - a.count);
  const rows = data
    .map(
      (row) =>
        "<div><span>" +
        row.name +
        '</span><i style="width:' +
        row.count * 85 +
        'px"></i><b>' +
        (sorted ? row.count + "표" : Math.round((row.count / 12) * 100) + "%") +
        "</b></div>",
    )
    .join("");
  writeFileSync(
    join(cwd, "index.html"),
    '<!doctype html><meta charset="utf-8"><style>body{background:#17191d;color:#f6f2eb;font:42px system-ui;margin:78px}h1{font-size:62px}div{display:grid;grid-template-columns:300px 1fr auto;align-items:center;padding:24px 0}i{height:28px;border-radius:8px;background:#98b6e0}b{font-weight:500}</style><h1>오늘의 점심 · 12표</h1>' +
      rows,
  );
}

const question = {
  kind: "design-deviation",
  blocking_task_ids: [],
  independent_work_to_continue: ["득표 집계 테스트"],
  reason: "지금은 같은 브라우저에서만 중복 투표를 막아요. 기기를 바꿔도 한 표만 받도록 할까요?",
  observations: [
    { check: "같은 브라우저로 재투표", result: "차단됨", outcome: "pass" },
    { check: "같은 사람이 다른 기기로 재투표", result: "2표로 집계됨", outcome: "problem" },
  ],
  options: [
    { label: "팀 계정으로 확인", description: "한 사람당 한 표 유지" },
    { label: "브라우저당 한 표", description: "요구 범위 변경" },
  ],
  recommendation: "팀 계정으로 확인",
  risks: ["사람을 구분하려면 팀 계정으로 로그인해야 해요."],
  prepared_environment: [],
  resume_condition: "기준을 정하면 반영해요",
};
let initialized = false;
let pending: string | null = null;
let blocking: string[] = [];
let choice: string | null = null;
let graphPlace: string | null = null;
let independentId: string | null = null;

// The standalone runner loads this SDK with Node's native TypeScript support.
const briefActors = (): Promise<typeof BriefActors> =>
  import(new URL("./now-sdk.ts", import.meta.url).href);

async function react(options: Options, text: string) {
  if (
    options.systemPrompt?.append?.includes("Naru-managed reviewer agent") ||
    options.systemPrompt?.append?.includes("Naru-managed project-orchestrator agent")
  ) {
    const { reviewBrief } = await briefActors();
    await reviewBrief(call, options, text);
    return;
  }
  if (!options.systemPrompt?.append?.includes("Naru-managed worker agent")) return;
  const room = await call<{
    goal: string;
    room: { id: string; projectId: string };
    decisions: { id: string; answer: { decision: string; chosenDraftId?: string } }[];
    projectGuidance?: { text?: string };
  }>(options, "read_room", {}, true);
  const project_id = room.room.projectId;
  if (room.goal.includes("이어 읽기")) {
    if (!initialized && text.includes("The person opened room")) {
      initialized = true;
      await call(options, "name_room", { title: "거래 내역 계산", stage: "talk" });
      await call(options, "say", { to: ["person"], text: "금액을 확인할 준비가 됐어요." });
    } else if (text.includes("모든 항목 확인")) {
      for (let i = 1; i <= 517; i++)
        await call(options, "say", {
          to: ["person"],
          text: i === 517 ? "517건의 합계가 맞아요." : "순서대로 확인 중 · " + i + "번",
        });
    } else if (text.includes("추가 확인")) {
      await call(options, "say", { to: ["person"], text: "마지막 금액도 일치해요." });
    }
    return;
  }
  if (!initialized && text.includes("The person opened room")) {
    initialized = true;
    if (room.goal.includes("알림")) {
      const { openBrief } = await briefActors();
      await openBrief(call, options, room.room, room.goal);
      return;
    }
    if (!text.includes("설치 예시는 pnpm") || room.projectGuidance?.text !== "설치 예시는 pnpm") {
      await call(options, "say", { to: ["person"], text: "프로젝트 기준 전달 실패" });
      return;
    }
    const graphRoom = room.goal.includes("두 안");
    const task = await call<{ id: string }>(options, "create_task", {
      project_id,
      title: graphRoom ? "그래프" : "중복 투표 기준",
      purpose: "점심 투표",
      completion_criteria: ["판과 기준을 확인"],
      origin_instruction_id: room.room.id,
    });
    if (graphRoom) {
      const place = await call<{ path: string }>(options, "create_worktree", {
        task_id: task.id,
        slug: "graph",
      });
      await call(options, "name_room", { title: "결과 그래프" });
      graphPlace = place.path;
      graph(place.path, true);
      await call(options, "start_preview", {
        command: `node -e 'require("node:http").createServer((q,s)=>{if(q.method==="POST" && q.url==="/fixture-close"){s.end("ok",()=>process.exit(0));return;}s.setHeader("Content-Type","text/html;charset=utf-8");s.end(require("node:fs").readFileSync("index.html"))}).listen(Number(process.env.PORT),"127.0.0.1")'`,
      });
      const a = await call(options, "stack_draft", { label: "득표순" });
      graph(place.path, false);
      const b = await call(options, "stack_draft", { label: "메뉴판 순서" });
      choice = (
        await call<{ id: string }>(options, "request_human_handoff", {
          kind: "product-decision",
          project_id,
          reason: "결과 그래프를 어떤 순서로 보여 줄까요?",
          blocking_task_ids: [task.id],
          independent_work_to_continue: [],
          options: [
            { label: "득표순", description: "표 수로 비교", draft_seq: a.draft_seq },
            { label: "메뉴판 순서", description: "비율로 비교", draft_seq: b.draft_seq },
          ],
          recommendation: "득표순",
          risks: [],
          prepared_environment: ["예시 12표로 두 안을 만들었어요."],
          resume_condition: "선택한 판에서 이어 가요",
        })
      ).id;
    } else {
      await call(options, "name_room", { title: "한 사람 한 표" });
      const ask = await call<{ id: string }>(options, "request_human_handoff", {
        ...question,
        project_id,
        blocking_task_ids: [task.id],
      });
      pending = ask.id;
      blocking = [task.id];
      const independent = await call<{ id: string }>(options, "create_task", {
        project_id,
        title: "득표 집계",
        purpose: "선택과 독립된 집계 로직 확인",
        completion_criteria: ["표 보존"],
        origin_instruction_id: room.room.id,
      });
      independentId = independent.id;
      const votes = [0, 1, 1, 2, 0, 3, 1, 1, 2, 1, 0, 1];
      const counts = [0, 1, 2, 3].map((item) => votes.filter((v) => v === item).length);
      if (counts.join() !== "3,6,2,1" || counts.reduce((n, t) => n + t, 0) !== votes.length)
        throw new Error("Unexpected vote count");
      await call(options, "publish_artifact", {
        task_id: independent.id,
        kind: "test-result",
        reference: "votes.sum",
        summary: "예시 12표가 모두 집계됐어요.",
        exit_code: 0,
      });
      await call(options, "request_human_handoff", {
        kind: "security-or-external",
        project_id,
        reason: "이전 버전으로 되돌린 뒤 알려 주세요.",
        urgent_reason: "새 버전에서 투표를 저장할 수 없어요.",
        blocking_task_ids: [],
        independent_work_to_continue: ["저장 오류 원인 점검"],
        options: [{ label: "이전 버전으로 복구했어요", description: "직접 조치 후 알리기" }],
        recommendation: "이전 버전으로 복구했어요",
        risks: [],
        prepared_environment: [],
        resume_condition: "복구 후 재확인",
      });
    }
    return;
  }
  if (room.goal.includes("알림") && text.includes("아침 알림은 주말에도 보내 줘.")) {
    const { weekendCheck } = await briefActors();
    await weekendCheck(call, options, room.room);
    return;
  }
  if (independentId && text.includes("Naru noticed no progress on task " + independentId)) {
    const cases = [[], [1, 2, 2, 1], [1]];
    const mostVotes = cases.map((votes) =>
      Math.max(0, ...[1, 2].map((i) => votes.filter((v) => v === i).length)),
    );
    if (mostVotes.join() !== "0,2,1") throw new Error("Unexpected edge case");
    await call(options, "publish_artifact", {
      task_id: independentId,
      kind: "test-result",
      reference: "votes.cases",
      summary: "빈 투표와 동점까지 확인했어요.",
      exit_code: 0,
    });
    independentId = null;
  }
  if (choice && room.decisions.some((d) => d.id === choice)) {
    const answered = await call<{
      resolution: { decision: string; chosenDraftId: string; seenDraftId: string };
      payload: { options: { draftId: string }[] };
    }>(options, "get_handoff_status", { handoff_id: choice }, true);
    const { resolution, payload } = answered;
    if (
      resolution.chosenDraftId !== payload.options[0]?.draftId ||
      resolution.seenDraftId !== payload.options[1]?.draftId ||
      !resolution.decision.includes("공동 1위")
    )
      throw new Error("Lost the selected version");
    const listed = await call<{ id: string; seq: number; ref: string }[]>(
      options,
      "list_drafts",
      {},
      true,
    );
    const picked = listed.find((d) => d.id === resolution.chosenDraftId);
    if (
      !graphPlace ||
      !picked ||
      picked.seq !== 1 ||
      !/^refs\/naru\/drafts\/[0-9a-f-]+\/1$/u.test(picked.ref)
    )
      throw new Error("Wrong saved ref");
    // Read the chosen snapshot in the disposable repository, then render the requested tie rule.
    const earlier = execFileSync("/usr/bin/git", ["show", picked.ref + ":index.html"], {
      cwd: graphPlace,
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    });
    if (!earlier.includes("6표") || earlier.includes("50%")) throw new Error("Wrong display");
    writeFileSync(
      join(graphPlace, "index.html"),
      earlier + '<footer style="font-size:30px">동점일 때는 공동 1위로 표시합니다.</footer>',
    );
    const revision = await call(options, "stack_draft", { label: "득표순과 동점 안내" });
    if (revision.draft_seq !== 3) throw new Error("Unexpected next draft");
    await call(options, "say", {
      to: ["person"],
      text: "득표순 1판에 공동 1위 안내를 더해 3판을 만들었어요.",
    });
    choice = null;
  }
  if (pending && text.includes("선택지 수정")) {
    const { kind, ...fields } = question;
    void kind;
    await call(options, "update_handoff", {
      ...fields,
      blocking_task_ids: blocking,
      handoff_id: pending,
      options: [{ label: "팀 계정으로 확인", description: "팀 계정과 초대 코드 모두 확인" }],
    });
    pending = null;
  }
}

export function query({
  prompt,
  options,
}: {
  prompt: AsyncIterable<{ message: { content: string } }>;
  options: Options;
}) {
  async function* run() {
    yield { type: "system", subtype: "init", session_id: options.resume ?? randomUUID() };
    for await (const msg of prompt) {
      try {
        await react(options, msg.message.content);
      } catch (error) {
        const code =
          error instanceof Error
            ? /^[a-z_]+ AGENT_[A-Z_]+$/u.test(error.message)
              ? error.message
              : "fixture error"
            : "fixture error";
        await call(options, "say", { to: ["person"], text: "fixture: " + code }).catch(
          () => undefined,
        );
      }
      yield { type: "result", subtype: "success", is_error: false };
    }
  }
  return Object.assign(run(), { interrupt: () => Promise.resolve() });
}
export function getSessionMessages() {
  return Promise.resolve([]);
}
