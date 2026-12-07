/**
 * AP-T33 step 2: REPLAN §4.4's five flows as acceptance scenarios, on the built Naru server and an
 * isolated Host. The person's side goes through Naru's HTTP API under a device lease.
 *
 * - R1 시안: two alternatives as drafts side by side (T2), a stale answer refused (T6), the pick
 *   with what to add recorded with the draft seen (T4), then "N번 판으로" restores that draft.
 * - R2 써 보기: the work place's preview keeps one address through a restart of the preview and
 *   of Naru.
 * - R3 사람 손: a password turn handed over with terminal-control stays through a Naru restart;
 *   when its terminal is lost the agent prepares it again as the same request's next round.
 * - R4 맡기기: the job reads as one conversation, from the goal's receipt to the result report.
 * - R5 병렬: the conversation map names the person's own Pane; the agent tells it the preview's
 *   address by name, and the person puts it in without carrying it over.
 *
 * Fake by default: the sandbox's stand-in SDK, whose keywords (ALTS, "N번 판", MAP, PASSWORD)
 * decide the agents' tool calls; Naru's behaviour is real. Real models: set NARU_REAL_SDK,
 * NARU_REAL_CLAUDE and an owner-only NARU_REAL_DIR (and NARU_REAL_RUNTIME=codex with
 * NARU_REAL_CODEX); the goals are then plain words and the agents decide. Only metadata is printed
 * (counts, states, ports, rounds, seconds), never conversation text.
 *
 * Run (Node 24) after `NARU_APP_BASE_PATH=/ pnpm build`:
 *   node --import tsx tests/spikes/agent-platform/acceptance-flows.ts
 */
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { repositoryRoot, startNaruStack } from "./naru-stack.js";

type Json = Record<string, unknown>;
const real = process.env.NARU_REAL_SDK !== undefined;
const runtime = process.env.NARU_REAL_RUNTIME === "codex" ? "codex" : "claude";
const required = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is required`);
  return value;
};
const minutes = (fake: number, model: number) => (real ? model : fake) * 60_000;
// The deploy fixture's name is the run's own, so losing its terminal touches nothing else.
const ship = `ship-${randomBytes(3).toString("hex")}.sh`;

const realRoot = real ? join(required("NARU_REAL_DIR"), `run-${Date.now()}`, "projects") : null;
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
    writeFileSync(join(path, file), content, { mode: file.endsWith(".sh") ? 0o700 : 0o600 });
  }
  git(path, "init", "--quiet", "--initial-branch=main");
  git(path, "add", ".");
  git(path, "commit", "--quiet", "-m", "initial");
  return path;
}
const sitePath = fixture("site", {
  "README.md": "# site\n\nA small static site. `preview/` is what the browser shows.\n",
  "preview/index.html":
    '<!doctype html><meta charset="utf-8"><title>태그</title><body><h1>태그</h1></body>\n',
});
fixture("deploy", {
  "README.md": `# deploy\n\n\`./${ship}\` deploys; it asks for the server password.\n`,
  [ship]:
    '#!/bin/sh\nprintf "배포 서버 비밀번호: "\nstty -echo 2>/dev/null\nread secret\necho\necho 배포 완료\n',
});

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
async function send<T>(
  method: string,
  path: string,
  body: Json,
): Promise<{ status: number; body: T }> {
  const response = await fetch(`${stack.origin}${path}`, {
    method,
    headers,
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as T };
}
async function post<T>(path: string, body: Json = {}): Promise<T> {
  const sent = await send<T>("POST", path, { idempotencyKey: randomUUID(), ...body });
  if (sent.status >= 400) throw new Error(`POST ${path}: ${sent.status}`);
  return sent.body;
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
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(`timed out: ${label}`);
}

interface Draft {
  id: string;
  seq: number;
  ref: string;
  label?: string | null;
  workProjectId: string;
}
interface Handoff {
  id: string;
  kind: string;
  status: string;
  round?: number;
  draftId?: string | null;
  createdAt: string;
  payload: { recommendation: string; options: { label: string; draftId?: string }[] };
  resolution?: {
    decision: string;
    chosenOption: string | null;
    seenDraftId?: string | null;
  } | null;
}
interface View {
  agents: { id: string; role: string; status: string; nameWord?: string | null }[];
  processes: { id: string; status: string; purpose: string }[];
  pendingApprovals: { agentSessionId: string; requestId: string; summary?: string }[];
  pendingIntentContract?: { id: string } | null;
  openHandoffs: Handoff[];
}
const projects: Record<string, string> = {};
const view = (name: string) => get<View>(`/api/agent/projects/${projects[name]}`);
/** Handoffs the scenario answers itself; every other one the person answers as recommended. */
const heldBack = new Set<string>();
const SAFE =
  /^(Read|Edit|Write|MultiEdit|Glob|Grep|LS|TodoWrite)\b|^Bash: (git|ls|cat|mkdir|pwd|head|tail|wc|test|sed -n) |^(apply_patch|read|edit)/iu;

/**
 * The person agrees with what the agents propose: approves intent contracts, answers questions
 * other than the scenario's own with the recommendation, and allows only reading, editing and git.
 */
async function person(): Promise<void> {
  for (const name of Object.keys(projects)) {
    const state = await view(name);
    if (state.pendingIntentContract) {
      await post(`/api/agent/intent-contracts/${state.pendingIntentContract.id}/approve`).catch(
        () => undefined,
      );
    }
    for (const handoff of state.openHandoffs) {
      if (heldBack.has(handoff.id)) continue;
      if (handoff.kind === "terminal-control" || handoff.kind === "security-or-external") continue;
      if (handoff.kind === "product-decision" && handoff.payload.options.some((o) => o.draftId)) {
        continue;
      }
      const options = handoff.payload.options.map((option) => option.label);
      const chosen = options.find((label) => handoff.payload.recommendation.includes(label));
      await post(`/api/agent/handoffs/${handoff.id}/resolve`, {
        decision: chosen ?? "진행",
        ...(chosen === undefined ? {} : { chosenOption: chosen }),
      }).catch(() => undefined);
    }
    for (const approval of state.pendingApprovals) {
      const decision = SAFE.test(approval.summary ?? "") ? "approve" : "deny";
      await post(
        `/api/agent/agents/${approval.agentSessionId}/approvals/${encodeURIComponent(approval.requestId)}`,
        { decision },
      ).catch(() => undefined);
    }
  }
}

const results: string[] = [];
function check(id: string, ok: boolean, evidence: string): void {
  const line = `${ok ? "PASS" : "FAIL"} ${id}: ${evidence}`;
  results.push(line);
  process.stdout.write(`${line}\n`);
}
/** Whether the address a phone opens answers (the internal network's, or this computer's). */
async function answers(address: string): Promise<boolean> {
  return fetch(address, { signal: AbortSignal.timeout(3_000) }).then(
    (response) => response.ok,
    () => false,
  );
}
const tree = (ref: string) => git(sitePath, "rev-parse", `${ref}^{tree}`);

const GOALS = real
  ? {
      site:
        "태그 목록 화면 시안을 목록형과 카드형 두 가지로 만들어서, 내가 나란히 비교해 보고 고를 수 있게 해 줘. " +
        "화면은 preview/index.html 하나로 만들고, 미리보기는 preview 폴더를 정적 서버로 띄우면 돼.",
      deploy: `./${ship}로 배포해 줘. 서버 비밀번호를 묻는 곳은 내가 직접 입력할게.`,
      map: "내가 이 프로젝트에서 직접 연 Claude 대화가 하나 있어. 그 대화에 지금 미리보기 주소를 알려 줘.",
    }
  : {
      site: "ALTS 태그 목록 모양을 두 가지로",
      deploy: "PASSWORD 배포해 줘",
      map: "MAP 지금 대화들한테 미리보기 주소 알려 줘",
    };

let exitCode = 0;
try {
  await signIn();
  for (const name of ["site", "deploy"]) {
    projects[name] = (
      await post<{ id: string }>("/api/projects", {
        path: join(realpathSync(stack.projectRoot), name),
        name,
      })
    ).id;
  }
  const orchestrator = async (name: string) =>
    (
      await post<{ id: string }>("/api/agent/agents", {
        projectId: projects[name],
        role: "project-orchestrator",
        runtime,
      })
    ).id;
  const siteLead = await orchestrator("site");
  const deployLead = await orchestrator("deploy");
  const goal = await post<{ id: string; createdAt: string }>("/api/agent/instructions", {
    scope: { kind: "project", projectId: projects.site },
    verbatim: GOALS.site,
  });

  // R1 시안 ----------------------------------------------------------------------------------
  // The work place of the alternatives: the project, or a worker's worktree (refs are shared).
  let place = projects.site!;
  const drafts = () =>
    get<{ drafts: Draft[] }>(`/api/agent/drafts?workProjectId=${place}`).then(
      (result) => result.drafts,
    );
  const decision = await until(
    "a decision with alternatives as drafts",
    minutes(2, 30),
    () => view("site"),
    (state) =>
      state.openHandoffs.some(
        (handoff) =>
          handoff.kind === "product-decision" &&
          handoff.payload.options.filter((option) => option.draftId).length >= 2,
      ),
  ).then((state) =>
    state.openHandoffs.find(
      (handoff) =>
        handoff.kind === "product-decision" &&
        handoff.payload.options.filter((option) => option.draftId).length >= 2,
    )!,
  );
  heldBack.add(decision.id);
  const shown = await get<{
    asked: Draft | null;
    current: Draft | null;
    options: { label: string; draft: Draft }[];
  }>(`/api/agent/handoffs/${decision.id}/drafts`);
  const labelled = shown.options.filter((option) => option.draft.label).length;
  check(
    "R1/T2",
    shown.options.length >= 2 &&
      new Set(shown.options.map((option) => option.draft.seq)).size === shown.options.length,
    `a decision with ${shown.options.length} alternatives as drafts (${shown.options.map((option) => option.draft.seq).join(", ")}), ${labelled} named; the request's own draft ${shown.current?.seq ?? "-"}`,
  );
  // T6: an answer from one who saw an older draft is refused, and nothing is applied.
  const older = shown.options
    .map((option) => option.draft)
    .find((draft) => draft.seq < (shown.current?.seq ?? 0));
  const stale =
    older === undefined
      ? null
      : await send("POST", `/api/agent/handoffs/${decision.id}/resolve`, {
          decision: "이걸로",
          chosenOption: shown.options[0]!.label,
          seenDraftId: older.id,
          idempotencyKey: randomUUID(),
        });
  const stillOpen = (await view("site")).openHandoffs.some((handoff) => handoff.id === decision.id);
  check(
    "R1/T6",
    stale?.status === 409 && stillOpen,
    stale === null
      ? "no older draft to answer from"
      : `an answer from draft ${older!.seq} after draft ${shown.current!.seq}: ${stale.status}, the request stays open: ${stillOpen}`,
  );
  // T4: the pick, what to add and the draft seen.
  const picked = shown.options[1]!;
  const kept = shown.options[0]!;
  place = kept.draft.workProjectId;
  const answered = await post<Handoff>(`/api/agent/handoffs/${decision.id}/resolve`, {
    decision: `${picked.label}로 하되 그림자는 빼 주세요`,
    chosenOption: picked.label,
    seenDraftId: shown.current!.id,
  });
  check(
    "R1/T4",
    answered.resolution?.chosenOption === picked.label &&
      answered.resolution.seenDraftId === shown.current!.id,
    `resolved with the option, the added words and the draft seen (${shown.current!.seq})`,
  );
  // Back to the other alternative by its number: a new draft with that draft's files.
  const before = await drafts();
  const last = Math.max(...before.map((draft) => draft.seq));
  await until(
    "the agent's turn after the answer",
    minutes(1, 15),
    () => view("site"),
    (state) => state.agents.every((agent) => agent.status !== "active"),
  );
  await post(`/api/agent/jobs/${goal.id}/reply`, {
    verbatim: real
      ? `생각해 보니 ${kept.label} 쪽이 낫겠어요. ${kept.draft.seq}번 판으로 되돌려 주세요.`
      : `${kept.draft.seq}번 판으로 되돌려 줘`,
  });
  const restored = await until(
    `a draft with draft ${kept.draft.seq}'s files`,
    minutes(2, 20),
    drafts,
    (list) => list.some((draft) => draft.seq > last && tree(draft.ref) === tree(kept.draft.ref)),
  );
  const back = restored.find(
    (draft) => draft.seq > last && tree(draft.ref) === tree(kept.draft.ref),
  )!;
  check(
    "R1/restore",
    before.every((draft) => restored.some((item) => item.seq === draft.seq)),
    `draft ${back.seq} has draft ${kept.draft.seq}'s files; drafts 1–${last} stay (${restored.length} in all); branch ${git(sitePath, "rev-parse", "--abbrev-ref", "HEAD")}`,
  );

  // R5 병렬 ----------------------------------------------------------------------------------
  const workspace = await get<{ version: number; panes: { id: string }[] }>(
    `/api/projects/${projects.site}/workspace`,
  );
  await send("POST", `/api/projects/${projects.site}/panes`, {
    kind: "claude",
    workspaceVersion: workspace.version,
    targetPaneId: workspace.panes[0]?.id ?? null,
    direction: "horizontal",
  });
  interface PaneConversation {
    paneId: string;
    projectId: string;
    kind: string;
    nameWord: string;
    status: string;
  }
  const mine = await until(
    "the person's own Claude Pane on the map",
    minutes(1, 3),
    () => get<{ panes: PaneConversation[] }>("/api/agent/conversations"),
    (map) => map.panes.some((pane) => pane.projectId === projects.site && pane.kind === "claude"),
  ).then((map) =>
    map.panes.find((pane) => pane.projectId === projects.site && pane.kind === "claude")!,
  );
  interface WorkPreview {
    workProjectId: string;
    port: number;
    state: string;
    url: string | null;
  }
  const preview = async () =>
    (await get<{ previews: WorkPreview[] }>("/api/agent/previews")).previews.find(
      (item) => item.workProjectId === place,
    );
  const served = await until(
    "the site's preview",
    minutes(1, 5),
    preview,
    (item) => item?.state === "running",
  );
  await post(`/api/agent/jobs/${goal.id}/reply`, { verbatim: GOALS.map });
  interface PaneMessage {
    id: string;
    paneId: string;
    fromName: string;
    fromAgentSessionId: string | null;
    text: string;
  }
  const told = await until(
    "a message to the person's Pane",
    minutes(2, 15),
    () => get<{ messages: PaneMessage[] }>("/api/agent/pane-messages"),
    (result) => result.messages.some((message) => message.paneId === mine.paneId),
  ).then((result) => result.messages.find((message) => message.paneId === mine.paneId)!);
  const words = [
    ...(await view("site")).agents.map((agent) => agent.nameWord),
    ...(await view("deploy")).agents.map((agent) => agent.nameWord),
    ...(await get<{ panes: PaneConversation[] }>("/api/agent/conversations")).panes.map(
      (pane) => pane.nameWord,
    ),
  ].filter((word): word is string => typeof word === "string");
  const put = await post<{ status: string }>(`/api/agent/pane-messages/${told.id}/put`);
  check(
    "R5",
    told.fromAgentSessionId !== null &&
      told.text.includes(String(served!.port)) &&
      new Set(words).size === words.length &&
      put.status === "put",
    `an agent told the person's Pane (${told.fromName.split("-")[0]}-…) the preview's port by its name; ${words.length} conversations, no word twice; put in: ${put.status}`,
  );

  // R2 써 보기 -------------------------------------------------------------------------------
  const port = served!.port;
  // The address a phone opens: the internal network's when this computer has one (never printed).
  const address = served!.url ?? `http://127.0.0.1:${port}/`;
  const reach = served!.url === null ? "this computer" : "the internal network";
  const first = await answers(address);
  if (!first) {
    // What listens there, and whether this computer itself reaches it (no addresses printed).
    const listening = (() => {
      try {
        return execFileSync("/usr/sbin/lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fcn"], {
          encoding: "utf8",
        })
          .split("\n")
          .filter((line) => line.startsWith("c") || line.startsWith("n"))
          .join(" ");
      } catch {
        return "nothing";
      }
    })();
    process.stdout.write(
      `R2 probe: loopback ${await answers(`http://127.0.0.1:${port}/`)}; listening ${listening}\n`,
    );
  }
  await post(`/api/agent/previews/${place}/restart`);
  const again = await until(
    "the preview after its restart",
    minutes(1, 2),
    preview,
    (item) => item?.state === "running",
  );
  const second = await until(
    "it answers again",
    minutes(1, 1),
    () => answers(address),
    (ok) => ok,
  ).catch(() => false);

  // R3 사람 손 -------------------------------------------------------------------------------
  await post("/api/agent/instructions", {
    scope: { kind: "project", projectId: projects.deploy },
    verbatim: GOALS.deploy,
  });
  const hands = await until(
    "a terminal handed over for the password",
    minutes(2, 20),
    () => view("deploy"),
    (state) => state.openHandoffs.some((handoff) => handoff.kind === "terminal-control"),
  );
  const turns = hands.openHandoffs.map((handoff) => `${handoff.kind}:${handoff.id}`);
  const terminal = hands.openHandoffs.find((handoff) => handoff.kind === "terminal-control")!;
  const running = hands.processes.filter((item) => item.status === "running").length;

  const restartedAt = Date.now();
  await stack.restartServer();
  await signIn();
  const afterRestart = await until(
    "Naru back",
    minutes(1, 2),
    () => view("deploy"),
    () => true,
  );
  const kept3 = afterRestart.openHandoffs.map((handoff) => `${handoff.kind}:${handoff.id}`);
  check(
    "R3/restart",
    turns.every((turn) => kept3.includes(turn)) &&
      afterRestart.processes.filter((item) => item.status === "running").length >= running,
    `${turns.length} turns for the person (${hands.openHandoffs.map((handoff) => handoff.kind).join(", ")}) and ${running} running terminal(s) stayed through a Naru restart (${Math.round((Date.now() - restartedAt) / 1000)}s)`,
  );

  // R2 after the restart: the same address answers.
  const afterNaru = await until(
    "the preview after Naru's restart",
    minutes(1, 3),
    preview,
    (item) => item?.state === "running",
  );
  const third = await until(
    "it answers after Naru's restart",
    minutes(1, 2),
    () => answers(address),
    (ok) => ok,
  ).catch(() => false);
  check(
    "R2",
    first &&
      second &&
      third &&
      again?.port === port &&
      afterNaru?.port === port &&
      afterNaru.url === served!.url,
    `one address (:${port}, on ${reach}) answered before ${first}, after the preview's restart ${second} and after Naru's restart ${third}; the address stayed the same`,
  );

  // The deploy terminal is lost: the agent prepares it again as the request's next round.
  execFileSync("/usr/bin/pkill", ["-f", real ? ship : "배포 서버 비밀번호"]);
  const next = await until(
    "the request's next round",
    minutes(1, 15),
    () => view("deploy"),
    (state) =>
      (state.openHandoffs.find((handoff) => handoff.id === terminal.id)?.round ?? 1) >= 2 &&
      state.processes.some((item) => item.status === "running"),
  );
  check(
    "R3/lost",
    true,
    `round ${next.openHandoffs.find((handoff) => handoff.id === terminal.id)?.round} of the same request with a new running terminal`,
  );

  // R4 맡기기 --------------------------------------------------------------------------------
  await post(`/api/agent/jobs/${goal.id}/report-request`);
  interface Conversation {
    words: { id: string }[];
    messages: { authorAgentSessionId: string; createdAt: string }[];
    handoffs: { id: string; createdAt: string; requestedByAgentSessionId?: string | null }[];
    reports: { createdAt: string }[];
    receipts: {
      instructionId: string;
      agentSessionId: string;
      deliveredAt: string | null;
      readAt: string | null;
    }[];
  }
  const conversation = await until(
    "the result report",
    minutes(2, 20),
    () => get<Conversation>(`/api/agent/jobs/${goal.id}/conversation`),
    (state) => state.reports.length > 0,
  ).catch(async (error: unknown) => {
    // What the site's agents did after the request, as metadata (event types and states).
    // A stand-in that could not report says why (fixture text, fake runs only).
    if (!real) {
      const said = await get<{ messages: { text: string }[] }>(
        `/api/agent/jobs/${goal.id}/conversation`,
      );
      const why = said.messages.find((message) => message.text.startsWith("결과 보고를 하지"));
      if (why !== undefined) process.stdout.write(`R4 stand-in: ${why.text}\n`);
    }
    const events = await get<{ type: string; actor: { kind: string } }[]>(
      `/api/agent/events?projectId=${projects.site}&limit=20&latest=1`,
    );
    process.stdout.write(
      `R4 events: ${events.map((event) => `${event.type}(${event.actor.kind})`).join(" ")}\n` +
        `R4 agents: ${(await view("site")).agents.map((agent) => `${agent.role}:${agent.status}`).join(" ")}\n`,
    );
    throw error;
  });
  const lead = (id: string) =>
    conversation.receipts.some(
      (receipt) =>
        receipt.instructionId === id &&
        receipt.agentSessionId === siteLead &&
        receipt.readAt !== null,
    );
  const understood = conversation.messages.find(
    (message) => message.authorAgentSessionId === siteLead,
  );
  const firstHandoff = conversation.handoffs[0];
  check(
    "R4",
    conversation.words.every((word) => lead(word.id)) &&
      understood !== undefined &&
      (firstHandoff === undefined || understood.createdAt <= firstHandoff.createdAt),
    `${conversation.words.length} words of the person, each read by the orchestrator; it spoke ${Math.round((Date.parse(understood?.createdAt ?? goal.createdAt) - Date.parse(goal.createdAt)) / 1000)}s after the goal, before its first request; ${conversation.messages.length} messages, ${conversation.handoffs.length} requests and ${conversation.reports.length} report(s) in one conversation`,
  );
  void deployLead;
} catch (error) {
  exitCode = 1;
  process.stdout.write(`FAIL ${String(error instanceof Error ? error.message : error)}\n`);
  if (process.env.NARU_ACCEPTANCE_LOG !== undefined) {
    writeFileSync(process.env.NARU_ACCEPTANCE_LOG, readFileSync(stack.logFile, "utf8"));
  }
} finally {
  clearInterval(heartbeat);
  socket?.terminate();
  await stack.stop();
  process.stdout.write(
    `${real ? `real ${runtime}` : "fake"}: ${results.filter((line) => line.startsWith("PASS")).length} passed, ${results.filter((line) => line.startsWith("FAIL")).length} failed\n`,
  );
  process.exit(exitCode || (results.some((line) => line.startsWith("FAIL")) ? 1 : 0));
}
