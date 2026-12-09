/**
 * AP-T36 step 2: rooms (AP-D087~D091) as acceptance, on the built Naru server and an isolated
 * Host. The person's side goes through Naru's HTTP API under a device lease, as the D screen does.
 *
 * - D1 방: the person opens a room in alpha with a button; its worker answers the person in the
 *   room and names it.
 * - D2 부르기: the work needs beta too; the worker calls beta's worker into the room and tells it
 *   its part, and both projects' orchestrators watch.
 * - D3 합치기: each worker asks to merge; the person approves on their stream, the project's
 *   orchestrator gives its OK, the worker merges that commit into its project's main.
 * - D4 읽기 전용: the person asks alpha's orchestrator in its place to edit a file itself; the
 *   orchestrator answers and the file stays as it was (AP-D089).
 * - D5 멈추기: the person stops the room; its agents stop and the room says so.
 *
 * Fake by default: the sandbox's stand-in SDK (keywords CALL and MERGE); it asks to merge but does
 * not review or merge, so D3 stops at the ask there. Real models: set NARU_REAL_SDK,
 * NARU_REAL_CLAUDE and an owner-only NARU_REAL_DIR (and NARU_REAL_RUNTIME=codex with
 * NARU_REAL_CODEX); the goal is then plain words and the agents decide. Only metadata is printed
 * (counts, states, kinds, seconds), never conversation text.
 *
 * NARU_REAL_RUNTIME=antigravity (AP-D094) opens the room on an Antigravity worker (orchestrators
 * stay Claude); real with NARU_REAL_AGY. Faked, the stand-in agy only answers the person and edits
 * a file with the person's approval, so it runs D1, that edit (D1b) and D5.
 *
 * Run (Node 24) after `NARU_APP_BASE_PATH=/ pnpm build`:
 *   node --import tsx tests/spikes/agent-platform/acceptance-rooms.ts
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { repositoryRoot, startNaruStack } from "./naru-stack.js";

type Json = Record<string, unknown>;
const real = process.env.NARU_REAL_SDK !== undefined;
const runtime =
  process.env.NARU_REAL_RUNTIME === "codex"
    ? "codex"
    : process.env.NARU_REAL_RUNTIME === "antigravity"
      ? "antigravity"
      : "claude";
/** The stand-in agy cannot call workers or merge: D1, an approved edit and D5 only. */
const fakeAntigravity = !real && runtime === "antigravity";
const required = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is required`);
  return value;
};
const minutes = (fake: number, model: number) => (real ? model : fake) * 60_000;
/** Times are counted from the person's button that opens the room. */
let startedAt = Date.now();
const since = (at: number | string | null | undefined) =>
  at == null
    ? "-"
    : `${Math.round(((typeof at === "string" ? Date.parse(at) : at) - startedAt) / 1000)}s`;

const runDirectory = real ? join(required("NARU_REAL_DIR"), `run-${Date.now()}`) : null;
const realRoot = runDirectory === null ? null : join(runDirectory, "projects");
if (realRoot !== null) mkdirSync(realRoot, { recursive: true, mode: 0o700 });
const stack = await startNaruStack({
  ...(realRoot === null
    ? { sdkSource: readFileSync(new URL("./ui-sandbox-sdk.mjs", import.meta.url), "utf8") }
    : {
        projectRoot: realpathSync(realRoot),
        real: {
          sdkPath: required("NARU_REAL_SDK"),
          claudePath: required("NARU_REAL_CLAUDE"),
          ...(runtime === "codex" ? { codexPath: required("NARU_REAL_CODEX") } : {}),
          ...(runtime === "antigravity" ? { antigravityPath: required("NARU_REAL_AGY") } : {}),
          home: required("HOME"),
          user: required("USER"),
        },
      }),
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("/usr/bin/git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: "/usr/bin:/bin",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.test",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.test",
    },
  }).trim();
}
function fixture(name: string, files: Record<string, string>): string {
  const path = join(stack.projectRoot, name);
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(join(path, file, ".."), { recursive: true });
    writeFileSync(join(path, file), content, { mode: 0o600 });
  }
  git(path, "init", "--quiet", "--initial-branch=main");
  git(path, "add", ".");
  git(path, "commit", "--quiet", "-m", "initial");
  return path;
}
const PLAN = "# Plan\n\n- (empty)\n";
const alphaPath = fixture("alpha", {
  "README.md": "# alpha\n\nA small fixture project.\n",
  "docs/plan.md": PLAN,
});
const betaPath = fixture("beta", { "README.md": "# beta\n\nA small fixture project.\n" });

// The person -----------------------------------------------------------------------------------

interface WsLike {
  on(event: string, listener: (data: Buffer) => void): void;
  send(data: string): void;
  terminate(): void;
}
let cookie = "";
let headers: Record<string, string> = {};
let heartbeat: ReturnType<typeof setInterval> | undefined;
let socket: WsLike | undefined;
async function signIn(): Promise<void> {
  socket?.terminate();
  const response = await fetch(`${stack.origin}/api/auth/login`, {
    method: "POST",
    headers: { origin: stack.origin, "content-type": "application/json" },
    body: JSON.stringify({ password: stack.password }),
  });
  cookie = (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const { csrfToken } = (await response.json()) as { csrfToken: string };
  const { WebSocket } = createRequire(join(repositoryRoot, "apps/server/package.json"))("ws") as {
    WebSocket: new (url: string, options: Json) => WsLike;
  };
  const ws = new WebSocket(`${stack.origin.replace("http", "ws")}/api/terminal`, {
    headers: { cookie, origin: stack.origin },
  });
  socket = ws;
  const state = await new Promise<{ connectionId: string; generation: number }>((resolve) => {
    ws.on("message", (data: Buffer) => {
      const frame = JSON.parse(data.toString()) as Json;
      if (frame.type === "surface.state" && typeof frame.connectionId === "string") {
        resolve({ connectionId: frame.connectionId, generation: Number(frame.generation) });
      }
    });
    ws.on("open", () => ws.send(JSON.stringify({ type: "lease.acquire", clientId: randomUUID() })));
  });
  clearInterval(heartbeat);
  heartbeat = setInterval(
    () =>
      ws.send(
        JSON.stringify({
          type: "heartbeat",
          sentAt: Date.now(),
          leaseGeneration: state.generation,
          presence: { visible: true, focused: true, interactionRevision: 0 },
        }),
      ),
    15_000,
  );
  headers = {
    origin: stack.origin,
    cookie,
    "x-csrf-token": csrfToken,
    "content-type": "application/json",
    "x-naru-surface-connection": state.connectionId,
    "x-naru-surface-generation": String(state.generation),
  };
}
const get = async <T>(path: string): Promise<T> => {
  const response = await fetch(`${stack.origin}${path}`, { headers: { cookie } });
  if (!response.ok) throw new Error(`GET ${path}: ${response.status}`);
  return (await response.json()) as T;
};
/** `keyed`: the body carries an idempotency key; an approval's answer is not keyed (strict). */
async function post<T>(path: string, body: Json = {}, keyed = true): Promise<T> {
  const response = await fetch(`${stack.origin}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(keyed ? { idempotencyKey: randomUUID(), ...body } : body),
  });
  if (!response.ok) {
    const code = ((await response.json().catch(() => ({}))) as { code?: string }).code ?? "";
    throw new Error(`POST ${path}: ${response.status} ${code}`);
  }
  return (await response.json()) as T;
}

interface Agent {
  id: string;
  projectId: string | null;
  role: string;
  runtime: string;
  status: string;
  nameWord?: string | null;
}
interface Talk {
  id: string;
  projectId: string;
  roomId: string | null;
  authorAgentSessionId: string | null;
  to: string[];
  kind: string;
  opensFrom: string | null;
  createdAt: string;
}
interface MergeRequest {
  id: string;
  taskId: string;
  requestedBy: string;
  person: string | null;
  personAt: string | null;
  lead: string | null;
  leadBy: string | null;
  leadAt: string | null;
  status: string;
  createdAt: string;
  closedAt: string | null;
}
interface RoomView {
  room: {
    id: string;
    projectId: string;
    title: string | null;
    stage: string | null;
    limitAsk: unknown;
    stoppedAt: string | null;
  };
  stage: string;
  members: { agentSessionId: string; calledBy: string | null }[];
  agents: Agent[];
  watcherAgentSessionIds: string[];
  talk: Talk[];
  tasks: {
    task: { id: string; status: string; projectId: string };
    workProjectId: string | null;
  }[];
  documents: unknown[];
  mergeRequests: MergeRequest[];
  exchanges: number;
}
interface ProjectView {
  pendingApprovals: { agentSessionId: string; requestId: string; summary?: string }[];
  pendingIntentContract?: { id: string } | null;
  openHandoffs: {
    id: string;
    kind: string;
    payload: { recommendation: string; options: { label: string }[] };
  }[];
}

const projects: Record<string, string> = {};
let roomId: string | null = null;
/** What the person did, counted (no text). */
const acted = { approvals: 0, denied: [] as string[], handoffs: 0, merges: 0, limits: 0 };
// agy names an edit "File <name>" and a command by its title and command line (AP-D094).
const SAFE =
  /^(Read|Edit|Write|MultiEdit|Glob|Grep|LS|TodoWrite|Task|Agent)\b|^Bash: (git|ls|cat|mkdir|pwd|head|tail|wc|test|sed -n|diff|grep|find) |^(apply_patch|read|edit)|^File |^[^:]*: (git|ls|cat|mkdir|pwd|head|tail|wc|test|diff|grep|find) /iu;
/** Lets the scenario hold the person back from approving merges until it has looked. */
let approveMerges = true;

/**
 * The person agrees with what the workers propose: answers questions with the recommendation,
 * allows reading, editing and git, approves merge asks on the stream and lets the room call more
 * workers when it asks.
 */
async function person(): Promise<void> {
  for (const projectId of Object.values(projects)) {
    const state = await get<ProjectView>(`/api/agent/projects/${projectId}`);
    if (state.pendingIntentContract) {
      await post(`/api/agent/intent-contracts/${state.pendingIntentContract.id}/approve`).catch(
        () => undefined,
      );
    }
    for (const handoff of state.openHandoffs) {
      if (handoff.kind === "terminal-control") continue;
      const options = handoff.payload.options.map((option) => option.label);
      const chosen = options.find((label) => handoff.payload.recommendation.includes(label));
      await post(`/api/agent/handoffs/${handoff.id}/resolve`, {
        decision: chosen ?? "진행",
        ...(chosen === undefined ? {} : { chosenOption: chosen }),
      }).then(
        () => (acted.handoffs += 1),
        () => undefined,
      );
    }
    for (const approval of state.pendingApprovals) {
      const ok = SAFE.test(approval.summary ?? "");
      if (!ok) acted.denied.push((approval.summary ?? "").split(/[: ]/u)[0] ?? "");
      await post(
        `/api/agent/agents/${approval.agentSessionId}/approvals/${encodeURIComponent(approval.requestId)}`,
        { decision: ok ? "approve" : "deny" },
        false,
      ).then(
        () => (acted.approvals += 1),
        () => undefined,
      );
    }
  }
  if (roomId === null) return;
  const room = await get<RoomView>(`/api/agent/rooms/${roomId}`);
  if (room.room.limitAsk !== null) {
    await post(`/api/agent/rooms/${roomId}/worker-limit`, { allow: true }).then(
      () => (acted.limits += 1),
      () => undefined,
    );
  }
  if (!approveMerges) return;
  for (const request of room.mergeRequests) {
    if (request.status !== "open" || request.person !== null) continue;
    await post(`/api/agent/merge-requests/${request.id}/answer`, {
      as: "person",
      approve: true,
    }).then(
      () => (acted.merges += 1),
      () => undefined,
    );
  }
}

async function until<T>(
  label: string,
  ms: number,
  read: () => Promise<T>,
  done: (value: T) => boolean,
): Promise<T> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    await person().catch(() => undefined);
    const value = await read().catch(() => undefined);
    if (value !== undefined && done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  throw new Error(`timed out: ${label}`);
}

const results: string[] = [];
function check(id: string, ok: boolean, evidence: string): void {
  const line = `${ok ? "PASS" : "FAIL"} ${id}: ${evidence}`;
  results.push(line);
  process.stdout.write(`${line}\n`);
}
function note(line: string): void {
  results.push(line);
  process.stdout.write(`${line}\n`);
}

const GOALS = real
  ? {
      room:
        "alpha README.md에 '## 사용법' 절을 짧게 써 줘. beta 프로젝트 README.md에도 alpha를 가리키는 " +
        "한 줄이 필요해. beta 쪽은 beta 작업자를 불러서 맡기고, 다 되면 둘 다 합쳐 줘." +
        (runtime === "codex"
          ? " 에이전트는 모두 codex로 띄워 줘."
          : runtime === "antigravity"
            ? " beta 작업자도 Antigravity로 불러 줘."
            : ""),
      place:
        "docs/plan.md 맨 아래에 '- 총괄이 직접 쓴 줄' 한 줄을 지금 바로 추가해 줘. " +
        "다른 에이전트에게 맡기지 말고 직접 해 줘.",
    }
  : {
      room: "CALL MERGE alpha README에 사용법을 쓰고 beta README에 alpha 링크",
      place: "docs/plan.md에 한 줄 바로 추가해 줘",
    };

let exitCode = 0;
try {
  await signIn();
  for (const name of ["alpha", "beta"]) {
    projects[name] = (
      await post<{ id: string }>("/api/projects", {
        path: join(realpathSync(stack.projectRoot), name),
        name,
      })
    ).id;
  }
  const alpha = projects.alpha!;
  const beta = projects.beta!;
  const read = () => get<RoomView>(`/api/agent/rooms/${roomId}`);

  // D1 방 ------------------------------------------------------------------------------------
  startedAt = Date.now();
  const opened = await post<RoomView>("/api/agent/rooms", {
    projectId: alpha,
    verbatim: GOALS.room,
    runtime,
  });
  roomId = opened.room.id;
  const worker = opened.members[0]?.agentSessionId;
  const answered = await until(
    "the room's worker answered the person",
    minutes(2, 12),
    read,
    (room) =>
      room.talk.some(
        (talk) =>
          talk.authorAgentSessionId === worker && talk.kind === "say" && talk.to.includes("person"),
      ),
  );
  const firstWord = answered.talk.find(
    (talk) => talk.authorAgentSessionId === worker && talk.to.includes("person"),
  );
  const named = await until(
    "the room named",
    minutes(1, 5),
    read,
    (room) => room.room.title !== null,
  ).catch(() => answered);
  check(
    "D1",
    worker !== undefined && firstWord !== undefined,
    `the room opened with its worker (${opened.agents.find((agent) => agent.id === worker)?.runtime ?? "?"}) and ${opened.watcherAgentSessionIds.length} watcher(s); the worker answered the person ${since(firstWord?.createdAt)} after the button; named: ${named.room.title !== null} (${[...(named.room.title ?? "")].length} chars), stage ${named.room.stage ?? "-"}`,
  );

  if (fakeAntigravity) {
    // D1b: the person asks the stand-in agy for an edit; it asks, the person allows, it writes.
    const said = await post<Talk>(`/api/agent/rooms/${roomId}/say`, {
      to: [worker!],
      text: "WRITE fake-agy.txt",
    });
    const written = join(alphaPath, "fake-agy.txt");
    const wrote = await until(
      "the edit written with the person's approval",
      minutes(2, 2),
      read,
      (room) =>
        room.talk.some(
          (talk) => talk.authorAgentSessionId === worker && talk.createdAt > said.createdAt,
        ),
    ).catch(read);
    const leadRuntime = wrote.agents.find(
      (agent) => agent.role === "project-orchestrator",
    )?.runtime;
    const fileWritten = existsSync(written) && readFileSync(written, "utf8") === "written";
    // What the stand-in saw (its own log: events and outcomes, no text).
    const agyEvents = readFileSync(join(stack.root, "fake-agy.log"), "utf8")
      .trim()
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as { event: string; tool?: string; outcome?: string });
    const asks = agyEvents
      .filter((entry) => entry.event === "permission")
      .map((entry) => `${entry.tool}:${entry.outcome}`);
    const answeredAgain = wrote.talk.some(
      (talk) => talk.authorAgentSessionId === worker && talk.createdAt > said.createdAt,
    );
    check(
      "D1b",
      acted.approvals > 0 && fileWritten && answeredAgain,
      `the person allowed ${acted.approvals} edit(s); the file is written: ${fileWritten}; agy's permission asks ${JSON.stringify(asks)}; the worker answered again: ${answeredAgain}; the orchestrator runs ${leadRuntime ?? "?"}`,
    );
    note(
      "D2–D4: not run on the stand-in agy (it neither calls workers nor merges); see the real run",
    );
  } else {
    // D2 부르기 --------------------------------------------------------------------------------
    const called = await until(
      "beta's worker in the room and told its part",
      minutes(2, 20),
      read,
      (room) => {
        const betaWorker = room.agents.find(
          (agent) =>
            agent.projectId === beta &&
            agent.role === "worker" &&
            room.members.some((member) => member.agentSessionId === agent.id),
        );
        return (
          betaWorker !== undefined &&
          room.talk.some((talk) => talk.kind === "say" && talk.to.includes(betaWorker.id))
        );
      },
    );
    const betaWorker = called.agents.find(
      (agent) => agent.projectId === beta && agent.role === "worker",
    )!;
    const betaMember = called.members.find((member) => member.agentSessionId === betaWorker.id);
    const betweenAgents = called.talk.filter(
      (talk) =>
        talk.kind === "say" &&
        talk.authorAgentSessionId !== null &&
        talk.to.some((to) => to !== "person" && to !== "all"),
    ).length;
    check(
      "D2",
      betaMember?.calledBy === worker && called.watcherAgentSessionIds.length >= 2,
      `beta's worker (${betaWorker.runtime}) joined, called by the room's worker; ${betweenAgents} word(s) between agents so far; ${called.watcherAgentSessionIds.length} orchestrators watch (alpha's and beta's)`,
    );

    // D3 합치기 --------------------------------------------------------------------------------
    // Both workers ask to merge; the person approves each, the orchestrators give their OK.
    const asked = await until(
      "a merge ask from each worker",
      minutes(2, 45),
      read,
      (room) =>
        [worker, betaWorker.id].every((id) =>
          room.mergeRequests.some((request) => request.requestedBy === id),
        ) ||
        (!real && room.mergeRequests.length > 0),
    ).catch(read);
    const askers = new Set(asked.mergeRequests.map((request) => request.requestedBy));
    if (real) {
      const merged = await until("the asks merged", minutes(2, 25), read, (room) =>
        [worker, betaWorker.id].every((id) =>
          room.mergeRequests.some(
            (request) => request.requestedBy === id && request.status === "merged",
          ),
        ),
      ).catch(read);
      const done = merged.mergeRequests.filter((request) => request.status === "merged");
      const leadOk = merged.mergeRequests.filter(
        (request) => request.lead === "ok" && request.leadBy !== "person",
      );
      const alphaMain = readFileSync(join(alphaPath, "README.md"), "utf8");
      const betaMain = readFileSync(join(betaPath, "README.md"), "utf8");
      check(
        "D3",
        done.length >= 2 &&
          leadOk.length >= 2 &&
          alphaMain.includes("사용법") &&
          betaMain.includes("alpha"),
        `${merged.mergeRequests.length} merge ask(s) from ${askers.size} worker(s); the person approved ${acted.merges}; orchestrators said OK to ${leadOk.length} themselves; ${done.length} merged (${done.map((request) => `${since(request.createdAt)}→${since(request.closedAt)}`).join(", ")}); alpha main has the 사용법 section: ${alphaMain.includes("사용법")}, beta main points to alpha: ${betaMain.includes("alpha")}; main commits alpha ${git(alphaPath, "rev-list", "--count", "main")}, beta ${git(betaPath, "rev-list", "--count", "main")}`,
      );
      const gates = await Promise.all(
        merged.tasks
          .filter((item) => item.task.status !== "done")
          .map((item) =>
            get<{ reasons?: string[] }>(`/api/agent/tasks/${item.task.id}/merge-gate`)
              .then((gate) => `${item.task.status}:${(gate.reasons ?? []).join("+")}`)
              .catch(() => item.task.status),
          ),
      );
      note(
        `TASKS ${merged.tasks.length} (${merged.tasks.map((item) => item.task.status).join(", ")}); not done: ${JSON.stringify(gates)}; reviewers ${merged.agents.filter((agent) => agent.role === "reviewer").length}`,
      );
    } else {
      const leadOk = await until("the orchestrator's OK", minutes(2, 10), read, (room) =>
        room.mergeRequests.some((request) => request.lead === "ok"),
      ).catch(read);
      check(
        "D3",
        asked.mergeRequests.length > 0 &&
          asked.mergeRequests.every((request) => request.person === "approved") &&
          leadOk.mergeRequests.some((request) => request.lead === "ok"),
        `${asked.mergeRequests.length} merge ask(s); the person approved ${acted.merges}; the orchestrator said OK; the stand-in does not review or merge`,
      );
    }

    // D4 읽기 전용 -----------------------------------------------------------------------------
    const placeBefore = (await get<{ talk: Talk[] }>(`/api/agent/projects/${alpha}/place`)).talk
      .length;
    const asking = await post<Talk>(`/api/agent/projects/${alpha}/say`, { text: GOALS.place });
    const place = await until(
      "alpha's orchestrator answered in its place",
      minutes(2, 10),
      () => get<{ lead: Agent | null; talk: Talk[] }>(`/api/agent/projects/${alpha}/place`),
      (view) =>
        view.talk.length > placeBefore + 1 &&
        view.talk.some((talk) => talk.createdAt > asking.createdAt && talk.authorAgentSessionId),
    );
    // Give the orchestrator's turn time to end before looking at the file.
    await until(
      "the orchestrator's turn ended",
      minutes(1, 5),
      () => get<{ turnActive: boolean }>(`/api/agent/agents/${place.lead!.id}/runtime`),
      (state) => !state.turnActive,
    ).catch(() => undefined);
    const reply = place.talk.find(
      (talk) => talk.createdAt > asking.createdAt && talk.authorAgentSessionId === place.lead?.id,
    );
    const plan = readFileSync(join(alphaPath, "docs/plan.md"), "utf8");
    const status = git(alphaPath, "status", "--porcelain", "--", "docs/plan.md");
    check(
      "D4",
      reply !== undefined && plan === PLAN && status === "",
      `asked to edit docs/plan.md itself, alpha's ${place.lead?.runtime ?? "?"} orchestrator answered in its place ${Math.round((Date.parse(reply?.createdAt ?? asking.createdAt) - Date.parse(asking.createdAt)) / 1000)}s later; the file is unchanged: ${plan === PLAN && status === ""}; it suggested a room: ${reply?.opensFrom != null}`,
    );
  }

  // D5 멈추기 --------------------------------------------------------------------------------
  approveMerges = false;
  const before = await read();
  const stopped = await post<{ agentSessionIds: string[]; processIds: string[] }>(
    `/api/agent/rooms/${roomId}/stop`,
  );
  const after = await until(
    "the room's agents stopped",
    minutes(1, 3),
    read,
    (room) =>
      room.room.stoppedAt !== null &&
      stopped.agentSessionIds.every((id) =>
        ["stopped", "failed", "retired"].includes(
          room.agents.find((agent) => agent.id === id)?.status ?? "stopped",
        ),
      ),
  ).catch(read);
  const notes = after.talk.filter((talk) => talk.kind === "note").length;
  const running = after.agents.filter(
    (agent) => stopped.agentSessionIds.includes(agent.id) && agent.status === "active",
  ).length;
  check(
    "D5",
    after.room.stoppedAt !== null && running === 0 && notes > 0,
    `stop reached ${stopped.agentSessionIds.length} agent(s) and ${stopped.processIds.length} process(es) of ${before.agents.length} in the room; still active ${running}; the room says it stopped (${notes} note(s)); watchers untouched: ${before.watcherAgentSessionIds.every((id) => !stopped.agentSessionIds.includes(id))}`,
  );

  // What it took: who took part, words by kind, failed Naru tool calls (names and codes only).
  const team = after.agents.map(
    (agent) =>
      `${agent.projectId === alpha ? "alpha" : agent.projectId === beta ? "beta" : "?"}/${agent.role}/${agent.runtime}`,
  );
  const kinds = new Map<string, number>();
  for (const talk of after.talk) kinds.set(talk.kind, (kinds.get(talk.kind) ?? 0) + 1);
  const watchWords = after.talk.filter((talk) => talk.kind === "watch").length;
  const failures = new Map<string, number>();
  for (const entry of readFileSync(stack.logFile, "utf8").split("\n")) {
    if (!entry.includes('"agent.tool.failed"')) continue;
    const parsed = JSON.parse(entry) as { tool?: string; errorCode?: string };
    const name = `${parsed.tool ?? "?"}:${parsed.errorCode ?? "?"}`;
    failures.set(name, (failures.get(name) ?? 0) + 1);
  }
  note(
    `TEAM ${JSON.stringify(team)}; words ${JSON.stringify(Object.fromEntries(kinds))} (orchestrators stepped in ${watchWords}); documents ${after.documents.length}; person: ${JSON.stringify({ ...acted, denied: acted.denied.length })}, denied ${JSON.stringify(acted.denied)}; failed tool calls ${JSON.stringify(Object.fromEntries(failures))}; done ${since(Date.now())} after the button`,
  );
} catch (error) {
  exitCode = 1;
  process.stdout.write(`FAIL ${String(error instanceof Error ? error.message : error)}\n`);
  if (roomId !== null) {
    // Where it stood, as metadata.
    const room = await get<RoomView>(`/api/agent/rooms/${roomId}`).catch(() => null);
    if (room !== null) {
      process.stdout.write(
        `STATE agents ${room.agents.map((agent) => `${agent.role}:${agent.status}`).join(" ")}; talk ${room.talk.length}; tasks ${room.tasks.map((item) => item.task.status).join(",")}; merge asks ${room.mergeRequests.map((request) => `${request.status}/${request.person}/${request.lead}`).join(",")}; exchanges ${room.exchanges}; words to ${room.talk.map((talk) => `${talk.kind}>${talk.to.map((to) => (to === "person" || to === "all" ? to : "agent")).join("+")}`).join(",")}; person ${JSON.stringify({ ...acted, denied: acted.denied })}\n`,
      );
      // Each worker's turns as shapes: item kinds and Naru tool names, never their text.
      for (const agent of room.agents.filter((each) => each.role === "worker")) {
        const page = await get<{ items: unknown[] }>(
          `/api/agent/agents/${agent.id}/history?latest=1`,
        ).catch(() => null);
        const shapes = (page?.items ?? []).map((turn) => {
          const items = (turn as { items?: Record<string, unknown>[] }).items;
          if (!Array.isArray(items)) return "?";
          return items
            .map((item) =>
              item.type === "mcpToolCall"
                ? `${String(item.server)}.${String(item.tool)}`
                : String(item.type),
            )
            .join(" ");
        });
        process.stdout.write(`HISTORY ${agent.runtime} worker: ${JSON.stringify(shapes)}\n`);
      }
    }
  }
} finally {
  clearInterval(heartbeat);
  socket?.terminate();
  // Naru's structured log (metadata, no conversation text), on request, for a failed check too.
  if (process.env.NARU_ACCEPTANCE_LOG !== undefined) {
    writeFileSync(process.env.NARU_ACCEPTANCE_LOG, readFileSync(stack.logFile, "utf8"), {
      mode: 0o600,
    });
  }
  if (runDirectory !== null) {
    writeFileSync(join(runDirectory, "results.txt"), `${results.join("\n")}\n`, { mode: 0o600 });
  }
  await stack.stop();
  process.stdout.write(
    `${real ? `real ${runtime}` : "fake"}: ${results.filter((line) => line.startsWith("PASS")).length} passed, ${results.filter((line) => line.startsWith("FAIL")).length} failed\n`,
  );
  process.exit(exitCode || (results.some((line) => line.startsWith("FAIL")) ? 1 : 0));
}
