import type {
  AgentSession,
  AgentTask,
  Handoff,
  JobMessage,
  PaneConversation,
} from "@naru/contracts/naru-agent/v1";
import type { InboxItem } from "./agent-model";
import type { AgentJob, AgentPendingApproval, AgentWorking } from "./api";
import { panePresence } from "./conversation-map";
import type { ConversationItem } from "./job-conversation";
import { jobCompleted, orderedTasks } from "./jobs-model";

// The new screen (시안 C): one list of conversations, a job as one conversation whose workers each
// keep one place that changes in place, and a live line of what each worker does now.

/** Orchestrators speak for the whole job in its main line; everyone else gets a thread. */
export function isOrchestrator(agent: AgentSession | undefined): boolean {
  return agent?.role === "project-orchestrator" || agent?.role === "main-orchestrator";
}

// The live line ---------------------------------------------------------------------------------

/** What an agent does now, in words read at a glance; null when its turn is not running. */
export function liveActivity(working: AgentWorking | undefined): string | null {
  if (working === undefined) return null;
  const activity = working.activity;
  if (activity === null) return "생각하는 중";
  const target = activity.target;
  const verb = toolVerb(activity.tool, target);
  const shown = shortTarget(activity.tool, target);
  return shown === null ? verb : `${verb} · ${shown}`;
}

function toolVerb(tool: string, target: string | null): string {
  const name = tool.toLowerCase();
  const command = (target ?? "").toLowerCase();
  if (name.startsWith("mcp__naru") || name.startsWith("naru")) return "Naru에 남기는 중";
  if (["bash", "exec_command", "shell", "local_shell", "run_command"].includes(name)) {
    if (/\b(test|vitest|jest|pytest|playwright)\b/u.test(command)) return "테스트를 돌리는 중";
    if (/\b(tsc|typecheck|lint|eslint|build)\b/u.test(command)) return "검사하는 중";
    return "명령을 실행하는 중";
  }
  if (["read", "view", "read_file", "notebookread"].includes(name)) return "읽는 중";
  if (
    ["edit", "multiedit", "write", "apply_patch", "notebookedit", "str_replace", "create"].includes(
      name,
    )
  ) {
    return "고치는 중";
  }
  if (["grep", "glob", "search", "find", "ls"].includes(name)) return "찾는 중";
  if (["webfetch", "websearch", "web_search", "fetch"].includes(name)) return "웹에서 찾는 중";
  if (["task", "agent"].includes(name)) return "다른 에이전트에게 맡기는 중";
  if (["todowrite", "update_plan"].includes(name)) return "할 일을 정리하는 중";
  return "작업하는 중";
}

/** A file by its last two parts, a command by its first words; nothing for Naru's own tools. */
function shortTarget(tool: string, target: string | null): string | null {
  if (target === null || target.trim() === "") return null;
  const name = tool.toLowerCase();
  if (name.startsWith("mcp__naru") || name.startsWith("naru")) return null;
  const text = target.trim();
  if (/^[\w./@-]+$/u.test(text) && text.includes("/")) {
    return text.split("/").filter(Boolean).slice(-2).join("/");
  }
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

// Long words --------------------------------------------------------------------------------------

export interface Folded {
  /** What shows first: up to two sentences, without headings, bold or list marks. */
  readonly short: string;
  /** Whether more is behind "자세히". */
  readonly folded: boolean;
}

const SHORT_SENTENCES = 2;
const SHORT_CHARACTERS = 180;

/**
 * The first two sentences of what an agent said (시안 C0). Naru never rewrites an agent's words;
 * a long message is folded instead, and the whole text stays one tap away.
 */
export function foldText(text: string): Folded {
  // A paragraph or a list item is one block; a line break inside a paragraph is not a stop.
  const blocks: string[] = [];
  let block: string[] = [];
  const close = (): void => {
    if (block.length > 0) blocks.push(block.join(" "));
    block = [];
  };
  for (const raw of text.split("\n")) {
    // A heading names a section and a table row is data; neither is something the agent said.
    if (/^\s{0,3}#{1,6}\s/u.test(raw) || /^\s*\|.*\|\s*$/u.test(raw)) {
      close();
      continue;
    }
    const item = /^\s*(?:[-*+]|\d+[.)])\s+/u.test(raw);
    const line = raw
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/u, "")
      .replace(/\*\*([^*]+)\*\*/gu, "$1")
      .replace(/__([^_]+)__/gu, "$1")
      .replace(/`([^`]+)`/gu, "$1")
      .trim();
    if (line === "") {
      close();
      continue;
    }
    if (item) close();
    block.push(line);
  }
  close();
  const flat = blocks.join(" ");
  // A sentence stops at a mark followed by a space or the end. A dot inside a file name, a
  // version or a path (TeamPage.tsx, v1.2) is part of the sentence.
  const sentences = blocks.flatMap((part) =>
    part.split(/(?<=[.!?。])\s+/u).filter((sentence) => sentence !== ""),
  );
  let short = sentences
    .slice(0, SHORT_SENTENCES)
    .map((sentence) => sentence.trim())
    .join(" ");
  if (short.length > SHORT_CHARACTERS) short = `${short.slice(0, SHORT_CHARACTERS - 1).trim()}…`;
  const folded =
    sentences.length > SHORT_SENTENCES ||
    short.length < flat.length ||
    text.split("\n").filter((line) => line.trim() !== "").length > 3;
  return { short, folded };
}

// A job's threads -------------------------------------------------------------------------------

export type HeadState =
  "approval" | "question" | "working" | "waiting" | "idle" | "done" | "stopped";

/** One worker's place in a job's conversation: it changes in place instead of piling up. */
export interface ThreadHead {
  readonly key: string;
  readonly agent: AgentSession | undefined;
  /** The task it shows; null for an agent that spoke without a task (a reviewer). */
  readonly task: AgentTask | null;
  /** The agent's other tasks in this job, shown as short lines under it. */
  readonly otherTasks: readonly AgentTask[];
  readonly state: HeadState;
  /** The agent's latest words in the job. */
  readonly last: JobMessage | undefined;
  /** How many times the agent spoke in the job. */
  readonly said: number;
  readonly questions: readonly Handoff[];
  readonly approvals: readonly AgentPendingApproval[];
  readonly live: string | null;
}

const TASK_RANK: Record<AgentTask["status"], number> = {
  running: 0,
  review: 1,
  blocked: 2,
  ready: 3,
  pending: 4,
  failed: 5,
  done: 6,
  cancelled: 7,
};

function requesterId(handoff: Handoff): string | null {
  return handoff.requestedBy.kind === "agent" ? handoff.requestedBy.agentSessionId : null;
}

/**
 * Every worker of a job with what it said, what it asks the person and what it does now. Workers
 * come in their first task's order; an agent with words but no task (a reviewer) comes after.
 */
export function threadHeads(input: {
  readonly job: AgentJob;
  readonly messages: readonly JobMessage[];
  readonly handoffs: readonly Handoff[];
  readonly agentById: (agentSessionId: string | null) => AgentSession | undefined;
  readonly approvals: readonly AgentPendingApproval[];
  readonly working: ReadonlyMap<string, AgentWorking>;
}): ThreadHead[] {
  const { job, messages, handoffs, agentById, approvals, working } = input;
  const tasks = orderedTasks(job).map((entry) => entry.task);
  const order: string[] = [];
  const tasksOf = new Map<string, AgentTask[]>();
  for (const task of tasks) {
    const id = task.assigneeAgentSessionId;
    if (id === null || isOrchestrator(agentById(id))) continue;
    if (!tasksOf.has(id)) {
      tasksOf.set(id, []);
      order.push(id);
    }
    tasksOf.get(id)!.push(task);
  }
  const spoken = (id: string) => !isOrchestrator(agentById(id));
  for (const message of messages) {
    const id = message.authorAgentSessionId;
    if (spoken(id) && !order.includes(id)) order.push(id);
  }
  for (const handoff of handoffs) {
    const id = requesterId(handoff);
    if (id !== null && spoken(id) && !order.includes(id)) order.push(id);
  }

  const heads: ThreadHead[] = [];
  for (const id of order) {
    const agent = agentById(id);
    const own = [...(tasksOf.get(id) ?? [])].sort(
      (left, right) =>
        TASK_RANK[left.status] - TASK_RANK[right.status] ||
        right.updatedAt.localeCompare(left.updatedAt),
    );
    const task = own[0] ?? null;
    const words = messages.filter((message) => message.authorAgentSessionId === id);
    const questions = handoffs.filter(
      (handoff) => handoff.status === "open" && requesterId(handoff) === id,
    );
    const asking = approvals.filter((approval) => approval.agentSessionId === id);
    const live = liveActivity(working.get(id));
    heads.push({
      key: `${id}:${task?.id ?? "talk"}`,
      agent,
      task,
      otherTasks: own.slice(1),
      state: headState({ task, live, questions, approvals: asking, agent }),
      last: words.at(-1),
      said: words.length,
      questions,
      approvals: asking,
      live,
    });
  }
  return heads;
}

function headState(input: {
  readonly task: AgentTask | null;
  readonly live: string | null;
  readonly questions: readonly Handoff[];
  readonly approvals: readonly AgentPendingApproval[];
  readonly agent: AgentSession | undefined;
}): HeadState {
  if (input.approvals.length > 0) return "approval";
  if (input.questions.length > 0) return "question";
  if (input.live !== null) return "working";
  if (input.agent?.status === "failed") return "stopped";
  const status = input.task?.status;
  if (status === "done") return "done";
  if (status === "failed" || status === "cancelled") return "stopped";
  if (status === "pending" || status === "ready" || status === "blocked") return "waiting";
  return "idle";
}

export function headStateLabel(state: HeadState): string {
  switch (state) {
    case "approval":
      return "허용 기다림";
    case "question":
      return "답 기다림";
    case "working":
      return "일하는 중";
    case "waiting":
      return "대기";
    case "idle":
      return "쉬는 중";
    case "done":
      return "끝남";
    case "stopped":
      return "멈춤";
  }
}

/**
 * The job's main line: the person, the orchestrator and what it reports. A worker's words and
 * questions live in its thread head instead, so several workers never interleave here.
 */
export function mainLine(
  items: readonly ConversationItem[],
  agentById: (agentSessionId: string | null) => AgentSession | undefined,
): ConversationItem[] {
  return items.filter((item) => {
    if (item.kind === "agent") return isOrchestrator(agentById(item.message.authorAgentSessionId));
    if (item.kind === "handoff") {
      const id = requesterId(item.handoff);
      return id === null || isOrchestrator(agentById(id));
    }
    return true;
  });
}

// The list of conversations -------------------------------------------------------------------

export type EntryState = "waiting" | "working" | "idle" | "done" | "stopped";

export interface ListEntry {
  readonly kind: "job" | "pane";
  /** The job's goal id or the Pane id. */
  readonly id: string;
  readonly projectId: string | null;
  readonly title: string;
  readonly sub: string | null;
  readonly state: EntryState;
  /** For ordering inside a project: newest first. */
  readonly at: string;
}

/** The job a waiting item belongs to, if any. */
export function itemJob(item: InboxItem, jobs: readonly AgentJob[]): string | null {
  switch (item.kind) {
    case "job":
      return item.job.goal.id;
    case "handoff":
      return item.handoff.jobGoalId ?? null;
    case "stall":
      return item.task?.originInstructionId ?? null;
    case "approval":
      return (
        jobs.find(
          (job) =>
            !jobCompleted(job) &&
            job.tasks.some((entry) => entry.task.assigneeAgentSessionId === item.agent.id),
        )?.goal.id ?? null
      );
    case "contract":
      return (
        [...jobs]
          .reverse()
          .find((job) => !jobCompleted(job) && goalProjectId(job) === item.projectId)?.goal.id ??
        null
      );
  }
}

/** The project a job was handed to; null for a goal given everywhere. */
export function goalProjectId(job: AgentJob): string | null {
  return job.goal.scope.kind === "global" ? null : job.goal.scope.projectId;
}

export function jobTitle(job: AgentJob): string {
  const text = (job.goal.verbatim ?? "잊은 지시").split("\n")[0]!.trim();
  return text.length > 48 ? `${text.slice(0, 47)}…` : text;
}

/**
 * Every job and every conversation the person opened, by project: what waits first, then what
 * works, newest first. Finished jobs stay, quieter, at the end of their project.
 */
export function listEntries(input: {
  readonly jobs: readonly AgentJob[];
  readonly inbox: readonly InboxItem[];
  readonly working: ReadonlyMap<string, AgentWorking>;
  readonly panes: readonly PaneConversation[];
}): ListEntry[] {
  const waitingJobs = new Set(
    input.inbox.map((item) => itemJob(item, input.jobs)).filter((id) => id !== null),
  );
  const entries: ListEntry[] = [];
  for (const job of input.jobs) {
    const done = jobCompleted(job);
    const agentIds = job.tasks.map((entry) => entry.task.assigneeAgentSessionId);
    const busy = agentIds.some((id) => id !== null && input.working.has(id));
    const total = job.tasks.length;
    const finished = job.tasks.filter((entry) => entry.task.status === "done").length;
    entries.push({
      kind: "job",
      id: job.goal.id,
      projectId: goalProjectId(job),
      title: jobTitle(job),
      sub: total === 0 ? null : `작업 ${total}개 중 ${finished}개 끝남`,
      state: done ? "done" : waitingJobs.has(job.goal.id) ? "waiting" : busy ? "working" : "idle",
      at: job.goal.createdAt,
    });
  }
  for (const pane of input.panes) {
    const presence = panePresence(pane);
    entries.push({
      kind: "pane",
      id: pane.paneId,
      projectId: pane.projectId,
      title: pane.title,
      sub: pane.roleLine ?? (pane.kind === "claude" ? "Claude" : "Codex"),
      state:
        presence === "waiting" || pane.waitingMessages > 0
          ? "waiting"
          : presence === "working"
            ? "working"
            : presence === "failed"
              ? "stopped"
              : "idle",
      at: pane.createdAt,
    });
  }
  const rank: Record<EntryState, number> = { waiting: 0, working: 1, idle: 2, stopped: 3, done: 4 };
  return entries.sort(
    (left, right) => rank[left.state] - rank[right.state] || right.at.localeCompare(left.at),
  );
}
