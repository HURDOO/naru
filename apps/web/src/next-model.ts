import type {
  AgentEvent,
  AgentSession,
  AgentTask,
  Handoff,
  JobMessage,
  PaneConversation,
} from "@naru/contracts/naru-agent/v1";
import type { InboxItem } from "./agent-model";
import type { AgentJob, AgentPendingApproval, AgentWorking, WorkPreviewView } from "./api";
import { panePresence } from "./conversation-map";
import type { ConversationItem } from "./job-conversation";
import { jobCompleted, orderedTasks } from "./jobs-model";

// The new screen (시안 C): one list of conversations, a job as one conversation whose workers each
// keep one place that changes in place, and a live line of what each worker does now.

/** Orchestrators speak for the whole job in its main line; everyone else gets a thread. */
export function isOrchestrator(agent: AgentSession | undefined): boolean {
  return agent?.role === "project-orchestrator" || agent?.role === "main-orchestrator";
}

/**
 * An orchestrator's name on the new screen (AP-D081, AP-D085): inside a job (`home` is the job's
 * project) its own is 총괄 and another project's "<project> 총괄". Outside a job no project is
 * the person's own, so every one carries its project's name. The project the old screen last
 * chose never decides it: opening another project's terminal there made it "ours" here.
 */
export function leadName(
  projectId: string | null,
  home: string | null | undefined,
  projectName: (projectId: string | null) => string,
): string {
  return home !== undefined && projectId === home ? "총괄" : `${projectName(projectId)} 총괄`;
}

// Whom the person's words go to ----------------------------------------------------------------

/** A 총괄 the person can write to in a job: its own, or one of a project it asked (AP-D077). */
export interface Recipient {
  /** The lead's agent session id, or `own` while the job's project has no 총괄 yet. */
  readonly key: string;
  /** The project the words go to; null only for the own 총괄 of a job given everywhere. */
  readonly projectId: string | null;
  /** Words that name it in what the person writes: its project's name and its name word. */
  readonly names: readonly string[];
}

/**
 * The other project's 총괄 the person names while writing (AP-D085): its project's name or its
 * name word, as a whole word ("production에게" counts, "productions" does not). Null when they
 * name none or several, or also name the job's own project or 총괄, since then they may be
 * talking about the other project to their own 총괄. The screen shows the guess on the chips
 * before anything is sent; the server never guesses from a project's name.
 */
export function addressedRecipient(
  text: string,
  own: Recipient,
  others: readonly Recipient[],
): string | null {
  const lowered = text.toLowerCase();
  const said = (recipient: Recipient) =>
    recipient.names.some((name) => {
      const word = name.trim().toLowerCase();
      if (word.length < 2) return false;
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "u").test(lowered);
    });
  if (said(own)) return null;
  const named = others.filter(said);
  return named.length === 1 ? named[0]!.key : null;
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

/**
 * Naru's own tools, by what each does: most of an orchestrator's calls are these, and one phrase
 * for all of them ("Naru에 남기는 중") said nothing about what it was doing.
 */
const NARU_VERBS: Readonly<Record<string, string>> = {
  get_applicable_user_instructions: "사람 말을 다시 읽는 중",
  get_delegated_work: "맡은 일을 읽는 중",
  get_project_state: "프로젝트 상태를 보는 중",
  get_task_detail: "작업을 살펴보는 중",
  get_merge_gate: "합칠 수 있는지 보는 중",
  get_handoff_status: "질문 상태를 보는 중",
  read_events: "새 소식을 읽는 중",
  list_agents: "작업자들을 살펴보는 중",
  list_projects: "프로젝트 목록을 보는 중",
  list_processes: "터미널 목록을 보는 중",
  list_conversations: "대화 지도를 읽는 중",
  list_previews: "미리보기를 보는 중",
  list_drafts: "판을 보는 중",
  create_plan: "계획을 세우는 중",
  create_task: "작업을 만드는 중",
  update_task: "작업을 고치는 중",
  spawn_agent: "작업자를 띄우는 중",
  delegate: "일을 맡기는 중",
  interrupt_agent: "작업자를 멈추는 중",
  create_worktree: "작업 브랜치를 만드는 중",
  merge_task: "합치는 중",
  start_run: "작업을 시작하는 중",
  finish_run: "작업을 마치는 중",
  report_progress: "진행을 알리는 중",
  post_job_message: "대화에 쓰는 중",
  report_job_result: "결과 보고를 쓰는 중",
  request_human_handoff: "물어볼 것을 쓰는 중",
  update_handoff: "확인 요청을 고치는 중",
  cancel_handoff: "질문을 거두는 중",
  propose_intent_contract: "의도 계약을 쓰는 중",
  propose_design_change: "설계 변경을 쓰는 중",
  submit_review: "리뷰를 쓰는 중",
  publish_artifact: "결과물을 올리는 중",
  start_preview: "미리보기를 띄우는 중",
  stack_draft: "판을 쌓는 중",
  start_process: "터미널을 여는 중",
  send_process_input: "터미널에 입력하는 중",
  read_process_screen: "터미널 화면을 보는 중",
  stop_process: "터미널을 멈추는 중",
  close_process: "터미널을 닫는 중",
  open_pane: "화면을 여는 중",
  talk_to_pane: "다른 대화에 말하는 중",
  set_my_role: "역할을 적는 중",
};

function toolVerb(tool: string, target: string | null): string {
  const name = tool.toLowerCase();
  const command = (target ?? "").toLowerCase();
  if (name.startsWith("mcp__naru") || name.startsWith("naru")) {
    // Both runners report an MCP call as "<server> <tool>" ("naru post_job_message").
    return NARU_VERBS[name.replace(/^(?:mcp__)?naru(?:__|[\s._]+)/u, "")] ?? "Naru를 쓰는 중";
  }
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
  /** What shows first: the agent's first paragraph, as written (markdown). */
  readonly lead: string;
  /** Whether more is behind "자세히". */
  readonly folded: boolean;
  /** The first paragraph alone is long: the screen shows its first lines and fades the rest. */
  readonly long: boolean;
}

/** About four lines of a bubble on a phone. */
const LONG_LEAD_CHARACTERS = 200;

const HEADING = /^\s{0,3}#{1,6}\s/u;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/u;
const FENCE = /^\s{0,3}(?:```|~~~)/u;
const TABLE_ROW = /^\s*\|.*\|\s*$/u;

/**
 * An agent's long words folded to their first paragraph (AP-D081). Naru never picks sentences out
 * of what an agent said or rewrites it; the agent writes that paragraph to be read first
 * (naru-orchestration, "Talking to the person"), and the whole text stays one tap away.
 *
 * The first paragraph runs to a blank line or to where a list, a heading, a table or code starts.
 * Headings before it are left out: they name a section, they are not something said.
 */
export function foldText(text: string): Folded {
  const lines = text.replace(/\r\n?/gu, "\n").split("\n");
  let start = 0;
  while (start < lines.length && (lines[start]!.trim() === "" || HEADING.test(lines[start]!))) {
    start += 1;
  }
  let end = start + 1;
  if (start < lines.length && FENCE.test(lines[start]!)) {
    while (end < lines.length && !FENCE.test(lines[end]!)) end += 1;
    end = Math.min(end + 1, lines.length);
  } else {
    const list = start < lines.length && LIST_ITEM.test(lines[start]!);
    for (; end < lines.length; end += 1) {
      const line = lines[end]!;
      if (line.trim() === "" || HEADING.test(line) || FENCE.test(line) || TABLE_ROW.test(line)) {
        break;
      }
      // A list after a paragraph is its details; a list that opens the message goes on while
      // its items (or their indented lines) do.
      if (list ? !LIST_ITEM.test(line) && !/^\s/u.test(line) : LIST_ITEM.test(line)) break;
    }
  }
  const lead = lines.slice(start, end).join("\n").trim();
  if (lead === "") return { lead: text.trim(), folded: false, long: false };
  const rest = lines.slice(end).join("\n").trim();
  const heading = lines.slice(0, start).some((line) => line.trim() !== "");
  const long = lead.length > LONG_LEAD_CHARACTERS;
  return { lead, folded: rest !== "" || heading || long, long };
}

// A job's threads -------------------------------------------------------------------------------

export type HeadState =
  "approval" | "question" | "working" | "waiting" | "blocked" | "idle" | "done" | "stopped";

/** One worker's place in a job's conversation: it changes in place instead of piling up. */
export interface ThreadHead {
  readonly key: string;
  readonly agent: AgentSession | undefined;
  /** The task it shows; null for an agent without a task of its own (a reviewer). */
  readonly task: AgentTask | null;
  /** What its place is about: its task, what it reviews, or the conversation. */
  readonly title: string;
  /** The agent's other tasks in this job, shown as short lines under it. */
  readonly otherTasks: readonly AgentTask[];
  readonly state: HeadState;
  /** The agent's latest words in the job (the record above keeps all of them in order). */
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
 * come in their first task's order; then the others its work went to (reviewers, AP-D085), so
 * what they do shows live even when they say nothing in the job; then anyone else who spoke.
 */
export function threadHeads(input: {
  readonly job: AgentJob;
  readonly messages: readonly JobMessage[];
  readonly handoffs: readonly Handoff[];
  readonly agentById: (agentSessionId: string | null) => AgentSession | undefined;
  readonly approvals: readonly AgentPendingApproval[];
  readonly working: ReadonlyMap<string, AgentWorking>;
  /** The agents the job's work went to, as the server knows them (AP-D085). */
  readonly members?: readonly string[];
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
  for (const id of input.members ?? []) {
    if (spoken(id) && agentById(id) !== undefined && !order.includes(id)) order.push(id);
  }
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
    // An agent started for a task it does not own reviews it, or helps with it.
    const about = task === null ? (tasks.find((each) => each.id === agent?.taskId) ?? null) : null;
    const title =
      task?.title ??
      (agent?.role === "reviewer"
        ? about === null
          ? "리뷰"
          : `리뷰 · ${about.title}`
        : (about?.title ?? "대화"));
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
      title,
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
  if (status === "blocked") return "blocked";
  if (status === "pending" || status === "ready") return "waiting";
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
    // Its task has not started: nothing runs yet, so there is no live line to show.
    case "waiting":
      return "시작 전";
    case "blocked":
      return "막힘";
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
  // The job's record keeps everyone's words in order (a worker's as one line); only a worker's open
  // question waits in its place below, and once answered it stays here as a line.
  return items.filter((item) => {
    if (item.kind !== "handoff" || item.handoff.status !== "open") return true;
    const id = requesterId(item.handoff);
    return id === null || isOrchestrator(agentById(id));
  });
}

/** A message as one line of the record: its first paragraph without markdown marks. */
export function oneLine(text: string): string {
  return foldText(text)
    .lead.replace(/^\s{0,3}#{1,6}\s+/gmu, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gmu, "")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/__([^_]+)__/gu, "$1")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
}

// New words in other jobs -----------------------------------------------------------------------

/** An agent's latest word in a job, as Naru's events tell it (AP-D085). */
export interface JobWord {
  readonly goalId: string;
  /** The event's place in Naru's record; later words have larger ones. */
  readonly seq: number;
  readonly kind: "message" | "report";
  /** The job message, for its words; null for a result report. */
  readonly messageId: string | null;
  readonly agentSessionId: string | null;
}

/** Each job's latest word from an agent: what it said there or its result report (AP-D085). */
export function latestJobWords(events: readonly AgentEvent[]): Map<string, JobWord> {
  const words = new Map<string, JobWord>();
  for (const event of events) {
    if (event.type !== "job.message" && event.type !== "job.reported") continue;
    if (event.actor.kind !== "agent") continue;
    if ((words.get(event.subjectId)?.seq ?? -1) > event.seq) continue;
    words.set(event.subjectId, {
      goalId: event.subjectId,
      seq: event.seq,
      kind: event.type === "job.message" ? "message" : "report",
      messageId: event.type === "job.message" ? (event.correlationId ?? null) : null,
      agentSessionId: event.actor.agentSessionId,
    });
  }
  return words;
}

/** What this device saw of the jobs' words (AP-D085). */
export interface SeenWords {
  /** Nothing up to here is new: when this device started keeping track. */
  readonly since: number;
  /** By job, the last word seen in it. */
  readonly jobs: Readonly<Record<string, number>>;
}

/**
 * The jobs with an agent's word this device has not seen, newest first (AP-D085). The job the
 * person is reading is never one of them. Naru judges nothing in the words: any word is new.
 */
export function unseenJobWords(
  words: ReadonlyMap<string, JobWord>,
  seen: SeenWords,
  reading: string | null,
): JobWord[] {
  return [...words.values()]
    .filter(
      (word) =>
        word.goalId !== reading && word.seq > Math.max(seen.since, seen.jobs[word.goalId] ?? 0),
    )
    .sort((left, right) => right.seq - left.seq);
}

/**
 * The device saw the job's words up to `seq`. The record keeps the jobs seen last; what it lets
 * go of moves `since`, so an old word never comes back as new.
 */
export function seeJobWords(seen: SeenWords, goalId: string, seq: number): SeenWords {
  if ((seen.jobs[goalId] ?? 0) >= seq) return seen;
  const jobs = Object.entries({ ...seen.jobs, [goalId]: seq }).sort(
    (left, right) => right[1] - left[1],
  );
  const dropped = jobs.slice(SEEN_JOBS_KEPT).map(([, at]) => at);
  return {
    since: Math.max(seen.since, ...dropped),
    jobs: Object.fromEntries(jobs.slice(0, SEEN_JOBS_KEPT)),
  };
}

const SEEN_JOBS_KEPT = 200;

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
  /** An agent said something here this device has not seen (AP-D085). */
  readonly fresh: boolean;
  /** For ordering inside a project: newest first. */
  readonly at: string;
}

/**
 * The job the screen opens on when the person has not picked one: the job this device had open
 * while it is still listed, else the open job the person spoke in last (jobs come newest first).
 */
export function startingJob(jobs: readonly AgentJob[], remembered: string | null): string | null {
  if (remembered !== null && jobs.some((job) => job.goal.id === remembered)) return remembered;
  return jobs.find((job) => !jobCompleted(job))?.goal.id ?? null;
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

/** Task states the server refuses to end a job with (AP-D036). */
const OPEN_TASKS: ReadonlySet<string> = new Set([
  "pending",
  "ready",
  "running",
  "blocked",
  "review",
]);

/**
 * Whether the person can end the job now (AP-D036): it is not ended, no task is open, no 총괄 is
 * in a turn that may add the next one (AP-D047), and something came back in this round: its
 * result, a task that moved, or, with nothing asked of the person, an answer in the conversation.
 * A reopened job's earlier tasks do not count, as in its stage (`jobStage`).
 */
export function jobEndable(
  job: AgentJob,
  input: {
    readonly deciding: boolean;
    /** When an agent last said something in the job's conversation, if ever. */
    readonly lastAnswerAt: string | null;
    /** Whether a question or check of the job waits for the person. */
    readonly asking: boolean;
  },
): boolean {
  if (jobCompleted(job) || input.deciding) return false;
  if (job.tasks.some((entry) => OPEN_TASKS.has(entry.task.status))) return false;
  if ((job.report ?? null) !== null) return true;
  const round = job.followUps?.at(-1)?.createdAt ?? null;
  const since = (at: string) => round === null || at > round;
  if (job.tasks.some((entry) => since(entry.task.updatedAt))) return true;
  return !input.asking && input.lastAnswerAt !== null && since(input.lastAnswerAt);
}

/** The previews of a job's work places (AP-D073), the one its result points to first. */
export function jobPreviews(
  previews: readonly WorkPreviewView[],
  job: AgentJob,
): WorkPreviewView[] {
  const check = job.report?.check;
  const pointed = check?.kind === "process" ? check.processId : null;
  const first = (preview: WorkPreviewView) =>
    pointed !== null && preview.processId === pointed ? 0 : 1;
  return previews
    .filter((preview) => job.projectIds.includes(preview.projectId))
    .sort((left, right) => first(left) - first(right));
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
  /** Jobs with words this device has not seen (AP-D085); their place in the list stays. */
  readonly fresh?: ReadonlySet<string>;
  /** For an agent at work, the task it was started for: a reviewer's counts for its job. */
  readonly agentById?: (agentSessionId: string | null) => AgentSession | undefined;
}): ListEntry[] {
  const waitingJobs = new Set(
    input.inbox.map((item) => itemJob(item, input.jobs)).filter((id) => id !== null),
  );
  const entries: ListEntry[] = [];
  for (const job of input.jobs) {
    const done = jobCompleted(job);
    const agentIds = job.tasks.map((entry) => entry.task.assigneeAgentSessionId);
    const taskIds = new Set(job.tasks.map((entry) => entry.task.id));
    const busy =
      agentIds.some((id) => id !== null && input.working.has(id)) ||
      [...input.working.keys()].some((id) => {
        const taskId = input.agentById?.(id)?.taskId ?? null;
        return taskId !== null && taskIds.has(taskId);
      });
    const total = job.tasks.length;
    const finished = job.tasks.filter((entry) => entry.task.status === "done").length;
    entries.push({
      kind: "job",
      id: job.goal.id,
      projectId: goalProjectId(job),
      title: jobTitle(job),
      sub: total === 0 ? null : `작업 ${total}개 중 ${finished}개 끝남`,
      state: done ? "done" : waitingJobs.has(job.goal.id) ? "waiting" : busy ? "working" : "idle",
      fresh: input.fresh?.has(job.goal.id) ?? false,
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
      fresh: false,
      at: pane.createdAt,
    });
  }
  const rank: Record<EntryState, number> = { waiting: 0, working: 1, idle: 2, stopped: 3, done: 4 };
  return entries.sort(
    (left, right) => rank[left.state] - rank[right.state] || right.at.localeCompare(left.at),
  );
}
