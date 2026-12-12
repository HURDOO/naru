import type {
  AgentEvent,
  AgentSession,
  Handoff,
  HandoffAttachment,
} from "@naru/contracts/naru-agent/v1";
import {
  ROOM_LIMITS,
  TALK_ALL,
  TALK_PERSON,
  type MergeRequest,
  type RoomView,
  type Talk,
} from "@naru/contracts/naru-agent/v1/room";
import type { AgentWorking } from "./api";
import { liveActivity } from "./next-model";
import { requestPreview, mergePaused } from "./reading-model";

/** "13:54", or "방금" within a minute. */
export function clock(at: string): string {
  const time = new Date(at);
  if (Number.isNaN(time.getTime())) return "";
  const now = new Date();
  if (now.getTime() - time.getTime() < 60_000) return "방금";
  if (time.toDateString() !== now.toDateString())
    return time.toLocaleDateString("ko-KR", {
      month: "numeric",
      day: "numeric",
      ...(time.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    });
  return time.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
}

/** Rooms whose agents run now, one line each (시안 D: not cards). */
export function runningRooms(
  rooms: readonly RoomView[],
  working: ReadonlyMap<string, AgentWorking>,
): { readonly view: RoomView; readonly agent: AgentSession; readonly activity: string }[] {
  const rows: { view: RoomView; agent: AgentSession; activity: string }[] = [];
  for (const view of rooms) {
    if (view.completedAt !== null) continue;
    const agent = view.agents.find(
      (each) =>
        each.role !== "project-orchestrator" &&
        each.role !== "main-orchestrator" &&
        working.has(each.id),
    );
    if (agent === undefined) continue;
    rows.push({ view, agent, activity: liveActivity(working.get(agent.id)) ?? "일하는 중" });
  }
  return rows;
}

/**
 * The stream and rooms (AP-D092, 시안 D): which rooms are the person's turn and how a card shows,
 * the lines of a room and who said them to whom. Pure, so the screens stay thin.
 */

/** A room's name: what its worker called it, else the first line of the person's words. */
export function roomName(view: Pick<RoomView, "room" | "goal">): string {
  if (view.room.title !== null && view.room.title !== "") return view.room.title;
  const line =
    (view.goal.verbatim ?? "")
      .split("\n")
      .find((each) => each.trim() !== "")
      ?.trim() ?? "";
  return line.length > 40 ? `${line.slice(0, 39)}…` : line || "새 일";
}

/** Colors for projects' tiles, in the order projects are listed. */
const TILE_COLORS = ["#8ab4ff", "#c9a7ff", "#7fd1c7", "#e6c07b", "#9fd18b", "#f2a5c0", "#f2b38f"];

export function projectTile(
  projectId: string,
  projects: readonly { readonly id: string; readonly name: string }[],
): { readonly glyph: string; readonly color: string } {
  const index = Math.max(
    0,
    projects.findIndex((project) => project.id === projectId),
  );
  const name = projects[index]?.name ?? "?";
  return {
    glyph: (name.trim()[0] ?? "?").toUpperCase(),
    color: TILE_COLORS[index % TILE_COLORS.length]!,
  };
}

/** Why a room is the person's turn now; the first that applies leads its card. */
export type Turn =
  | { readonly kind: "request"; readonly at: string; readonly handoff: Handoff }
  | { readonly kind: "merge"; readonly at: string; readonly merge: MergeRequest }
  | { readonly kind: "limit"; readonly at: string; readonly by: string; readonly why: string }
  | { readonly kind: "exchanges"; readonly at: string; readonly talk: Talk | null }
  | { readonly kind: "report"; readonly at: string; readonly talk: Talk };

export interface RoomTurn {
  readonly turn: Turn;
  /** Other reasons it is the person's turn, behind the first. */
  readonly more: number;
  /** Visible for context or deferral, but the person cannot approve it yet. */
  readonly paused?: boolean;
  /** Who the card's input goes to; null when nobody (the whole room). */
  readonly speaker: string | null;
  /** Only a turn that needs a trip to the room carries a location hint. */
  readonly here: boolean;
}

/** Person-only requests show a "사람 손" tag (AP-D085); a terminal one is done in the room. */
export function handTag(handoff: Handoff): string | null {
  switch (handoff.kind) {
    case "terminal-control":
      return "사람 손 · 터미널";
    case "security-or-external":
    case "manual-test":
      return "사람 손";
    default:
      return null;
  }
}

/**
 * What a request's "자세히" opens under its card (F3): the words past the first paragraph the card
 * shows, the options with what each means, what to check and open, and what the agent prepared,
 * risks and keeps doing meanwhile. Only what the agent wrote; empty parts are left out.
 */
export interface RequestDetails {
  /** The whole request when the card shows only its first paragraph; else null. */
  readonly full: string | null;
  readonly round: number;
  readonly options: readonly {
    readonly label: string;
    readonly description: string;
    readonly recommended: boolean;
  }[];
  /** The recommendation when it says more than an option's name. */
  readonly recommendation: string | null;
  readonly checklist: readonly string[];
  readonly attachments: readonly HandoffAttachment[];
  readonly prepared: readonly string[];
  readonly risks: readonly string[];
  readonly continuing: readonly string[];
}

export function requestDetails(handoff: Handoff): RequestDetails {
  const payload = handoff.payload;
  const recommendation = payload.recommendation.trim();
  const names = new Set(payload.options.map((option) => option.label.trim()));
  const said = (list: readonly string[] | undefined) =>
    (list ?? []).map((each) => each.trim()).filter((each) => each !== "");
  return {
    full: requestPreview(handoff).more ? payload.reason : null,
    round: handoff.round ?? 1,
    options: payload.options.map((option) => ({
      label: option.label,
      description: option.description.trim(),
      recommended: recommendation.includes(option.label),
    })),
    recommendation: recommendation === "" || names.has(recommendation) ? null : recommendation,
    checklist: said(payload.checklist),
    attachments: payload.attachments ?? [],
    prepared: said(payload.preparedEnvironment),
    risks: said(payload.risks),
    continuing: said(payload.independentWorkToContinue),
  };
}

/** The person's last words in a room, and the agents' last words to the person. */
function lastWords(view: RoomView): {
  readonly person: Talk | null;
  readonly toPerson: Talk | null;
} {
  let person: Talk | null = null;
  let toPerson: Talk | null = null;
  for (const talk of view.talk) {
    if (talk.kind !== "say") continue;
    if (talk.authorAgentSessionId === null) person = talk;
    else if (talk.to.includes(TALK_PERSON)) toPerson = talk;
  }
  return { person, toPerson };
}

/** The person's last answer in a room: words, a request answered, or a merge decided. */
export interface PersonAct {
  readonly at: string;
  readonly to: readonly string[];
  readonly text: string;
}

export function lastPersonAct(view: RoomView): PersonAct | null {
  const acts: PersonAct[] = [];
  const { person } = lastWords(view);
  if (person !== null) acts.push({ at: person.createdAt, to: person.to, text: person.text });
  for (const handoff of view.handoffs) {
    if (handoff.status !== "resolved" || handoff.resolvedAt === null) continue;
    acts.push({
      at: handoff.resolvedAt,
      to: handoff.requestedBy.kind === "agent" ? [handoff.requestedBy.agentSessionId] : [],
      text: handoff.resolution?.decision ?? "답했어요",
    });
  }
  for (const merge of view.mergeRequests) {
    if (merge.person === null || merge.personAt === null) continue;
    acts.push({
      at: merge.personAt,
      to: merge.requestedBy === TALK_PERSON ? [] : [merge.requestedBy],
      text: merge.person === "approved" ? "합쳐도 돼요" : "아직 합치지 말아요",
    });
  }
  return acts.sort((left, right) => left.at.localeCompare(right.at)).at(-1) ?? null;
}

/**
 * Whether a room is the person's turn (AP-D092): an open request, a merge waiting for them, a
 * worker's ask past the limit, agents stopped at their limit of words, or every agent resting
 * after words to the person newer than the person's last.
 */
export function roomTurn(
  view: RoomView,
  working: (agentSessionId: string) => boolean,
): RoomTurn | null {
  const turns = roomTurns(view, working).filter((turn) => !turn.paused);
  const first = turns[0];
  return first === undefined ? null : { ...first, more: turns.length - 1 };
}

/** Keep each action visible, including every later intervention in the same room. */
export function roomTurns(
  view: RoomView,
  working: (agentSessionId: string) => boolean,
): RoomTurn[] {
  if (view.completedAt !== null || view.room.stoppedAt !== null) return [];
  const turns: Omit<RoomTurn, "more">[] = [];
  for (const handoff of view.handoffs) {
    if (handoff.status !== "open") continue;
    turns.push({
      turn: { kind: "request", at: handoff.updatedAt ?? handoff.createdAt, handoff },
      speaker: handoff.requestedBy.kind === "agent" ? handoff.requestedBy.agentSessionId : null,
      here: handoff.kind !== "terminal-control",
    });
  }
  for (const merge of view.mergeRequests) {
    if (merge.status !== "open" || merge.person !== null) continue;
    turns.push({
      turn: { kind: "merge", at: merge.createdAt, merge },
      paused: mergePaused(view, merge),
      speaker: merge.requestedBy === TALK_PERSON ? null : merge.requestedBy,
      here: true,
    });
  }
  const ask = view.room.limitAsk;
  if (ask !== null) {
    turns.push({
      turn: { kind: "limit", at: ask.at, by: ask.by, why: ask.why },
      speaker: ask.by,
      here: true,
    });
  }
  const { toPerson } = lastWords(view);
  const person = lastPersonAct(view);
  if (view.exchanges >= ROOM_LIMITS.exchanges) {
    const last = [...view.talk].reverse().find((talk) => talk.kind === "say") ?? null;
    turns.push({
      turn: { kind: "exchanges", at: last?.createdAt ?? view.room.createdAt, talk: last },
      speaker: null,
      here: true,
    });
  }
  const agents = view.agents.filter(
    (agent) => agent.role !== "project-orchestrator" && agent.role !== "main-orchestrator",
  );
  const resting = agents.every((agent) => !working(agent.id));
  if (
    turns.length === 0 &&
    resting &&
    toPerson !== null &&
    (person === null || toPerson.createdAt > person.at)
  ) {
    turns.push({
      turn: { kind: "report", at: toPerson.createdAt, talk: toPerson },
      speaker: toPerson.authorAgentSessionId,
      here: true,
    });
  }
  return turns.map((item) => ({ ...item, more: 0 })).sort(compareTurns);
}

export function compareTurns(a: RoomTurn, b: RoomTurn): number {
  const priority = ({ turn, paused }: RoomTurn) => {
    if (turn.kind === "report") return 4;
    if (paused) return 3;
    if (turn.kind !== "request") return 2;
    if (turn.handoff.payload.urgentReason) return 0;
    return turn.handoff.kind === "security-or-external" || turn.handoff.kind === "terminal-control"
      ? 1
      : 2;
  };
  return priority(a) - priority(b) || a.turn.at.localeCompare(b.turn.at);
}

/** A room the person just answered, folded to one line (AP-D092): to whom and what. */
export interface FoldedRoom {
  readonly view: RoomView;
  readonly to: readonly string[];
  readonly text: string;
  readonly at: string;
}

/**
 * Rooms where the person answered last (words, a request, a merge), newest last; answered cards
 * fold to these.
 */
export function foldedRooms(
  views: readonly RoomView[],
  turns: ReadonlyMap<string, RoomTurn | null>,
  since: number,
): FoldedRoom[] {
  const rows: FoldedRoom[] = [];
  for (const view of views) {
    if (
      turns.get(view.room.id) != null ||
      view.completedAt !== null ||
      view.mergeRequests.some((m) => m.status === "open" && m.person === null)
    )
      continue;
    const act = lastPersonAct(view);
    if (act === null || Date.parse(act.at) < since) continue;
    const { toPerson } = lastWords(view);
    if (toPerson !== null && toPerson.createdAt > act.at) continue;
    rows.push({ view, to: act.to, text: act.text, at: act.at });
  }
  return rows.sort((left, right) => left.at.localeCompare(right.at));
}

/** Who said it to whom, for a room line's header ("birch → flint", "flint → 나"). */
export interface TalkHeader {
  readonly from: string;
  readonly to: string;
  /** Words for the person: shown bright; agents' words to each other are dim (AP-D092). */
  readonly toMe: boolean;
  readonly mine: boolean;
}

/** Where the person's words stand in the room's order (AP-D095). */
export interface TalkPlacement {
  /** The moment they count from: when an agent first took them in, else when said. */
  readonly at: string;
  /** Agents still to take them in; while none did, the words wait at the end. */
  readonly waitingFor: readonly string[];
  /** No agent has taken them in yet: shown waiting, after everything said meanwhile. */
  readonly waiting: boolean;
}

/**
 * A busy agent takes the person's words with its next turn (AP-D011). Until one does, they wait at
 * the end of the room; then they stand where they were taken in, so what the agent said meanwhile
 * comes before them. Words without receipts (agents', older ones) stand where they were said.
 * Agents cleaned up since are not waited for.
 */
export function talkPlacement(
  talk: Talk,
  gone: (agentSessionId: string) => boolean,
): TalkPlacement {
  const receipts = (talk.receipts ?? []).filter((receipt) => !gone(receipt.agentSessionId));
  const taken = receipts
    .map((receipt) => receipt.deliveredAt)
    .filter((at): at is string => at !== null)
    .sort();
  const waitingFor = receipts
    .filter((receipt) => receipt.deliveredAt === null)
    .map((receipt) => receipt.agentSessionId);
  const waiting = taken.length === 0 && waitingFor.length > 0;
  return { at: taken[0] ?? talk.createdAt, waitingFor, waiting };
}

/**
 * The order key of a line (compared with `localeCompare`, which sorts punctuation before digits):
 * waiting words after every timestamp, in the order they were said.
 */
export function placementKey(placement: TalkPlacement, createdAt: string): string {
  return placement.waiting ? `9999-${createdAt}` : placement.at;
}

export function talkHeader(talk: Talk, nameOf: (agentSessionId: string) => string): TalkHeader {
  const mine = talk.authorAgentSessionId === null;
  const to = talk.to
    .map((who) => (who === TALK_PERSON ? "나" : who === TALK_ALL ? "모두" : nameOf(who)))
    .join(", ");
  return {
    from: talk.authorAgentSessionId === null ? "나" : nameOf(talk.authorAgentSessionId),
    to,
    toMe: talk.to.includes(TALK_PERSON) || talk.to.includes(TALK_ALL),
    mine,
  };
}

/** What a note of Naru's in a room says to the person. */
export function noteText(
  talk: Talk,
  view: RoomView,
  nameOf: (agentSessionId: string) => string,
): string {
  if (talk.text === "stopped") return "사람이 이 방을 멈췄어요";
  const review =
    /^(?:Naru called you to review task|Task) ([0-9a-f-]{36})(?:, which its worker moved to review\.| is in review again after its worker's changes\.)/u.exec(
      talk.text,
    );
  if (review) {
    const task = view.tasks.find((t) => t.task.id === review[1]);
    const label = talk.text.startsWith("Task") ? "재검토 요청" : "검토 요청";
    return task ? label + " · " + task.task.title : label;
  }
  const doc = /^document:(.+)$/u.exec(talk.text);
  if (doc !== null) {
    const document = view.documents.find((each) => each.id === doc[1]);
    return `문서 공유 · ${document?.title ?? "문서"}${document === undefined ? "" : ` · ${document.path}`}`;
  }
  const merge = /^merge:(.+)$/u.exec(talk.text);
  if (merge !== null) {
    const request = view.mergeRequests.find((each) => each.id === merge[1]);
    return request ? `합치기 요청 · ${request.note}` : "합치기 요청";
  }
  const answer = /^merge-(person|lead):(yes|no):/u.exec(talk.text);
  if (answer !== null) {
    const who = answer[1] === "person" ? "내가" : "내가 총괄 대신";
    return `${who} 합치기를 ${answer[2] === "yes" ? "허락했어요" : "미뤘어요"}`;
  }
  if (/^merged:/u.test(talk.text)) return "합쳤어요";
  if (talk.authorAgentSessionId !== null && talk.to.includes(TALK_PERSON)) {
    return `${nameOf(talk.authorAgentSessionId)}가 작업자를 하나 더 부르려 해요${talk.text === "" ? "" : ` · ${talk.text}`}`;
  }
  return talk.text;
}

/** One gray row in a room for what its agents did (AP-D092): Naru's record, not their words. */
export interface WorkRow {
  readonly id: string;
  readonly at: string;
  readonly who: string | null;
  readonly what: string;
}

const TASK_STATES: Readonly<Record<string, string>> = {
  pending: "기다림",
  ready: "시작 전",
  running: "하는 중",
  blocked: "막힘",
  review: "리뷰로",
  done: "끝남",
  failed: "실패",
  cancelled: "취소",
};

/** Room-related events as gray rows: tasks, branches, commits, reviews, previews, drafts. */
export function workRows(
  view: RoomView,
  events: readonly AgentEvent[],
  nameOf: (agentSessionId: string) => string,
): WorkRow[] {
  const tasks = new Map(view.tasks.map((item) => [item.task.id, item.task]));
  const agents = new Set(view.agents.map((agent) => agent.id));
  const who = (event: AgentEvent) =>
    event.actor.kind === "agent" ? nameOf(event.actor.agentSessionId) : null;
  const rows: WorkRow[] = [];
  for (const event of events) {
    const actor = event.actor.kind === "agent" ? event.actor.agentSessionId : null;
    const at = (event as AgentEvent & { readonly createdAt?: string }).createdAt;
    if (at === undefined) continue;
    const taskId =
      event.type === "task.created" || event.type === "task.updated"
        ? event.subjectId
        : event.correlationId;
    const task = taskId === null ? undefined : tasks.get(taskId);
    let what: string | null = null;
    switch (event.type) {
      case "task.created":
        if (task !== undefined) what = `작업 만듦 · ${task.title}`;
        break;
      case "task.updated":
        if (task !== undefined && typeof event.data.status === "string") {
          what = `${task.title} · ${TASK_STATES[event.data.status] ?? event.data.status}`;
        }
        break;
      case "artifact.published":
        if (task !== undefined) {
          what =
            event.data.kind === "branch"
              ? `작업 자리 만듦 · ${task.title}`
              : event.data.kind === "test-result"
                ? `시험 보고 · ${task.title}`
                : event.data.kind === "commit"
                  ? `커밋 · ${task.title}`
                  : `${String(event.data.kind)} 올림 · ${task.title}`;
        }
        break;
      case "review.submitted":
        if (task !== undefined) {
          const label =
            event.data.kind === "correctness"
              ? "정확성"
              : event.data.kind === "intent"
                ? "의도"
                : "작업";
          what = `${label} 검토 · ${event.data.verdict === "pass" ? "통과" : "수정 필요"}`;
        }
        break;
      case "shared_process.started":
        if (actor !== null && agents.has(actor)) what = "터미널에서 명령 실행";
        break;
      case "preview.started":
        if (actor !== null && agents.has(actor)) what = "미리보기 켬";
        break;
      case "draft.created":
        if (actor !== null && agents.has(actor)) what = "시안 판에 새 판";
        break;
      default:
        break;
    }
    if (what === null) continue;
    rows.push({ id: event.id, at, who: who(event), what });
  }
  return rows;
}

/** What the person's name for an agent is in a room: its word, with its project when another. */
export function memberLabel(
  agent: AgentSession,
  roomProjectId: string,
  projectName: (projectId: string | null) => string,
): string {
  const word = agent.nameWord ?? agent.id.slice(0, 6);
  return agent.projectId === roomProjectId ? word : `${word} · ${projectName(agent.projectId)}`;
}

/** Whom the composer speaks to first: the last agent that spoke to the person, else the first worker. */
export function defaultRecipient(view: RoomView): string | null {
  const { toPerson } = lastWords(view);
  if (toPerson?.authorAgentSessionId != null) {
    const author = view.agents.find((agent) => agent.id === toPerson.authorAgentSessionId);
    if (author !== undefined && author.role !== "project-orchestrator") return author.id;
  }
  return view.members[0]?.agentSessionId ?? null;
}
