import { z } from "zod";

/**
 * Naru Agent Platform v1 contract. See docs/agent-platform-v0/ARCHITECTURE.md §2 and DECISIONS
 * AP-D002 (what is stored verbatim) and AP-D005 (writer layers).
 */
export const NARU_AGENT_CONTRACT_VERSION = 1 as const;

export const NARU_AGENT_LIMITS = {
  instructionCharacters: 32_000,
  freeTextCharacters: 8_000,
  titleCharacters: 200,
  listItems: 64,
  listItemCharacters: 1_000,
  referenceCharacters: 1_024,
  eventReadLimit: 500,
} as const;

const Id = z.string().uuid();
export const AgentIdSchema = Id;
export const IdempotencyKeySchema = z.string().uuid();

const Title = z.string().trim().min(1).max(NARU_AGENT_LIMITS.titleCharacters);
const FreeText = z.string().max(NARU_AGENT_LIMITS.freeTextCharacters);
const TextList = z
  .array(z.string().trim().min(1).max(NARU_AGENT_LIMITS.listItemCharacters))
  .max(NARU_AGENT_LIMITS.listItems);
const Reference = z.string().trim().min(1).max(NARU_AGENT_LIMITS.referenceCharacters);
const Timestamp = z.string().datetime();

export const ActorKindSchema = z.enum(["human", "agent", "system"]);
export const ActorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("human") }),
  z.strictObject({ kind: z.literal("agent"), agentSessionId: Id }),
  z.strictObject({ kind: z.literal("system") }),
]);
export type Actor = z.infer<typeof ActorSchema>;

export const AgentRoleSchema = z.enum([
  "main-orchestrator",
  "project-orchestrator",
  "worker",
  "reviewer",
  "specialist",
]);
export type AgentRole = z.infer<typeof AgentRoleSchema>;

/** `antigravity`: workers, specialists and reviewers only, driven over ACP (AP-D094). */
export const AgentRuntimeSchema = z.enum(["codex", "claude", "opencode", "antigravity"]);
export type AgentRuntime = z.infer<typeof AgentRuntimeSchema>;

/** Only levels proven for the installed runtime may be recorded (INV-03, V04/V05). */
export const ObservationLevelSchema = z.enum(["none", "lifecycle", "transcript", "pty"]);
export const ConversationWriterSchema = z.enum(["none", "gui", "tui", "orchestrator"]);
export const AgentSessionStatusSchema = z.enum([
  "starting",
  "active",
  "idle",
  "stopped",
  "failed",
  "unknown",
]);

export const InstructionScopeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("global") }),
  z.strictObject({ kind: z.literal("project"), projectId: Id }),
  z.strictObject({ kind: z.literal("task"), projectId: Id, taskId: Id }),
  z.strictObject({ kind: z.literal("agent"), projectId: Id.nullable(), agentSessionId: Id }),
]);
export type InstructionScope = z.infer<typeof InstructionScopeSchema>;

/**
 * Where a verbatim instruction entered Naru (AP-D002): Naru UI, a person typing in a managed TUI,
 * an agent's MCP delegation, or a native Claude message authorized by the Naru bridge (AP-D015).
 */
export const InstructionChannelSchema = z.enum(["naru-ui", "tui", "mcp", "native-message"]);

export const InstructionSchema = z.strictObject({
  id: Id,
  scope: InstructionScopeSchema,
  author: ActorSchema,
  channel: InstructionChannelSchema,
  /** Root human instruction; required for agent-authored delegations, null for human roots. */
  originUserInstructionId: Id.nullable(),
  supersedesId: Id.nullable(),
  /** Null after the user explicitly forgot this instruction (tombstone keeps references valid). */
  verbatim: z.string().max(NARU_AGENT_LIMITS.instructionCharacters).nullable(),
  forgottenAt: Timestamp.nullable(),
  createdAt: Timestamp,
});
export type Instruction = z.infer<typeof InstructionSchema>;

export const IntentContractBodySchema = z.strictObject({
  principles: TextList,
  allowedChoices: TextList,
  requireApprovalIf: TextList,
  forbidden: TextList,
});
export const IntentContractStatusSchema = z.enum(["proposed", "approved", "superseded"]);
export const IntentContractSchema = z.strictObject({
  id: Id,
  projectId: Id,
  version: z.number().int().positive(),
  status: IntentContractStatusSchema,
  body: IntentContractBodySchema,
  sourceInstructionId: Id,
  approvedByHandoffId: Id.nullable(),
  createdAt: Timestamp,
});
export type IntentContract = z.infer<typeof IntentContractSchema>;

export const PlanStatusSchema = z.enum(["draft", "active", "superseded"]);
export const PlanSchema = z.strictObject({
  id: Id,
  projectId: Id,
  version: z.number().int().positive(),
  status: PlanStatusSchema,
  ownerAgentSessionId: Id.nullable(),
  summary: FreeText,
  intentContractId: Id.nullable(),
  createdAt: Timestamp,
});
export type Plan = z.infer<typeof PlanSchema>;

export const AgentTaskStatusSchema = z.enum([
  "pending",
  "ready",
  "running",
  "blocked",
  "review",
  "done",
  "failed",
  "cancelled",
]);
export type AgentTaskStatus = z.infer<typeof AgentTaskStatusSchema>;

export const AgentTaskSchema = z.strictObject({
  id: Id,
  projectId: Id,
  planId: Id.nullable(),
  title: Title,
  purpose: FreeText,
  completionCriteria: TextList,
  status: AgentTaskStatusSchema,
  priority: z.number().int().min(0).max(1_000),
  assigneeAgentSessionId: Id.nullable(),
  originInstructionId: Id,
  intentContractId: Id.nullable(),
  dependsOn: z.array(Id).max(NARU_AGENT_LIMITS.listItems),
  revision: z.number().int().positive(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type AgentTask = z.infer<typeof AgentTaskSchema>;

export const RunStatusSchema = z.enum([
  "starting",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "unknown",
]);
export const RunSchema = z.strictObject({
  id: Id,
  taskId: Id,
  agentSessionId: Id.nullable(),
  runtime: AgentRuntimeSchema,
  model: z.string().max(200).nullable(),
  status: RunStatusSchema,
  attempt: z.number().int().positive(),
  errorClass: z.string().max(80).nullable(),
  summary: FreeText.nullable(),
  startedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
});
export type Run = z.infer<typeof RunSchema>;

export const AgentLaunchModeSchema = z.enum(["runner", "tui"]);
export type AgentLaunchMode = z.infer<typeof AgentLaunchModeSchema>;

/** A word from Naru's list of agent names (AP-D070); a number follows only when the list ran out. */
export const AgentNameWordSchema = z
  .string()
  .regex(/^[a-z][a-z0-9]*$/)
  .max(24);

/** A conversation's role in one line (AP-D080), e.g. "배포 준비". */
export const RoleLineSchema = z.string().trim().min(1).max(80);

export const AgentSessionSchema = z.strictObject({
  id: Id,
  projectId: Id.nullable(),
  role: AgentRoleSchema,
  runtime: AgentRuntimeSchema,
  /** Runtime-owned conversation identity (Codex thread, Claude session, OpenCode session). */
  runtimeSessionRef: Reference.nullable(),
  parentAgentSessionId: Id.nullable(),
  native: z.boolean(),
  observation: ObservationLevelSchema,
  conversationWriter: ConversationWriterSchema,
  humanHoldSince: Timestamp.nullable(),
  status: AgentSessionStatusSchema,
  /** Naru Pane whose Host PTY runs this agent (runner console or TUI); null until launched. */
  paneId: Id.nullable(),
  /** `runner`: Chat through the SDK runner. `tui`: the runtime's own TUI in the Pane (AP-D011). */
  launchMode: AgentLaunchModeSchema,
  /** When the person cleaned up this stopped agent (AP-D033); its records stay. Absent before. */
  retiredAt: Timestamp.nullable().optional(),
  /** The task it was started for (AP-D049); it belongs to that task's job. Absent before. */
  taskId: Id.nullable().optional(),
  /** The Naru-made worktree it works in, fixed at its start (AP-D049); null works in its project. */
  workProjectId: Id.nullable().optional(),
  /**
   * The word of its name `project-word` (AP-D070), unique among agents not cleaned up, so the word
   * alone names it. Absent before.
   */
  nameWord: AgentNameWordSchema.nullable().optional(),
  /** What it is for, in one line (AP-D080): written by who started it, edited by the person. */
  roleLine: RoleLineSchema.nullable().optional(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type AgentSession = z.infer<typeof AgentSessionSchema>;

export const HandoffKindSchema = z.enum([
  "design-deviation",
  "product-decision",
  "manual-test",
  "terminal-control",
  "security-or-external",
]);
export const HandoffOptionSchema = z.strictObject({
  label: Title,
  description: FreeText,
  /** An alternative shown as a draft of the work place (AP-D079); absent for a plain option. */
  draftId: Id.optional(),
});
/** A relative path inside a project or worktree: no root, no `..`, no backslash or control. */
const RelativePath = Reference.refine(
  (path) =>
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.split("/").includes("..") &&
    ![...path].some((character) => character.charCodeAt(0) < 0x20),
  "A relative path inside the work location.",
);
/** Something the person looks at for a check request (AP-D050). */
export const HandoffAttachmentSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("process"), processId: Id, label: Title.optional() }),
  z.strictObject({ kind: z.literal("file"), path: RelativePath, label: Title.optional() }),
  z.strictObject({ kind: z.literal("doc"), path: RelativePath, label: Title.optional() }),
  z.strictObject({
    kind: z.literal("url"),
    url: Reference.url().refine((url) => /^https?:\/\//iu.test(url), "http or https only."),
    label: Title.optional(),
  }),
]);
export type HandoffAttachment = z.infer<typeof HandoffAttachmentSchema>;
export const HANDOFF_ATTACHMENT_LIMIT = 8;

/** Observed outcomes described by the requester. They never count as review verdicts. */
export const HandoffObservationSchema = z.strictObject({
  check: Title,
  result: Title,
  outcome: z.enum(["pass", "problem", "info"]),
});

/** SOURCE_SPEC §9.2: a handoff must carry a prepared question, never a bare "what now?". */
export const HandoffPayloadSchema = z.strictObject({
  reason: z.string().trim().min(1).max(NARU_AGENT_LIMITS.freeTextCharacters),
  blockingTaskIds: z.array(Id).max(NARU_AGENT_LIMITS.listItems),
  observations: z.array(HandoffObservationSchema).max(6).optional(),
  urgentReason: Title.optional(),
  independentWorkToContinue: TextList,
  options: z.array(HandoffOptionSchema).max(8),
  recommendation: z.string().trim().min(1).max(NARU_AGENT_LIMITS.freeTextCharacters),
  risks: TextList,
  preparedEnvironment: TextList,
  resumeCondition: z.string().trim().min(1).max(NARU_AGENT_LIMITS.freeTextCharacters),
  /** What to look at, for reference only: checking items does not proceed (AP-D050). */
  checklist: TextList.optional(),
  attachments: z.array(HandoffAttachmentSchema).max(HANDOFF_ATTACHMENT_LIMIT).optional(),
});
export type HandoffPayload = z.infer<typeof HandoffPayloadSchema>;
export const HandoffStatusSchema = z.enum(["open", "resolved", "cancelled"]);
export const HandoffResolutionSchema = z.strictObject({
  decision: z.string().trim().min(1).max(NARU_AGENT_LIMITS.instructionCharacters),
  chosenOption: Title.nullable(),
  /** The draft the person looked at when they answered (AP-D079); absent before. */
  seenDraftId: Id.nullable().optional(),
  /** The immutable alternative picked in this round. It can predate the draft on screen. */
  chosenDraftId: Id.optional(),
  seenRound: z.number().int().positive().optional(),
});
export const HandoffSchema = z.strictObject({
  id: Id,
  projectId: Id.nullable(),
  kind: HandoffKindSchema,
  status: HandoffStatusSchema,
  requestedBy: ActorSchema,
  payload: HandoffPayloadSchema,
  resolution: HandoffResolutionSchema.nullable(),
  /** The job it belongs to (AP-D050); null for one outside any job. Absent before. */
  jobGoalId: Id.nullable().optional(),
  /** 1, then one more each time its agent updates it after feedback (AP-D050). */
  round: z.number().int().positive().optional(),
  /**
   * The version the person checks (AP-D079): the draft of the requester's work place taken when
   * it asked or sent its next round. Null without one; absent before.
   */
  draftId: Id.nullable().optional(),
  createdAt: Timestamp,
  /** When its agent last updated it; null before any update. */
  updatedAt: Timestamp.nullable().optional(),
  resolvedAt: Timestamp.nullable(),
});
export type Handoff = z.infer<typeof HandoffSchema>;

/** An http or https address. */
const HttpUrl = Reference.url().refine((url) => /^https?:\/\//iu.test(url), "http or https only.");
/** A path on the result's address, such as `/tags/astro`. */
const UrlPath = z
  .string()
  .trim()
  .min(1)
  .max(NARU_AGENT_LIMITS.referenceCharacters)
  .refine(
    (path) =>
      path.startsWith("/") &&
      !path.startsWith("//") &&
      ![...path].some((character) => character.charCodeAt(0) < 0x21),
    "A path starting with /.",
  );

/**
 * Who can open a result's address (AP-D053), as Naru reads it from the address: the internal
 * network (a private IPv4, the default), only this computer, devices on the tailnet, or elsewhere.
 */
export const JobReportReachSchema = z.enum(["lan", "local", "tailnet", "other"]);
export type JobReportReach = z.infer<typeof JobReportReachSchema>;
/** Why the result is checked another way than the default, in the person's language. */
const CheckNote = z.string().trim().min(1).max(NARU_AGENT_LIMITS.listItemCharacters);

/**
 * Where the person opens a job's result (AP-D052, AP-D053). By default the merged result served by
 * a shared process on the internal network; the orchestrator may open it only on this computer or
 * on the tailnet when the project needs it, with a note. Naru makes a process's address and checks
 * that every address answers before the report is recorded.
 */
export const JobReportCheckSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("process"),
    processId: Id,
    path: UrlPath.optional(),
    url: HttpUrl,
    reach: JobReportReachSchema,
    note: CheckNote.optional(),
  }),
  z.strictObject({
    kind: z.literal("url"),
    url: HttpUrl,
    reach: JobReportReachSchema,
    note: CheckNote.optional(),
  }),
  z.strictObject({ kind: z.literal("command"), command: Reference, note: CheckNote.optional() }),
  z.strictObject({ kind: z.literal("file"), path: RelativePath, note: CheckNote.optional() }),
]);
export type JobReportCheck = z.infer<typeof JobReportCheckSchema>;

/** One step of the test the reporting agent recommends: what to do, where, and what to expect. */
export const JobTestStepSchema = z.strictObject({
  action: z.string().trim().min(1).max(NARU_AGENT_LIMITS.listItemCharacters),
  /** A path on the check address, or a whole http(s) address. */
  link: z.union([UrlPath, HttpUrl]).optional(),
  expect: z.string().trim().min(1).max(NARU_AGENT_LIMITS.listItemCharacters),
});
export type JobTestStep = z.infer<typeof JobTestStepSchema>;
export const JOB_TEST_STEP_LIMIT = 12;
export const JOB_DECISION_LIMIT = 6;

/**
 * An orchestrator's result report for one round of a job (AP-D052), in the order the person reads
 * it. Decisions it asked the person are product-decision handoffs of the job.
 */
export const JobReportSchema = z.strictObject({
  id: Id,
  goalId: Id,
  round: z.number().int().positive(),
  reportedBy: Id,
  summary: z.string().trim().min(1).max(NARU_AGENT_LIMITS.freeTextCharacters),
  check: JobReportCheckSchema,
  /** When Naru saw the check address answer; null for a command or a file. */
  checkedAt: Timestamp.nullable(),
  testFlow: z.array(JobTestStepSchema).min(1).max(JOB_TEST_STEP_LIMIT),
  changed: TextList,
  verified: TextList,
  notes: TextList,
  decisionHandoffIds: z.array(Id).max(JOB_DECISION_LIMIT),
  createdAt: Timestamp,
});
export type JobReport = z.infer<typeof JobReportSchema>;

/**
 * What an agent said to the person in a job's conversation (AP-D069), verbatim: what it understood,
 * its plan, how the work goes. The person's words in it are the job's user instructions.
 */
export const JobMessageSchema = z.strictObject({
  id: Id,
  goalId: Id,
  authorAgentSessionId: Id,
  text: z.string().trim().min(1).max(NARU_AGENT_LIMITS.instructionCharacters),
  createdAt: Timestamp,
});
export type JobMessage = z.infer<typeof JobMessageSchema>;

/**
 * Whether an instruction reached an agent (AP-D069), as Naru saw it: a turn of the agent started with
 * it (delivered) and one of its tool calls returned it (read). Not what the agent says about it.
 */
export const InstructionReceiptSchema = z.strictObject({
  instructionId: Id,
  agentSessionId: Id,
  deliveredAt: Timestamp.nullable(),
  readAt: Timestamp.nullable(),
});
export type InstructionReceipt = z.infer<typeof InstructionReceiptSchema>;

/**
 * When the person's answer to a request reached the requesting agent's turn and when that agent
 * read it with `get_handoff_status` (AP-D074, T7), as Naru saw it.
 */
export const HandoffReceiptSchema = z.strictObject({
  handoffId: Id,
  agentSessionId: Id,
  deliveredAt: Timestamp.nullable(),
  readAt: Timestamp.nullable(),
});
export type HandoffReceipt = z.infer<typeof HandoffReceiptSchema>;

export const ReviewKindSchema = z.enum(["correctness", "intent"]);
export const ReviewVerdictSchema = z.enum(["pass", "needs-changes", "fail"]);
export const ReviewSchema = z.strictObject({
  id: Id,
  taskId: Id,
  runId: Id.nullable(),
  reviewerAgentSessionId: Id.nullable(),
  kind: ReviewKindSchema,
  verdict: ReviewVerdictSchema,
  findings: FreeText,
  /** Room review evidence. Older reviews need a new check before a room can merge. */
  reviewedCommit: z
    .string()
    .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u)
    .optional(),
  intentVersion: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  createdAt: Timestamp,
});
export type Review = z.infer<typeof ReviewSchema>;

export const ArtifactKindSchema = z.enum([
  "commit",
  "branch",
  "file",
  "test-result",
  "document",
  "url",
  "report",
]);
export const ArtifactSchema = z.strictObject({
  id: Id,
  taskId: Id,
  runId: Id.nullable(),
  kind: ArtifactKindSchema,
  reference: Reference,
  summary: FreeText.nullable(),
  exitCode: z.number().int().nullable(),
  createdAt: Timestamp,
});
export type Artifact = z.infer<typeof ArtifactSchema>;

export const AgentEventTypeSchema = z.enum([
  "instruction.created",
  "instruction.forgotten",
  "instruction.delivered",
  "intent_contract.proposed",
  "intent_contract.approved",
  "plan.created",
  "task.created",
  "task.updated",
  "run.started",
  "run.progress",
  "run.finished",
  "agent_session.registered",
  "agent_session.updated",
  "agent_session.hold_started",
  "agent_session.hold_released",
  "handoff.requested",
  "handoff.updated",
  "handoff.resolved",
  "handoff.cancelled",
  "review.submitted",
  "artifact.published",
  "shared_process.started",
  "shared_process.updated",
  "shared_process.hold_started",
  "shared_process.hold_released",
  /** Naru saw no progress on open work (AP-D034): first the orchestrator, then the person. */
  "project.stalled",
  /** The person completed a job, or reopened it for another round (AP-D036). */
  "job.completed",
  "job.reopened",
  /** An orchestrator reported a job's result for the person to check (AP-D052). */
  "job.reported",
  /** A job's work is done without a result report: Naru, or the person, asks for one (AP-D052). */
  "job.report_requested",
  /** The person asked for changes to a job that is still open (AP-D052). */
  "job.follow_up",
  /** An agent said something to the person in a job's conversation (AP-D069). */
  "job.message",
  /**
   * A project changed outside its agents' turns (AP-D071): commits, a branch move or files in git
   * status that none of its agents made. Its orchestrator reads it before it goes on.
   */
  "project.changed_outside",
  /** A work place's preview was started on its fixed port, or turned off (AP-D073). */
  "preview.started",
  "preview.stopped",
  /** Naru stopped starting a preview that keeps ending right after it starts (AP-D073, T10). */
  "preview.failed",
  /** A work place's draft was stacked (AP-D078). */
  "draft.created",
]);
export type AgentEventType = z.infer<typeof AgentEventTypeSchema>;

/** Why open work stands still (AP-D034); the person's screens word it. */
export const StallCauseSchema = z.enum([
  "orchestrator-down",
  "no-review",
  "assignee-down",
  "unassigned",
  "assignee-idle",
  "blocked",
  "no-activity",
  /** The person's words in a job reached no turn that read them (AP-D069). */
  "not-read",
]);
export type StallCause = z.infer<typeof StallCauseSchema>;

/** A project whose open work stands still, as the screens show it (AP-D034). */
export const ProjectStallSchema = z.strictObject({
  /** `orchestrator`: Naru woke the orchestrator; `person`: it is still stuck, so the person sees it. */
  stage: z.enum(["orchestrator", "person"]),
  since: Timestamp,
  cause: StallCauseSchema,
  taskId: Id.nullable(),
  /** Minutes without progress when it was last noticed. */
  minutes: z.number().int().nonnegative(),
  /** The last progress before it stood still, so screens can count up from it. */
  lastProgressAt: Timestamp.nullable(),
});
export type ProjectStall = z.infer<typeof ProjectStallSchema>;

const EventDataValue = z.union([z.string().max(200), z.number(), z.boolean(), z.null()]);
/** Events carry references and enums only; content stays in its domain row (AP-D002). */
export const AgentEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  id: Id,
  type: AgentEventTypeSchema,
  projectId: Id.nullable(),
  actor: ActorSchema,
  subjectId: Id,
  correlationId: Id.nullable(),
  data: z.record(z.string().max(64), EventDataValue),
  createdAt: Timestamp,
});
export type AgentEvent = z.infer<typeof AgentEventSchema>;

export const AgentPlatformErrorCodeSchema = z.enum([
  "AGENT_NOT_FOUND",
  "AGENT_SCOPE_DENIED",
  "AGENT_ROLE_DENIED",
  "AGENT_HELD_BY_HUMAN",
  "AGENT_REVISION_STALE",
  "AGENT_IDEMPOTENCY_CONFLICT",
  "AGENT_INVALID_REFERENCE",
  "AGENT_INVALID_STATE",
  "AGENT_DEPENDENCY_CYCLE",
  "AGENT_RUNTIME_UNAVAILABLE",
  "AGENT_WRITER_REQUIRED",
]);
export type AgentPlatformErrorCode = z.infer<typeof AgentPlatformErrorCodeSchema>;

export const AgentCommandNameSchema = z.enum([
  "state.read",
  "instruction.delegate",
  "message.send",
  "intent_contract.propose",
  "plan.create",
  "task.create",
  "task.update",
  "task.update_own_status",
  "run.start",
  "run.finish",
  "run.report_progress",
  "agent_session.register",
  "handoff.request",
  "handoff.cancel",
  "handoff.update",
  "review.submit",
  "artifact.publish",
  "process.start",
  "process.input",
  "process.read",
  "process.stop",
  "agent.spawn",
  "agent.interrupt",
  "pane.open",
  "workspace.worktree",
  "task.merge",
  "job.report",
  "job.message",
]);
export type AgentCommandName = z.infer<typeof AgentCommandNameSchema>;

/** Shared processes (AP-D006): start in the own project, write and read while not held, stop. */
const PROCESS_COMMANDS = [
  "process.start",
  "process.input",
  "process.read",
  "process.stop",
] as const satisfies readonly AgentCommandName[];

/**
 * Initial per-role command policy for agent actors (ARCHITECTURE §4). Human-only commands such as
 * approving an intent contract, resolving a handoff, forgetting an instruction or holding an agent
 * are not grantable to agents at all.
 */
export const AGENT_ROLE_COMMANDS: Readonly<Record<AgentRole, readonly AgentCommandName[]>> = {
  "main-orchestrator": [
    "state.read",
    "instruction.delegate",
    "message.send",
    "agent_session.register",
    "agent.spawn",
    "handoff.request",
    "handoff.cancel",
    "handoff.update",
    "job.report",
  ],
  "project-orchestrator": [
    "state.read",
    "instruction.delegate",
    "message.send",
    "intent_contract.propose",
    "plan.create",
    "task.create",
    "task.update",
    "run.start",
    "run.finish",
    "run.report_progress",
    "agent_session.register",
    "agent.spawn",
    "agent.interrupt",
    "handoff.request",
    "handoff.cancel",
    "handoff.update",
    "artifact.publish",
    "pane.open",
    "workspace.worktree",
    "task.merge",
    "job.report",
    "job.message",
    ...PROCESS_COMMANDS,
  ],
  worker: [
    "state.read",
    "message.send",
    "task.update_own_status",
    "run.finish",
    "run.report_progress",
    "handoff.request",
    "handoff.cancel",
    "handoff.update",
    "artifact.publish",
    "pane.open",
    "job.message",
    ...PROCESS_COMMANDS,
  ],
  reviewer: [
    "state.read",
    "message.send",
    "review.submit",
    "handoff.request",
    "handoff.cancel",
    "handoff.update",
    "process.read",
    "job.message",
  ],
  specialist: [
    "state.read",
    "message.send",
    "run.report_progress",
    "handoff.request",
    "handoff.cancel",
    "handoff.update",
    "artifact.publish",
    "pane.open",
    "job.message",
    ...PROCESS_COMMANDS,
  ],
};

/**
 * A terminal process an agent started through Naru (AP-D006, SOURCE_SPEC SharedProcess): a dev
 * server or an interactive tool in a DurableSession Pane. Naru records it before the Host session
 * exists. The creating agent holds it; a person may hold it (AP-D005) and it returns afterwards.
 */
export const SharedProcessStatusSchema = z.enum([
  "starting",
  "running",
  "exited",
  "failed",
  "stopped",
  "unknown",
]);
/** `run`: stopped when the starting Run finishes. `keep`: kept until someone stops it (A08). */
export const SharedProcessKeepSchema = z.enum(["run", "keep"]);
export const SharedProcessSchema = z.strictObject({
  id: Id,
  projectId: Id,
  taskId: Id.nullable(),
  runId: Id.nullable(),
  agentSessionId: Id.nullable(),
  purpose: Title,
  /** Agent-written shell command, recorded verbatim (AP-D003). */
  command: z.string().min(1).max(NARU_AGENT_LIMITS.freeTextCharacters),
  ports: z.array(z.number().int().min(1).max(65_535)).max(8),
  keep: SharedProcessKeepSchema,
  paneId: Id.nullable(),
  humanHoldSince: Timestamp.nullable(),
  status: SharedProcessStatusSchema,
  exitCode: z.number().int().nullable(),
  /** When the person cleaned up this ended process (AP-D033). Absent before. */
  retiredAt: Timestamp.nullable().optional(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type SharedProcess = z.infer<typeof SharedProcessSchema>;

/** The ports Naru gives work places' previews (AP-D073), one fixed port each. */
export const PREVIEW_PORT_RANGE = { first: 43_100, last: 43_299 } as const;

/**
 * A work place's preview (AP-D062, AP-D073): one per Naru project (a checkout or a worktree Naru
 * made), on a port Naru fixed for it, so its address stays across new versions and restarts. Naru
 * runs it as a shared process and starts it again while the project has open jobs.
 */
export const WorkPreviewSchema = z.strictObject({
  /** The work place: a project checkout or a worktree Naru made. */
  workProjectId: Id,
  /** The project it belongs to (the worktree's parent). */
  projectId: Id,
  port: z.number().int().min(PREVIEW_PORT_RANGE.first).max(PREVIEW_PORT_RANGE.last),
  /** The command as the agent gave it; Naru runs it with PORT and HOST=0.0.0.0. */
  command: z.string().min(1).max(NARU_AGENT_LIMITS.freeTextCharacters),
  path: UrlPath,
  processId: Id.nullable(),
  /** HEAD of the work place when it was started; null outside git or before it started. */
  commit: z.string().max(64).nullable(),
  startedAt: Timestamp.nullable(),
  /** When the person turned it off; Naru does not start it again until it is started. */
  stoppedAt: Timestamp.nullable(),
  updatedAt: Timestamp,
});
export type WorkPreview = z.infer<typeof WorkPreviewSchema>;

/**
 * What the agent in the person's own Claude or Codex Pane proposes to hand over (AP-D075): a goal
 * for a project (`ask`) or words to an agent by its name (`say`). Nothing is recorded as the
 * person's words until the person sends it from the bar over that Pane; they may edit it first.
 */
export const PaneHandoverSchema = z.strictObject({
  id: Id,
  paneId: Id,
  kind: z.enum(["ask", "say"]),
  /** `ask`: the project given the goal. `say`: the agent's project. */
  projectId: Id.nullable(),
  /** `say`: the agent spoken to. */
  agentSessionId: Id.nullable(),
  text: z.string().trim().min(1).max(NARU_AGENT_LIMITS.instructionCharacters),
  status: z.enum(["pending", "sent", "dropped"]),
  /** The person's words it became once sent. */
  instructionId: Id.nullable(),
  createdAt: Timestamp,
  decidedAt: Timestamp.nullable(),
});
export type PaneHandover = z.infer<typeof PaneHandoverSchema>;

export const SendHandoverRequestSchema = z.strictObject({
  /** The text as the person sends it, edited or not. */
  text: z.string().trim().min(1).max(NARU_AGENT_LIMITS.instructionCharacters),
  idempotencyKey: IdempotencyKeySchema,
});

/**
 * A conversation the person opened in a Naru Pane (AP-D080): a Claude or Codex Pane no managed
 * agent runs in. It gets a name like a managed agent's, unique among both.
 */
export const PaneConversationSchema = z.strictObject({
  paneId: Id,
  projectId: Id,
  kind: z.enum(["claude", "codex"]),
  nameWord: AgentNameWordSchema,
  /** The Pane's title as the workspace shows it (the person's name for it, if any). */
  title: z.string().min(1).max(120),
  roleLine: RoleLineSchema.nullable(),
  /** The Pane's run: `running` while its terminal is up. */
  status: z.enum(["stopped", "running", "exited", "error"]),
  /** What its agent does now, from Naru's activity hooks. */
  activity: z.enum([
    "idle",
    "running",
    "interaction-required",
    "completed",
    "canceled",
    "server-stopped",
    "failed",
  ]),
  /** Messages sent to it that wait for the person to put them in. */
  waitingMessages: z.number().int().nonnegative(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type PaneConversation = z.infer<typeof PaneConversationSchema>;

/**
 * Something said to a person-opened conversation by name (AP-D080). It waits over that Pane until
 * the person puts it in the Pane's input (never sent with Enter by Naru) or drops it.
 */
export const PaneMessageSchema = z.strictObject({
  id: Id,
  paneId: Id,
  /** Who said it: a managed agent's or a person-opened conversation's full name. */
  fromName: z.string().min(1).max(160),
  fromAgentSessionId: Id.nullable(),
  fromPaneId: Id.nullable(),
  text: z.string().trim().min(1).max(NARU_AGENT_LIMITS.instructionCharacters),
  status: z.enum(["pending", "put", "dropped"]),
  createdAt: Timestamp,
  decidedAt: Timestamp.nullable(),
});
export type PaneMessage = z.infer<typeof PaneMessageSchema>;

export const SetRoleLineRequestSchema = z.strictObject({
  /** Null clears it. */
  roleLine: RoleLineSchema.nullable(),
});

/**
 * One draft of a work place (AP-D063, AP-D078): its files at a hidden git ref, taken when an agent
 * that works there ended a turn and the files changed, with a picture of its preview.
 */
export const WorkDraftSchema = z.strictObject({
  id: Id,
  workProjectId: Id,
  projectId: Id,
  /** 1, 2, 3… within the work place; the person names a draft by it. */
  seq: z.number().int().positive(),
  /** `refs/naru/drafts/<work place id>/<seq>`. */
  ref: z.string().min(1).max(200),
  commit: z.string().min(1).max(64),
  /** HEAD of the work place when it was taken; null before its first commit. */
  head: z.string().max(64).nullable(),
  /** Whether Naru took a picture of the preview with it. */
  picture: z.enum(["taken", "none"]),
  /** The agent whose turn it followed. */
  agentSessionId: Id.nullable(),
  /** The agent's name for it, e.g. an alternative "A: 목록형" (AP-D079); absent or null otherwise. */
  label: z.string().trim().min(1).max(80).nullable().optional(),
  starredAt: Timestamp.nullable(),
  createdAt: Timestamp,
});
export type WorkDraft = z.infer<typeof WorkDraftSchema>;

/** Statuses a worker may set on a task assigned to it; completion goes through review. */
export const WORKER_TASK_STATUSES = ["running", "blocked", "review"] as const;

// Browser API (human actor) -----------------------------------------------------------------------

export const CreateHumanInstructionRequestSchema = z.strictObject({
  scope: InstructionScopeSchema,
  verbatim: z.string().trim().min(1).max(NARU_AGENT_LIMITS.instructionCharacters),
  supersedesId: Id.optional(),
  idempotencyKey: IdempotencyKeySchema,
});
export type CreateHumanInstructionRequest = z.infer<typeof CreateHumanInstructionRequestSchema>;

export const IdempotentRequestSchema = z.strictObject({ idempotencyKey: IdempotencyKeySchema });

export const ResolveHandoffRequestSchema = z.strictObject({
  decision: z.string().trim().min(1).max(NARU_AGENT_LIMITS.instructionCharacters),
  chosenOption: Title.optional(),
  /** The draft the person looked at (AP-D079): a newer one means they answer it again. */
  seenDraftId: Id.optional(),
  /** Omission by an older client is valid only in the first round. */
  seenRound: z.number().int().positive().optional(),
  idempotencyKey: IdempotencyKeySchema,
});
export type ResolveHandoffRequest = z.infer<typeof ResolveHandoffRequestSchema>;

export const ApproveIntentContractRequestSchema = z.strictObject({
  handoffId: Id.optional(),
  idempotencyKey: IdempotencyKeySchema,
});

export const SetAgentHoldRequestSchema = z.strictObject({
  held: z.boolean(),
  idempotencyKey: IdempotencyKeySchema,
  /**
   * Where the person intervenes (AP-D005 "직접 개입"): Naru Chat, or the runtime's own TUI (for
   * Claude the conversation moves by stop-resume). Defaults to Chat. Ignored on release.
   */
  surface: z.enum(["chat", "tui"]).optional(),
  /** Interrupt a running turn instead of waiting for it to end. */
  interrupt: z.boolean().optional(),
});
export type SetAgentHoldRequest = z.infer<typeof SetAgentHoldRequestSchema>;

/**
 * A person starts a Naru-managed agent (its Pane joins a workspace collapsed). Project roles name
 * their project; the global main orchestrator names the project whose workspace hosts its Pane.
 */
export const CreateManagedAgentRequestSchema = z.union([
  z.strictObject({
    projectId: Id,
    role: z.enum(["project-orchestrator", "worker", "reviewer", "specialist"]),
    runtime: z.enum(["claude", "codex"]),
    idempotencyKey: IdempotencyKeySchema,
  }),
  z.strictObject({
    role: z.literal("main-orchestrator"),
    hostProjectId: Id,
    runtime: z.enum(["claude", "codex"]),
    idempotencyKey: IdempotencyKeySchema,
  }),
]);
export type CreateManagedAgentRequest = z.infer<typeof CreateManagedAgentRequestSchema>;

/** A person takes over (or returns) an agent's shared process terminal (AP-D005, A09). */
export const SetProcessHoldRequestSchema = z.strictObject({
  held: z.boolean(),
  idempotencyKey: IdempotencyKeySchema,
});

/** Cleans up agents and shared processes that no longer run (AP-D033). */
export const CleanupAgentsRequestSchema = z.strictObject({
  agentSessionIds: z.array(Id).max(NARU_AGENT_LIMITS.listItems),
  processIds: z.array(Id).max(NARU_AGENT_LIMITS.listItems),
  idempotencyKey: IdempotencyKeySchema,
});

/**
 * The person completes a job (AP-D036): its workers and reviewers are cleaned up, except those the
 * person keeps, and its merged worktrees are removed.
 */
export const CompleteJobRequestSchema = z.strictObject({
  keepAgentSessionIds: z.array(Id).max(NARU_AGENT_LIMITS.listItems),
  idempotencyKey: IdempotencyKeySchema,
});

/** The person reopens a completed job with what to do next; its sessions resume (AP-D036). */
export const ReopenJobRequestSchema = z.strictObject({
  verbatim: z.string().trim().min(1).max(NARU_AGENT_LIMITS.instructionCharacters),
  idempotencyKey: IdempotencyKeySchema,
});

/** The person asks for changes to an open job after reading its result (AP-D052). */
export const FollowUpJobRequestSchema = ReopenJobRequestSchema;

/**
 * The person writes in an open job's conversation (AP-D069): recorded verbatim as a user instruction
 * of the job; unlike a follow-up it starts no new round.
 */
export const JobReplyRequestSchema = ReopenJobRequestSchema;

/** Writer generation the browser last saw; a stale one is fenced (INV-05). */
const WriterGeneration = z.number().int().positive();

/**
 * The person's answer to a tool approval (AP-D017). `approve-session` also allows the same kind of
 * call for the rest of this runtime session, as the runtime itself proposes it (AP-D023); nothing is
 * written to the person's settings files.
 */
export const AgentApprovalDecisionSchema = z.enum(["approve", "approve-session", "deny"]);
export type AgentApprovalDecision = z.infer<typeof AgentApprovalDecisionSchema>;

export const AgentWriterSchema = z.enum(["orchestrator", "gui", "tui", "none"]);
export const AgentRuntimeStateSchema = z.strictObject({
  agentSessionId: Id,
  connected: z.boolean(),
  writer: AgentWriterSchema,
  generation: WriterGeneration,
  phase: z.enum([
    "active",
    "quiescing",
    "stopping",
    "resuming",
    "rolling-back",
    "recovery-required",
  ]),
  turnActive: z.boolean(),
  launchMode: AgentLaunchModeSchema,
  pendingApprovals: z
    .array(
      z.strictObject({
        requestId: z.string().min(1).max(200),
        kind: z.string().max(40),
        /** What is asked (tool and command or path); from the runtime, never stored (AP-D017). */
        summary: z.string().max(300).optional(),
        /** The runtime offers to allow this kind of call for the rest of the session (AP-D023). */
        sessionAllow: z.boolean().optional(),
      }),
    )
    .max(64),
  /** Native subagents running now: observed only (L1/L2, AP-D014), never controlled from Naru. */
  children: z
    .array(z.strictObject({ childRef: z.string().min(1).max(200), startedAt: Timestamp }))
    .max(64),
  /** When the running turn began (AP-D034); absent from older servers. */
  turnStartedAt: Timestamp.nullable().optional(),
  /** The tool call the running turn makes now, from the runtime; never stored (AP-D026). */
  activity: z
    .strictObject({
      tool: z.string().min(1).max(80),
      target: z.string().max(200).nullable(),
      since: Timestamp,
    })
    .nullable()
    .optional(),
});
export type AgentRuntimeState = z.infer<typeof AgentRuntimeStateSchema>;

/** A person writing directly to the agent's conversation while holding it (recorded verbatim). */
export const AgentTurnRequestSchema = z.strictObject({
  text: z.string().trim().min(1).max(NARU_AGENT_LIMITS.instructionCharacters),
  generation: WriterGeneration,
  idempotencyKey: IdempotencyKeySchema,
});
export const AgentInterruptRequestSchema = z.strictObject({ generation: WriterGeneration });
/**
 * The person answers an approval (AP-D017). Since 2026-10-15 this works whoever writes the
 * conversation; `generation` is accepted for older clients and ignored.
 */
export const AgentApprovalResponseRequestSchema = z.strictObject({
  decision: AgentApprovalDecisionSchema,
  generation: WriterGeneration.optional(),
});
export const AgentHistoryQuerySchema = z.strictObject({
  cursor: z.string().min(1).max(1_024).optional(),
});
/** Re-read from the runtime's own history API; Naru does not store transcripts (AP-D002). */
export const AgentHistoryPageSchema = z.strictObject({
  items: z.array(z.unknown()).max(200),
  nextCursor: z.string().max(1_024).nullable(),
});

export const AgentEventsQuerySchema = z.strictObject({
  after: z.coerce.number().int().min(0).default(0),
  projectId: Id.optional(),
  limit: z.coerce.number().int().min(1).max(NARU_AGENT_LIMITS.eventReadLimit).optional(),
  /** "1": the newest `limit` events after `after`, still in ascending order (a view's first load). */
  latest: z.literal("1").optional(),
});

export const ProjectAgentSummarySchema = z.strictObject({
  projectId: Id,
  taskCounts: z.record(AgentTaskStatusSchema, z.number().int().min(0)),
  openHandoffs: z.number().int().min(0),
  agents: z.number().int().min(0),
  heldAgents: z.number().int().min(0),
});
export type ProjectAgentSummary = z.infer<typeof ProjectAgentSummarySchema>;

/**
 * A git worktree Naru made for a task (AP-D004 L5, AP-D016). It is connected as its own Naru project
 * so the user sees it; agents of the parent project may work in it.
 */
export const AgentWorktreeSchema = z.strictObject({
  projectId: Id,
  parentProjectId: Id,
  taskId: Id.nullable(),
  branch: z.string().min(1).max(200),
  createdByAgentSessionId: Id.nullable(),
  createdAt: Timestamp,
});
export type AgentWorktree = z.infer<typeof AgentWorktreeSchema>;

/** One task with its runs, reviews, artifacts and merge gate, for the Project graph (AP-T17). */
export const AgentTaskDetailSchema = z.strictObject({
  task: AgentTaskSchema,
  runs: z.array(RunSchema),
  reviews: z.array(ReviewSchema),
  artifacts: z.array(ArtifactSchema),
  mergeGate: z.strictObject({ open: z.boolean(), reasons: z.array(z.string().max(80)) }),
});
export type AgentTaskDetail = z.infer<typeof AgentTaskDetailSchema>;

export const AgentOverviewSchema = z.strictObject({
  projects: z.array(ProjectAgentSummarySchema),
  openHandoffs: z.array(HandoffSchema),
  globalAgents: z.array(AgentSessionSchema),
});
export type AgentOverview = z.infer<typeof AgentOverviewSchema>;

// Runtime capabilities (SOURCE_SPEC §7.3) --------------------------------------------------------

export const NativeSubagentTraceSchema = z.enum([
  "none",
  "lifecycle",
  "transcript",
  "interactive",
  "pty",
]);

/**
 * What the installed runtime version itself was proven to support (docs/agent-platform-v0/
 * VALIDATION.md). Unproven capabilities stay false/none. Whether Naru has enabled a capability
 * (adapter, write gate) is tracked separately; e.g. no runtime has a natively safe GUI/TUI switch.
 */
export const RuntimeCapabilitiesSchema = z.strictObject({
  runtime: AgentRuntimeSchema,
  versions: z.record(z.string().max(64), z.string().max(64)),
  structuredChat: z.boolean(),
  realTui: z.boolean(),
  liveTuiAttach: z.boolean(),
  safeGuiTuiTransition: z.boolean(),
  nativeSubagentTrace: NativeSubagentTraceSchema,
  nativeCrossSessionMessaging: z.boolean(),
  externalApprovalControl: z.boolean(),
  canBridgeToDurableSession: z.boolean(),
  /** Short human-readable limits shown next to the capability in the UI. */
  limits: z.array(z.string().max(300)).max(16),
  evidence: z.array(z.string().max(200)).max(16),
});
export type RuntimeCapabilities = z.infer<typeof RuntimeCapabilitiesSchema>;
