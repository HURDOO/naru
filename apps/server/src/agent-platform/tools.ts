import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  AgentRuntimeSchema,
  AgentTaskStatusSchema,
  SharedProcessKeepSchema,
  ArtifactKindSchema,
  HANDOFF_ATTACHMENT_LIMIT,
  HandoffAttachmentSchema,
  HandoffObservationSchema,
  HandoffKindSchema,
  HandoffOptionSchema,
  JOB_DECISION_LIMIT,
  JOB_TEST_STEP_LIMIT,
  JobReportCheckSchema,
  JobTestStepSchema,
  NARU_AGENT_LIMITS,
  RoleLineSchema,
  ReviewKindSchema,
  ReviewVerdictSchema,
  type Actor,
  type AgentRuntimeState,
  type AgentSession,
  type Artifact,
  type Handoff,
  type HandoffAttachment,
  type HandoffPayload,
  type InstructionScope,
  type SharedProcess,
  type WorkPreview,
  type WorkDraft,
} from "@naru/contracts/naru-agent/v1";
import { TALK_ALL, TALK_PERSON } from "@naru/contracts/naru-agent/v1/room";
import type { RoomWorkPlace } from "../agent-runtime/workspace.js";
import {
  AgentPlatformError,
  type AgentPlatformCore,
  type CommandContext,
  type JobReportCheckInput,
} from "./core.js";

/**
 * Runtime-backed operations (AP-D004 L2/L3) that need the Host or a runtime, not only Core. Absent
 * when Naru runs without managed runtimes; the tools then answer AGENT_RUNTIME_UNAVAILABLE.
 */
export interface AgentToolRuntime {
  readonly processes?: {
    start(
      context: CommandContext,
      input: Parameters<AgentPlatformCore["startSharedProcess"]>[1],
    ): Promise<SharedProcess>;
    input(context: CommandContext, processId: string, text: string): Promise<SharedProcess>;
    read(
      actor: Actor,
      processId: string,
      lines: number,
    ): Promise<{ readonly process: SharedProcess; readonly screen: string }>;
    stop(actor: Actor, processId: string): Promise<SharedProcess>;
    closeProcess(context: CommandContext, processId: string): Promise<SharedProcess>;
  };
  readonly agents?: {
    spawn(
      context: CommandContext,
      input: {
        readonly projectId: string;
        readonly role: AgentSession["role"];
        readonly runtime: "claude" | "codex";
        readonly taskId?: string;
        readonly roleLine?: string;
      },
    ): Promise<AgentSession>;
    interrupt(actor: Actor, agentSessionId: string): AgentRuntimeState;
    /** Calls an agent into the caller's room and starts it (AP-D089). */
    call?(
      context: CommandContext,
      input: Parameters<AgentPlatformCore["callRoomAgent"]>[1],
    ): Promise<AgentSession>;
  };
  /** Worktrees, view Panes and merge (AP-D004 L5/L6, AP-D016). */
  readonly workspace?: {
    createWorktree(
      context: CommandContext,
      input: { readonly taskId: string; readonly slug: string },
    ): Promise<{ readonly projectId: string; readonly path: string; readonly branch: string }>;
    merge(context: CommandContext, input: { readonly taskId: string }): Promise<Artifact>;
    openPane(
      context: CommandContext,
      input: {
        readonly projectId: string;
        readonly kind: "files" | "docs";
        readonly title: string;
        readonly path?: string;
      },
    ): Promise<{ readonly paneId: string; readonly projectId: string }>;
    checkAttachments(
      actor: Actor,
      projectId: string | null,
      attachments: readonly HandoffAttachment[],
    ): Promise<void>;
    /** A room's merge ask at the branch's commit now (AP-D090). */
    requestMerge?(
      context: CommandContext,
      input: { readonly taskId: string; readonly note: string },
    ): Promise<unknown>;
    /** What a room's work places changed (AP-D092). */
    roomChanges?(places: readonly RoomWorkPlace[]): Promise<unknown>;
  };
  /** Work places' drafts (AP-D078, AP-D079): a request's version and named alternatives. */
  readonly drafts?: {
    version(workProjectId: string, agentSessionId: string | null): Promise<WorkDraft | null>;
    stack(workProjectId: string, agentSessionId: string, label: string): Promise<WorkDraft | null>;
  };
  /** Work places' previews on their fixed ports (AP-D073). */
  readonly previews?: {
    startPreview(
      context: CommandContext,
      input: { readonly workProjectId: string; readonly command: string; readonly path?: string },
    ): Promise<unknown>;
    view(preview: WorkPreview): Promise<unknown>;
  };
  /** This computer on the internal network, where the person opens a job's result (AP-D052). */
  readonly network?: {
    privateAddress(): string | null;
    /** This computer's tailnet address, when it is on one (AP-D053). */
    tailnetAddress?(): string | null;
    reachOf(hostname: string): "lan" | "local" | "tailnet" | "other";
    answers(url: string): Promise<boolean>;
  };
}

/**
 * Agent-facing tools (AP-D004 L1). The same zod schema validates socket input and produces the MCP
 * `inputSchema`. The acting agent always comes from the capability, never from arguments.
 */
export interface AgentTool {
  readonly name: string;
  readonly description: string;
  readonly input: z.ZodType;
  run(core: AgentPlatformCore, actor: Actor, input: unknown, runtime?: AgentToolRuntime): unknown;
}

const Id = z.string().uuid();
const Text = (max: number = NARU_AGENT_LIMITS.freeTextCharacters) =>
  z.string().trim().min(1).max(max);
const List = z
  .array(z.string().trim().min(1).max(NARU_AGENT_LIMITS.listItemCharacters))
  .max(NARU_AGENT_LIMITS.listItems);
/** Why the result is checked another way than the default, for the user (AP-D053). */
const CheckNote = z
  .string()
  .trim()
  .min(1)
  .max(NARU_AGENT_LIMITS.listItemCharacters)
  .optional()
  .describe("Why it opens this way, when not on the internal network; in the user's language.");
const IdempotencyKey = Id.optional().describe(
  "Reuse the same UUID when retrying this exact call so Naru applies it once.",
);
/** An agent by id or by name (AP-D070): its word (`nameWord` in list_agents) or `project-word`. */
const AgentRef = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .describe("The agent's id or its name word from list_agents (nameWord), e.g. maple.");

function readTool<S extends z.ZodObject>(
  name: string,
  description: string,
  input: S,
  run: (
    core: AgentPlatformCore,
    actor: Actor,
    input: z.infer<S>,
    runtime: AgentToolRuntime | undefined,
  ) => unknown,
): AgentTool {
  return {
    name,
    description,
    input,
    run: (core, actor, raw, runtime) => run(core, actor, input.parse(raw), runtime),
  };
}

function writeTool<S extends z.ZodObject>(
  name: string,
  description: string,
  shape: S,
  run: (
    core: AgentPlatformCore,
    context: { actor: Actor; idempotencyKey: string },
    input: z.infer<S>,
    runtime: AgentToolRuntime | undefined,
  ) => unknown,
): AgentTool {
  const input = shape.extend({ idempotency_key: IdempotencyKey }).strict();
  return {
    name,
    description,
    input,
    run: (core, actor, raw, runtime) => {
      const parsed = input.parse(raw) as z.infer<S> & { idempotency_key?: string };
      return run(
        core,
        { actor, idempotencyKey: parsed.idempotency_key ?? randomUUID() },
        parsed,
        runtime,
      );
    },
  };
}

function requireRuntime<K extends keyof AgentToolRuntime>(
  runtime: AgentToolRuntime | undefined,
  key: K,
): NonNullable<AgentToolRuntime[K]> {
  const part = runtime?.[key];
  if (part === undefined) {
    throw new AgentPlatformError(
      "AGENT_RUNTIME_UNAVAILABLE",
      "Naru runs without managed runtimes here.",
    );
  }
  return part;
}

const HandoffFields = {
  project_id: Id.nullable().describe("Project the question belongs to; null only for global work."),
  reason: Text().describe(
    "Ask one clear question first. Put context after a blank line and name risks explicitly.",
  ),
  observations: z
    .array(HandoffObservationSchema)
    .max(6)
    .optional()
    .describe("Actual checks and outcomes, including any mismatch with the person's goal."),
  urgent_reason: Text(NARU_AGENT_LIMITS.titleCharacters)
    .optional()
    .describe("Only for time-sensitive harm. State what worsens if the person waits."),
  blocking_task_ids: z.array(Id).max(NARU_AGENT_LIMITS.listItems),
  independent_work_to_continue: List.describe("Work that continues while waiting."),
  options: z
    .array(
      z.strictObject({
        label: Text(NARU_AGENT_LIMITS.titleCharacters),
        description: Text(),
        draft_seq: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "An alternative you stacked with stack_draft: its draft number. The person sees the " +
              "alternatives side by side.",
          ),
      }),
    )
    .max(8),
  recommendation: Text(),
  risks: List,
  prepared_environment: List.describe("Ready-to-use servers, URLs or steps for the human."),
  resume_condition: Text(),
  checklist: List.optional().describe(
    "For a check: what the person should look at, one item each. Reference only; ticking items " +
      "does not proceed.",
  ),
  attachments: z
    .array(HandoffAttachmentSchema)
    .max(HANDOFF_ATTACHMENT_LIMIT)
    .optional()
    .describe(
      "What to look at, opened beside your conversation: a shared process (its terminal), a file " +
        "or a document under docs/ (a path relative to where you work) or a preview URL.",
    ),
  job_goal_id: Id.optional().describe(
    "The job (the person's goal instruction) it belongs to. Orchestrators name it; Naru finds " +
      "a worker's or reviewer's own job.",
  ),
};

/** The request itself, for an update: its project and job stay as they were. */
const HandoffPayloadFields = (({ project_id, job_goal_id, ...fields }) => {
  void project_id;
  void job_goal_id;
  return fields;
})(HandoffFields);

function handoffPayload(input: {
  reason: string;
  blocking_task_ids: string[];
  observations?: HandoffPayload["observations"];
  urgent_reason?: string | undefined;
  independent_work_to_continue: string[];
  options: { label: string; description: string; draft_seq?: number | undefined }[];
  recommendation: string;
  risks: string[];
  prepared_environment: string[];
  resume_condition: string;
  checklist?: string[] | undefined;
  attachments?: HandoffAttachment[] | undefined;
}): HandoffPayload {
  return {
    reason: input.reason,
    ...(input.observations === undefined ? {} : { observations: input.observations }),
    ...(input.urgent_reason === undefined ? {} : { urgentReason: input.urgent_reason }),
    blockingTaskIds: input.blocking_task_ids,
    independentWorkToContinue: input.independent_work_to_continue,
    // Draft numbers become draft ids in `withVersion`, where the work place is known.
    options: input.options.map((option) => ({
      label: option.label,
      description: option.description,
    })),
    recommendation: input.recommendation,
    risks: input.risks,
    preparedEnvironment: input.prepared_environment,
    resumeCondition: input.resume_condition,
    ...(input.checklist === undefined ? {} : { checklist: input.checklist }),
    ...(input.attachments === undefined ? {} : { attachments: input.attachments }),
  };
}

/** Records a handoff after checking its file attachments where its agent works (AP-D050). */
async function requestHandoff(
  core: AgentPlatformCore,
  context: CommandContext,
  runtime: AgentToolRuntime | undefined,
  kind: Handoff["kind"],
  input: Parameters<typeof handoffPayload>[0] & {
    project_id: string | null;
    job_goal_id?: string | undefined;
  },
): Promise<Handoff> {
  const recorded = core.commandRecorded(context.actor, context.idempotencyKey);
  const { payload, draftId } = await withVersion(
    core,
    context,
    runtime,
    handoffPayload(input),
    input.options,
    recorded,
  );
  if (!recorded) {
    await runtime?.workspace?.checkAttachments(
      context.actor,
      input.project_id,
      payload.attachments ?? [],
    );
  }
  return core.requestHandoff(context, {
    projectId: input.project_id,
    kind,
    payload,
    ...(input.job_goal_id === undefined ? {} : { jobGoalId: input.job_goal_id }),
    ...(draftId === undefined ? {} : { draftId }),
  });
}

/**
 * A request's version and alternatives (AP-D079): options naming a draft number get that draft,
 * and the requester's work place as it is now becomes the version the person checks. A retried
 * call takes nothing new.
 */
async function withVersion(
  core: AgentPlatformCore,
  context: CommandContext,
  runtime: AgentToolRuntime | undefined,
  payload: HandoffPayload,
  options: readonly { readonly draft_seq?: number | undefined }[],
  recorded: boolean,
): Promise<{ readonly payload: HandoffPayload; readonly draftId?: string }> {
  if (context.actor.kind !== "agent") return { payload };
  const place = workPlace(core, context.actor);
  const withDrafts: HandoffPayload = {
    ...payload,
    options: payload.options.map((option, index) => {
      const seq = options[index]?.draft_seq;
      return seq === undefined
        ? option
        : { ...option, draftId: core.draftIdBySeq(context.actor, place, seq) };
    }),
  };
  if (recorded || runtime?.drafts === undefined) return { payload: withDrafts };
  const version = await runtime.drafts.version(place, context.actor.agentSessionId);
  return version === null ? { payload: withDrafts } : { payload: withDrafts, draftId: version.id };
}

/**
 * Where the person opens a reported result (AP-D052, AP-D053): a shared process gets this
 * computer's address where the orchestrator chose to open it (the internal network by default) and
 * its port. Every address must answer before the report is recorded, so the person never gets a
 * link that does not open.
 */
async function resolveCheck(
  core: AgentPlatformCore,
  actor: Actor,
  runtime: AgentToolRuntime | undefined,
  check:
    | {
        kind: "process";
        process_id: string;
        path?: string | undefined;
        port?: number | undefined;
        open_on?: "lan" | "localhost" | "tailscale" | undefined;
      }
    | { kind: "url"; url: string }
    | { kind: "command"; command: string }
    | { kind: "file"; path: string },
): Promise<{
  readonly url: string | null;
  readonly reach: "lan" | "local" | "tailnet" | "other" | null;
  readonly checkedAt: string | null;
}> {
  if (check.kind === "command") return { url: null, reach: null, checkedAt: null };
  if (check.kind === "file") {
    const parsed = JobReportCheckSchema.parse(check);
    if (parsed.kind === "file") {
      const session =
        actor.kind === "agent" ? core.getAgentSession(actor, actor.agentSessionId) : null;
      await runtime?.workspace?.checkAttachments(actor, session?.projectId ?? null, [
        { kind: "file", path: parsed.path },
      ]);
    }
    return { url: null, reach: null, checkedAt: null };
  }
  const network = runtime?.network;
  if (network === undefined) {
    throw new AgentPlatformError(
      "AGENT_RUNTIME_UNAVAILABLE",
      "Naru cannot check addresses here; report a command or a file to check instead.",
    );
  }
  if (check.kind === "url") {
    const hostname = URL.canParse(check.url) ? new URL(check.url).hostname : "";
    if (!(await network.answers(check.url))) {
      throw new AgentPlatformError("AGENT_INVALID_STATE", `Nothing answers at ${check.url}.`);
    }
    return {
      url: check.url,
      reach: network.reachOf(hostname),
      checkedAt: new Date().toISOString(),
    };
  }
  const process = core.getSharedProcess(actor, check.process_id);
  const port = check.port ?? process.ports[0];
  if (port === undefined) {
    throw new AgentPlatformError(
      "AGENT_INVALID_REFERENCE",
      "The process declares no port; pass `port`, or start it with its port in `ports`.",
    );
  }
  const openOn = check.open_on ?? "lan";
  const host =
    openOn === "localhost"
      ? "127.0.0.1"
      : openOn === "tailscale"
        ? (network.tailnetAddress?.() ?? null)
        : network.privateAddress();
  if (host === null) {
    throw new AgentPlatformError(
      "AGENT_RUNTIME_UNAVAILABLE",
      openOn === "tailscale"
        ? "This computer is not on a tailnet; open it on the internal network instead."
        : "This computer has no internal-network address; choose another open_on or a command.",
    );
  }
  const path = check.path === undefined || check.path === "" ? "/" : check.path;
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new AgentPlatformError("AGENT_INVALID_REFERENCE", "`path` starts with a single /.");
  }
  const url = `http://${host}:${port}${path}`;
  if (!(await network.answers(url))) {
    throw new AgentPlatformError(
      "AGENT_INVALID_STATE",
      openOn === "localhost"
        ? `Nothing answers at ${url}. Serve it on 127.0.0.1 or 0.0.0.0; then report again.`
        : `Nothing answers at ${url}. Serve it bound to 0.0.0.0 (or ${host}), not localhost, so ` +
            "the user can open it from another device; then report again.",
    );
  }
  return {
    url,
    reach: openOn === "localhost" ? "local" : openOn === "tailscale" ? "tailnet" : "lan",
    checkedAt: new Date().toISOString(),
  };
}

/** Where an agent works: its worktree if it has one, else its project (AP-D049). */
function workPlace(core: AgentPlatformCore, actor: Actor): string {
  if (actor.kind === "agent") {
    core.getAgentSession(actor, actor.agentSessionId);
    const place = core.agentWorkPlace(actor.agentSessionId);
    if (place !== null) return place;
  }
  throw new AgentPlatformError("AGENT_SCOPE_DENIED", "project_id is required for this agent.");
}

function ownProject(core: AgentPlatformCore, actor: Actor, projectId: string | undefined): string {
  if (projectId !== undefined) return projectId;
  if (actor.kind === "agent") {
    const session = core.getAgentSession(actor, actor.agentSessionId);
    if (session.projectId !== null) return session.projectId;
  }
  throw new AgentPlatformError("AGENT_SCOPE_DENIED", "project_id is required for this agent.");
}

export const AGENT_TOOLS: readonly AgentTool[] = [
  readTool(
    "get_project_state",
    "Read the approved intent contract, active plan, tasks and open handoffs of a project. Tasks " +
      "of jobs the user completed are only counted; reopening a job lists them again.",
    z.strictObject({ project_id: Id.optional() }),
    (core, actor, input) => core.getProjectWork(actor, ownProject(core, actor, input.project_id)),
  ),
  readTool(
    "list_projects",
    "The person's connected projects (not worktrees) with task, handoff and agent counts and " +
      "whether a project orchestrator is running. A project orchestrator finds the project to ask " +
      "here.",
    z.strictObject({}),
    (core, actor) => core.listProjects(actor),
  ),
  readTool(
    "get_applicable_user_instructions",
    "Read the verbatim user instructions in force for you (global, project, task and your own). " +
      "Orchestrators also get what the person said directly to any agent of that project " +
      "(scope agent, with its agentSessionId). It holds every instruction of the user's open jobs " +
      "and their latest 20 other words (earlierWordsLeftOut counts the older ones); a job the " +
      "user completed leaves it until they reopen it. The latest user instruction wins over agent " +
      "reinterpretations.",
    z.strictObject({ project_id: Id.optional(), task_id: Id.optional() }),
    (core, actor, input) =>
      core.getInstructionsInForce(actor, {
        projectId:
          input.project_id ?? (actor.kind === "agent" ? ownProjectOrNull(core, actor) : null),
        ...(input.task_id === undefined ? {} : { taskId: input.task_id }),
        ...(actor.kind === "agent" ? { agentSessionId: actor.agentSessionId } : {}),
      }),
  ),
  readTool(
    "get_delegated_work",
    "Read the work given to you, your tasks or (project orchestrators) your project, verbatim, by " +
      "orchestrators or the user, and the original user instruction each one serves; work of jobs " +
      "the user completed is left out. Call it when Naru wakes you with work.",
    z.strictObject({}),
    (core, actor) => core.getDelegatedWork(actor),
  ),
  writeTool(
    "delegate",
    "Send a delegation message. It must cite the original user instruction it serves, and carries " +
      "only project rules the receiver does not load and coordination only you know (who does " +
      "what, dependencies, conditions it cannot find out), usually in a few lines; leave out what " +
      "it finds by reading the project, choices that are its own to make, how to finish (checks, " +
      "commits, reports, reviews), what it already loads (AGENTS.md, CLAUDE.md, Naru's guidance) " +
      "and standing safety or process lines. Who receives " +
      "it depends on scope_kind: `agent` reaches exactly agent_session_id (use it for a reviewer or " +
      "any agent that is not the task's assignee); `task` reaches the task's assignee only and is " +
      "refused while the task has none (set it with create_task or update_task); " +
      "`project` reaches the project's orchestrator. A project orchestrator asks another project " +
      "with scope_kind `project` and that project's id, citing the job's goal: the request becomes " +
      "part of that job and that project's orchestrator (started if there is none) joins its " +
      "conversation. Arguments that do not belong to the scope are rejected. An agent that is not " +
      "running is started again to receive it. Fails with AGENT_HELD_BY_HUMAN while a human works " +
      "directly with the target agent.",
    z.strictObject({
      scope_kind: z.enum(["project", "task", "agent"]),
      project_id: Id,
      task_id: Id.optional(),
      agent_session_id: AgentRef.optional(),
      verbatim: Text(NARU_AGENT_LIMITS.instructionCharacters),
      origin_user_instruction_id: Id,
    }),
    (core, context, input) => {
      // A field from another scope was silently dropped once, sending a review to the worker
      // instead of the reviewer (2026-10-16); it is an error now.
      if (input.scope_kind !== "agent" && input.agent_session_id !== undefined) {
        throw mismatched("agent_session_id", input.scope_kind, "agent");
      }
      if (input.scope_kind !== "task" && input.task_id !== undefined) {
        throw mismatched("task_id", input.scope_kind, "task");
      }
      let scope: InstructionScope;
      if (input.scope_kind === "task") {
        if (input.task_id === undefined) throw invalid("task_id");
        scope = { kind: "task", projectId: input.project_id, taskId: input.task_id };
      } else if (input.scope_kind === "agent") {
        if (input.agent_session_id === undefined) throw invalid("agent_session_id");
        scope = {
          kind: "agent",
          projectId: input.project_id,
          agentSessionId: core.resolveAgentReference(context.actor, input.agent_session_id),
        };
      } else {
        scope = { kind: "project", projectId: input.project_id };
      }
      return core.delegate(context, {
        scope,
        verbatim: input.verbatim,
        originUserInstructionId: input.origin_user_instruction_id,
      });
    },
  ),
  writeTool(
    "post_job_message",
    "Say something to the person in a job's conversation, where they follow the job. An " +
      "orchestrator says what it understood, its plan and how the work goes; a worker reports " +
      "its own piece when it finishes. Write it as you would in a direct conversation with them, " +
      "in their language. It is kept verbatim and wakes nobody; their answer comes back as a user " +
      "instruction of the job.",
    z.strictObject({
      job_id: Id.describe(
        "The job: the person's goal instruction, any of their later words in it, or the " +
          "delegation you were given for it.",
      ),
      text: Text(NARU_AGENT_LIMITS.instructionCharacters),
    }),
    (core, context, input) =>
      core.postJobMessage(context, { goalId: input.job_id, text: input.text }),
  ),
  writeTool(
    "propose_intent_contract",
    "Propose the project's intent contract for user approval.",
    z.strictObject({
      project_id: Id,
      principles: List,
      allowed_choices: List,
      require_approval_if: List,
      forbidden: List,
      source_instruction_id: Id,
    }),
    (core, context, input) =>
      core.proposeIntentContract(context, {
        projectId: input.project_id,
        body: {
          principles: input.principles,
          allowedChoices: input.allowed_choices,
          requireApprovalIf: input.require_approval_if,
          forbidden: input.forbidden,
        },
        sourceInstructionId: input.source_instruction_id,
      }),
  ),
  writeTool(
    "create_plan",
    "Record a new plan version for a project.",
    z.strictObject({ project_id: Id, summary: Text(), activate: z.boolean() }),
    (core, context, input) =>
      core.createPlan(context, {
        projectId: input.project_id,
        summary: input.summary,
        activate: input.activate,
      }),
  ),
  writeTool(
    "create_task",
    "Create a task. origin_instruction_id must be the user instruction this task serves.",
    z.strictObject({
      project_id: Id,
      plan_id: Id.optional(),
      title: Text(NARU_AGENT_LIMITS.titleCharacters),
      purpose: z.string().max(NARU_AGENT_LIMITS.freeTextCharacters),
      completion_criteria: List,
      priority: z.number().int().min(0).max(1_000).optional(),
      assignee_agent_session_id: AgentRef.optional(),
      origin_instruction_id: Id,
      depends_on: z.array(Id).max(NARU_AGENT_LIMITS.listItems).optional(),
    }),
    (core, context, input) =>
      core.createTask(context, {
        projectId: input.project_id,
        ...(input.plan_id === undefined ? {} : { planId: input.plan_id }),
        title: input.title,
        purpose: input.purpose,
        completionCriteria: input.completion_criteria,
        ...(input.priority === undefined ? {} : { priority: input.priority }),
        ...(input.assignee_agent_session_id === undefined
          ? {}
          : {
              assigneeAgentSessionId: core.resolveAgentReference(
                context.actor,
                input.assignee_agent_session_id,
              ),
            }),
        originInstructionId: input.origin_instruction_id,
        ...(input.depends_on === undefined ? {} : { dependsOn: input.depends_on }),
      }),
  ),
  writeTool(
    "update_task",
    "Update a task at its current revision. Workers may only move their own task to running, " +
      "blocked or review.",
    z.strictObject({
      task_id: Id,
      expected_revision: z.number().int().positive(),
      status: AgentTaskStatusSchema.optional(),
      priority: z.number().int().min(0).max(1_000).optional(),
      assignee_agent_session_id: AgentRef.nullable().optional(),
      depends_on: z.array(Id).max(NARU_AGENT_LIMITS.listItems).optional(),
    }),
    (core, context, input) =>
      core.updateTask(context, {
        taskId: input.task_id,
        expectedRevision: input.expected_revision,
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.priority === undefined ? {} : { priority: input.priority }),
        ...(input.assignee_agent_session_id === undefined
          ? {}
          : {
              assigneeAgentSessionId:
                input.assignee_agent_session_id === null
                  ? null
                  : core.resolveAgentReference(context.actor, input.assignee_agent_session_id),
            }),
        ...(input.depends_on === undefined ? {} : { dependsOn: input.depends_on }),
      }),
  ),
  writeTool(
    "start_run",
    "Record the start of a task attempt.",
    z.strictObject({
      task_id: Id,
      agent_session_id: AgentRef.optional(),
      runtime: AgentRuntimeSchema,
      model: z.string().max(200).optional(),
    }),
    (core, context, input) =>
      core.startRun(context, {
        taskId: input.task_id,
        ...(input.agent_session_id === undefined
          ? {}
          : { agentSessionId: core.resolveAgentReference(context.actor, input.agent_session_id) }),
        runtime: input.runtime,
        ...(input.model === undefined ? {} : { model: input.model }),
      }),
  ),
  writeTool(
    "report_progress",
    "Report a short progress summary for your run. Never include secrets.",
    z.strictObject({ run_id: Id, summary: Text() }),
    (core, context, input) =>
      core.reportProgress(context, { runId: input.run_id, summary: input.summary }),
  ),
  writeTool(
    "finish_run",
    "Finish your run with its real outcome.",
    z.strictObject({
      run_id: Id,
      status: z.enum(["succeeded", "failed", "cancelled"]),
      error_class: z.string().max(80).optional(),
      summary: Text().optional(),
    }),
    (core, context, input) => {
      const run = core.finishRun(context, {
        runId: input.run_id,
        status: input.status,
        ...(input.error_class === undefined ? {} : { errorClass: input.error_class }),
        ...(input.summary === undefined ? {} : { summary: input.summary }),
      });
      // A worker that has not told the person about its piece hears so once more (AP-D057).
      return core.pieceUnreported(context.actor, run.id)
        ? {
            ...run,
            reminder:
              "You have not told the person about your piece yet: post_job_message in the job's " +
              "conversation, the way you end your work in a direct conversation.",
          }
        : run;
    },
  ),
  writeTool(
    "request_human_handoff",
    "Ask the human for a decision, manual test, terminal control or approval. Prepare the " +
      "recommendation, options, risks and environment first, and keep doing independent work. " +
      "Use terminal_control when a password or other secret prompt appears; never type secrets. " +
      "Attach the terminal's process: the person opens it from the request, and handing it back " +
      "closes a first-round request without a draft. If revised or versioned, the person confirms explicitly.",
    z.strictObject({ kind: HandoffKindSchema, ...HandoffFields }),
    (core, context, input, runtime) => requestHandoff(core, context, runtime, input.kind, input),
  ),
  writeTool(
    "propose_design_change",
    "Report a deviation from the approved design or user intent (replacement UI, unofficial API, " +
      "reduced requirement). Related work waits for approval; independent work continues.",
    z.strictObject(HandoffFields),
    (core, context, input, runtime) =>
      requestHandoff(core, context, runtime, "design-deviation", input),
  ),
  writeTool(
    "update_handoff",
    "After the person's feedback in your conversation, fix what they said, then update your open " +
      "request with the whole new request (checklist, attachments, recommendation…). It becomes the " +
      "next round; the person closes it with 진행 or an option, never you.",
    z.strictObject({ handoff_id: Id, ...HandoffPayloadFields }),
    async (core, context, input, runtime) => {
      const current = core.getHandoff(context.actor, input.handoff_id);
      const recorded = core.commandRecorded(context.actor, context.idempotencyKey);
      const { payload, draftId } = await withVersion(
        core,
        context,
        runtime,
        handoffPayload(input),
        input.options,
        recorded,
      );
      if (!recorded) {
        await runtime?.workspace?.checkAttachments(
          context.actor,
          current.projectId,
          payload.attachments ?? [],
        );
      }
      return core.updateHandoff(context, {
        handoffId: input.handoff_id,
        payload,
        ...(draftId === undefined ? {} : { draftId }),
      });
    },
  ),
  writeTool(
    "cancel_handoff",
    "Withdraw a handoff you requested that is no longer needed.",
    z.strictObject({ handoff_id: Id }),
    (core, context, input) => core.cancelHandoff(context, { handoffId: input.handoff_id }),
  ),
  writeTool(
    "report_job_result",
    "Once a job's work is merged, report its result for the user to check, the way you would end " +
      "your own work: summary, where to check, the test steps you recommend (each with a link and " +
      "what to expect), the decisions the user must make (options and your recommendation), what " +
      "changed, what agents verified, and notes. `check` is required. By default serve the merged " +
      "result from a shared process bound to 0.0.0.0 and give its process_id and path: the user " +
      "opens it on the internal network. When the project needs it, open it only on this computer " +
      "(open_on localhost) or on the tailnet (open_on tailscale), or give a url, and say why in " +
      "`note`. Naru makes the address and checks that it answers. Use a command or a file only " +
      "when the result is not something to open in a browser.",
    z.strictObject({
      job_goal_id: Id.describe("The job: the user's goal instruction id."),
      summary: Text().describe("Two or three sentences on what is done, for the user."),
      check: z.discriminatedUnion("kind", [
        z.strictObject({
          kind: z.literal("process"),
          process_id: Id,
          path: z.string().trim().max(1_024).optional().describe("Path to open, such as /tags."),
          port: z.number().int().min(1).max(65_535).optional(),
          open_on: z
            .enum(["lan", "localhost", "tailscale"])
            .optional()
            .describe(
              "Where the user opens it; lan (the internal network) unless the project needs else.",
            ),
          note: CheckNote,
        }),
        z.strictObject({
          kind: z.literal("url"),
          url: z.string().trim().max(1_024),
          note: CheckNote,
        }),
        z.strictObject({ kind: z.literal("command"), command: Text(1_024), note: CheckNote }),
        z.strictObject({
          kind: z.literal("file"),
          path: z.string().trim().max(1_024),
          note: CheckNote,
        }),
      ]),
      test_flow: z
        .array(JobTestStepSchema)
        .min(1)
        .max(JOB_TEST_STEP_LIMIT)
        .describe("Steps in order; `link` is a path on the check address or a whole address."),
      decisions: z
        .array(
          z.strictObject({
            question: Text(NARU_AGENT_LIMITS.titleCharacters),
            context: z.string().trim().max(NARU_AGENT_LIMITS.listItemCharacters).optional(),
            options: z.array(HandoffOptionSchema).min(2).max(6),
            recommended: Text(NARU_AGENT_LIMITS.titleCharacters).describe("One option's label."),
          }),
        )
        .max(JOB_DECISION_LIMIT)
        .optional(),
      changed: List.optional(),
      verified: List.optional(),
      notes: List.optional(),
    }),
    async (core, context, input, runtime) => {
      const note = input.check.note === undefined ? {} : { note: input.check.note };
      const check: JobReportCheckInput =
        input.check.kind === "process"
          ? {
              kind: "process",
              processId: input.check.process_id,
              ...(input.check.path === undefined || input.check.path === ""
                ? {}
                : { path: input.check.path }),
              ...(input.check.open_on === undefined ? {} : { openOn: input.check.open_on }),
              ...note,
            }
          : input.check.kind === "url"
            ? { kind: "url", url: input.check.url, ...note }
            : input.check.kind === "command"
              ? { kind: "command", command: input.check.command, ...note }
              : { kind: "file", path: input.check.path, ...note };
      const report = {
        goalId: input.job_goal_id,
        summary: input.summary,
        check,
        testFlow: input.test_flow,
        changed: input.changed ?? [],
        verified: input.verified ?? [],
        notes: input.notes ?? [],
        decisions: (input.decisions ?? []).map((decision) => ({
          question: decision.question,
          ...(decision.context === undefined ? {} : { context: decision.context }),
          options: decision.options,
          recommended: decision.recommended,
        })),
      };
      if (core.commandRecorded(context.actor, context.idempotencyKey)) {
        return core.reportJob(context, report, { url: null, reach: null, checkedAt: null });
      }
      return core.reportJob(
        context,
        report,
        await resolveCheck(core, context.actor, runtime, input.check),
      );
    },
  ),
  readTool(
    "get_handoff_status",
    "Read a handoff and, once resolved, the human decision.",
    z.strictObject({ handoff_id: Id }),
    (core, actor, input) => core.getHandoff(actor, input.handoff_id),
  ),
  writeTool(
    "submit_review",
    "Submit a correctness or intent review. Judge intent against the original user instructions " +
      "and approved contract, not only the worker's summary. A verdict other than pass sends a task " +
      "in review back to running. For a room pass, send the full git HEAD you inspected as reviewed_commit and the task intentVersion from read_room as intent_version.",
    z.strictObject({
      task_id: Id,
      run_id: Id.optional(),
      kind: ReviewKindSchema,
      verdict: ReviewVerdictSchema,
      findings: Text().describe(
        "Lead with the impact of an issue or what passed. Put evidence after a blank line.",
      ),
      reviewed_commit: z
        .string()
        .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u)
        .optional(),
      intent_version: z
        .string()
        .regex(/^[0-9a-f]{64}$/u)
        .optional(),
    }),
    (core, context, input) =>
      core.submitReview(context, {
        taskId: input.task_id,
        ...(input.run_id === undefined ? {} : { runId: input.run_id }),
        kind: input.kind,
        verdict: input.verdict,
        findings: input.findings,
        ...(input.reviewed_commit === undefined ? {} : { reviewedCommit: input.reviewed_commit }),
        ...(input.intent_version === undefined ? {} : { intentVersion: input.intent_version }),
      }),
  ),
  readTool(
    "get_merge_gate",
    "Check whether a task may be integrated: latest correctness and intent reviews must pass and no " +
      "open handoff may block it.",
    z.strictObject({ task_id: Id }),
    (core, actor, input) => core.mergeGate(actor, input.task_id),
  ),
  writeTool(
    "publish_artifact",
    "Record a commit, branch, file, test result, document, URL or report reference for a task.",
    z.strictObject({
      task_id: Id,
      run_id: Id.optional(),
      kind: ArtifactKindSchema,
      reference: Text(NARU_AGENT_LIMITS.referenceCharacters),
      summary: Text().optional(),
      exit_code: z.number().int().optional(),
    }),
    (core, context, input) =>
      core.publishArtifact(context, {
        taskId: input.task_id,
        ...(input.run_id === undefined ? {} : { runId: input.run_id }),
        kind: input.kind,
        reference: input.reference,
        ...(input.summary === undefined ? {} : { summary: input.summary }),
        ...(input.exit_code === undefined ? {} : { exitCode: input.exit_code }),
      }),
  ),
  readTool(
    "read_events",
    "Read Naru events after a sequence number in your scope. Events carry references only.",
    z.strictObject({
      after_seq: z.number().int().min(0),
      limit: z.number().int().min(1).max(NARU_AGENT_LIMITS.eventReadLimit).optional(),
    }),
    (core, actor, input) =>
      core.readEvents(actor, {
        afterSeq: input.after_seq,
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      }),
  ),
  writeTool(
    "start_process",
    "Run a long-lived or interactive command (dev server, ansible) in a terminal the user can see " +
      "in Naru. Naru records it first; use keep='run' to stop it when your run finishes. Never put " +
      "secrets in the command.",
    z.strictObject({
      project_id: Id.optional(),
      task_id: Id.optional(),
      run_id: Id.optional(),
      purpose: Text(NARU_AGENT_LIMITS.titleCharacters).describe("Short label shown to the user."),
      command: Text().describe("Shell command line, typed into a login shell in the project."),
      ports: z.array(z.number().int().min(1).max(65_535)).max(8).optional(),
      keep: SharedProcessKeepSchema.default("keep"),
    }),
    (core, context, input, runtime) =>
      requireRuntime(runtime, "processes").start(context, {
        projectId: ownProject(core, context.actor, input.project_id),
        ...(input.task_id === undefined ? {} : { taskId: input.task_id }),
        ...(input.run_id === undefined ? {} : { runId: input.run_id }),
        purpose: input.purpose,
        command: input.command,
        ports: input.ports ?? [],
        keep: input.keep,
      }),
  ),
  writeTool(
    "start_preview",
    "Serve what the person checks from your work place on the port Naru keeps for it, so they keep " +
      "one address through new versions and restarts. Give the command that serves it: Naru runs " +
      "it with PORT and HOST=0.0.0.0 set, so it must listen on them (for example `pnpm dev --port " +
      "$PORT --host $HOST`). It replaces the work place's last preview, and Naru starts it again " +
      "while the job is open. Returns the address on the internal network, the port, the commit it " +
      "serves and its process_id, which a result report's check can name.",
    z.strictObject({
      project_id: Id.optional().describe(
        "The work place: your worktree or your project. Where you work by default.",
      ),
      command: Text(1_024),
      path: z.string().trim().max(1_024).optional().describe("Path to open, such as /tags."),
    }),
    (core, context, input, runtime) =>
      requireRuntime(runtime, "previews").startPreview(context, {
        workProjectId: input.project_id ?? workPlace(core, context.actor),
        command: input.command,
        ...(input.path === undefined ? {} : { path: input.path }),
      }),
  ),
  readTool(
    "list_previews",
    "List your project's previews: each work place's address, port, status and the commit it " +
      "serves next to the work place's HEAD now.",
    z.strictObject({}),
    (core, actor, _input, runtime) =>
      Promise.all(
        core
          .listPreviews(actor)
          .map((preview) => requireRuntime(runtime, "previews").view(preview)),
      ),
  ),
  writeTool(
    "stack_draft",
    "Stack a draft of your work place now, under a name: an alternative you will offer the person " +
      "(e.g. 'A: 목록형'). Make one alternative, stack it, make the next, stack it, then ask a " +
      "product-decision whose options name their draft_seq: the person sees them side by side " +
      "and picks one. Continue from the picked draft's ref. Returns its draft_seq and ref.",
    z.strictObject({
      label: Text(80).describe("Its name for the person, e.g. 'A: 목록형'."),
      project_id: Id.optional().describe(
        "The work place: your worktree or your project. Where you work by default.",
      ),
    }),
    async (core, context, input, runtime) => {
      if (context.actor.kind !== "agent") {
        throw new AgentPlatformError("AGENT_ROLE_DENIED", "Agents stack drafts.");
      }
      const place = input.project_id ?? workPlace(core, context.actor);
      core.authorizePreview(context.actor, place);
      const draft = await requireRuntime(runtime, "drafts").stack(
        place,
        context.actor.agentSessionId,
        input.label,
      );
      if (draft === null) {
        throw new AgentPlatformError(
          "AGENT_INVALID_STATE",
          "No draft: the work place is not a git repository Naru can read.",
        );
      }
      return {
        id: draft.id,
        draft_seq: draft.seq,
        ref: draft.ref,
        label: draft.label ?? null,
        picture: draft.picture,
      };
    },
  ),
  readTool(
    "list_drafts",
    "List the drafts Naru stacked of a work place, oldest first: each draft's number (the person " +
      "names a draft by it, e.g. '3번 판'), its id (match chosenDraftId), git ref, whether the person starred it and whether " +
      "it has a picture. To go back to a draft or show it again, restore the work place's files " +
      "from its ref and start the preview; Naru stacks the result as the next draft.",
    z.strictObject({
      project_id: Id.optional().describe(
        "The work place: your worktree or your project. Where you work by default.",
      ),
    }),
    (core, actor, input) =>
      core.listDrafts(actor, input.project_id ?? workPlace(core, actor)).map((draft) => ({
        id: draft.id,
        seq: draft.seq,
        ref: draft.ref,
        commit: draft.commit,
        starred: draft.starredAt !== null,
        picture: draft.picture,
        createdAt: draft.createdAt,
      })),
  ),
  writeTool(
    "send_process_input",
    "Type into your own process (include \\r to press Enter); recorded verbatim. Fails with " +
      "AGENT_HELD_BY_HUMAN while the user holds it. Never type secrets: when a password or secret " +
      "is asked for, request a terminal-control handoff instead.",
    z.strictObject({ process_id: Id, text: z.string().min(1).max(4_096) }),
    (_core, context, input, runtime) =>
      requireRuntime(runtime, "processes").input(context, input.process_id, input.text),
  ),
  readTool(
    "read_process_screen",
    "Read the process's current screen and recent output as plain text (not stored by Naru).",
    z.strictObject({ process_id: Id, lines: z.number().int().min(1).max(400).optional() }),
    (_core, actor, input, runtime) =>
      requireRuntime(runtime, "processes").read(actor, input.process_id, input.lines ?? 80),
  ),
  readTool(
    "stop_process",
    "Stop a process at once, leaving its terminal (orchestrators may stop any process of their " +
      "project). To turn a server off, end it with Ctrl+C and close_process instead.",
    z.strictObject({ process_id: Id }),
    (_core, actor, input, runtime) =>
      requireRuntime(runtime, "processes").stop(actor, input.process_id),
  ),
  writeTool(
    "close_process",
    "Close a process's terminal once nobody needs it (AP-D041). First end what runs in it yourself: " +
      'send Ctrl+C ("\\u0003") with send_process_input and read the screen until it has stopped. ' +
      "Then this ends the shell left in the terminal, removes it from the user's workspace and " +
      "takes the process off the lists. Fails with AGENT_HELD_BY_HUMAN while the user holds it.",
    z.strictObject({ process_id: Id }),
    (_core, context, input, runtime) =>
      requireRuntime(runtime, "processes").closeProcess(context, input.process_id),
  ),
  readTool(
    "list_processes",
    "List the shared processes of a project with their status, ports and holder.",
    z.strictObject({ project_id: Id.optional() }),
    (core, actor, input) =>
      core.listSharedProcesses(actor, ownProject(core, actor, input.project_id)),
  ),
  writeTool(
    "spawn_agent",
    "Start a new Naru-managed agent session in a project (visible and controllable in Naru). Use it " +
      "for separate, long, shared-write or human-facing work instead of a native subagent; then " +
      "give it work with `delegate`. Pass `task_id` for a worker or reviewer: it then belongs to " +
      "that task's job (its workspace in Naru) and starts in the task's worktree, so create the " +
      "worktree first.",
    z.strictObject({
      project_id: Id.optional(),
      role: z.enum(["project-orchestrator", "worker", "reviewer", "specialist"]),
      runtime: z
        .enum(["claude", "codex"])
        .default("claude")
        .describe("Which coding agent runs it; pick what the work and the user ask for."),
      task_id: Id.optional().describe(
        "The task it will work on or review; it starts in that task's worktree if there is one.",
      ),
      role_line: RoleLineSchema.optional().describe(
        "What it is for, in one short line in the person's language (e.g. '로그인 화면 리뷰'). The " +
          "person and other agents see it beside its name.",
      ),
    }),
    (core, context, input, runtime) => {
      // A room's worker calls its peers into its room instead (AP-D089).
      const agents = requireRuntime(runtime, "agents");
      if (input.role !== "project-orchestrator" && core.agentRoom(context.actor) !== null) {
        if (agents.call === undefined) throw runtimeUnavailable();
        return agents.call(context, {
          projectId: input.project_id ?? ownProject(core, context.actor, undefined),
          role: input.role,
          runtime: input.runtime,
          ...(input.task_id === undefined ? {} : { taskId: input.task_id }),
          ...(input.role_line === undefined ? {} : { roleLine: input.role_line }),
        });
      }
      return agents.spawn(context, {
        projectId: ownProject(core, context.actor, input.project_id),
        role: input.role,
        runtime: input.runtime,
        ...(input.task_id === undefined ? {} : { taskId: input.task_id }),
        ...(input.role_line === undefined ? {} : { roleLine: input.role_line }),
      });
    },
  ),
  // Rooms (AP-D087~D091) ------------------------------------------------------------------------
  writeTool(
    "say",
    "Say something in your room (the job the person opened with you), or, as a project " +
      "orchestrator, answer the person in your project's place (leave room_id out). Name whom it " +
      "is for in `to`: `person`, `all` (everyone in the room) or agents by name word. Words wake " +
      "only whom they are for, and everyone in the room sees them, the person too. Write to the " +
      "person as in a direct conversation, in their language: first paragraph the point. Words " +
      "between agents have a limit. Continue independent work and report concrete blockers. " +
      "Do not ask for a message to reset the limit.",
    z.strictObject({
      room_id: Id.optional().describe("The room (its job id). Leave out for your project's place."),
      to: z
        .array(z.string().trim().min(1).max(80))
        .min(1)
        .max(12)
        .describe(`Whom it is for: "${TALK_PERSON}", "${TALK_ALL}" or agents' name words.`),
      text: Text(NARU_AGENT_LIMITS.instructionCharacters),
      opens_room_from: Id.optional().describe(
        "Orchestrator only, in the place: the id of the person's words that belong in a room of " +
          "their own (a new feature or a plan). The person gets a button to open it with them.",
      ),
    }),
    (core, context, input) =>
      core.say(context, {
        roomId:
          input.room_id ??
          (core.isOrchestrator(context.actor) ? null : core.agentRoom(context.actor)),
        to: input.to,
        text: input.text,
        ...(input.opens_room_from === undefined ? {} : { opensFrom: input.opens_room_from }),
      }),
  ),
  readTool(
    "read_room",
    "Read a room: the person's first words, who is in it (members and the orchestrators " +
      "watching), the last words verbatim with who said them to whom, its tasks, shared " +
      "documents, open merge asks and how many words agents exchanged since the person last spoke.",
    z.strictObject({
      room_id: Id.optional().describe("The room (its job id); yours when left out."),
    }),
    (core, actor, input) => core.readRoom(actor, input.room_id ?? null),
  ),
  writeTool(
    "call_worker",
    "Call another agent into your room: a worker for a piece of the work, a worker of another " +
      "project for its part there (it works in that project's own worktree), or a reviewer for a " +
      "task. Then tell it what to do with `say`. A room calls up to its limit of workers itself; " +
      "past it Naru asks the person. A room's reviewer comes by itself: move your task to " +
      "`review` and Naru calls one. Split rooms only when the person asks.",
    z.strictObject({
      project_id: Id.optional().describe("The project it works in; yours when left out."),
      role: z.enum(["worker", "reviewer", "specialist"]),
      runtime: z
        .enum(["claude", "codex", "antigravity"])
        .default("claude")
        .describe(
          "Which coding agent runs it; pick what the person asks for. `antigravity` is Google's " +
            "Antigravity CLI (agy, Gemini models such as Gemini 4 Neon): call it so instead of " +
            "running agy in a terminal, so it is in the room.",
        ),
      task_id: Id.optional().describe("The task it works on or reviews."),
      role_line: RoleLineSchema.describe(
        "What it is for, in one short line in the person's language (e.g. 'Pi에 coturn 올리기').",
      ),
      why: Text(NARU_AGENT_LIMITS.listItemCharacters)
        .optional()
        .describe("Why the room needs it, for the person if Naru has to ask them."),
    }),
    (core, context, input, runtime) => {
      const agents = requireRuntime(runtime, "agents");
      if (agents.call === undefined) throw runtimeUnavailable();
      return agents.call(context, {
        projectId: input.project_id ?? ownProject(core, context.actor, undefined),
        role: input.role,
        runtime: input.runtime,
        roleLine: input.role_line,
        ...(input.task_id === undefined ? {} : { taskId: input.task_id }),
        ...(input.why === undefined ? {} : { why: input.why }),
      });
    },
  ),
  writeTool(
    "name_room",
    "Give your room a short name the person sees in their stream (e.g. 'coturn 붙이기'), once " +
      "you understand the work, and say which stage it is in when that changes: `talk` (still " +
      "understanding), `doc` (writing the plan document), `build` (making it).",
    z.strictObject({
      room_id: Id.optional(),
      title: Text(80).optional(),
      stage: z.enum(["talk", "doc", "build"]).optional(),
    }),
    (core, context, input) =>
      core.setRoomTitle(context, {
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.stage === undefined ? {} : { stage: input.stage }),
        ...(input.room_id === undefined ? {} : { roomId: input.room_id }),
      }),
  ),
  writeTool(
    "share_document",
    "Share a document you wrote with your room, e.g. the plan in docs/plans/<name>.md of your " +
      "worktree. The person reads it beside the conversation; share the same path again after " +
      "changing it.",
    z.strictObject({
      room_id: Id.optional(),
      path: Text(1_024).describe("Path relative to your work place (your worktree, else project)."),
      title: Text(NARU_AGENT_LIMITS.titleCharacters),
      work_project_id: Id.optional().describe("Another of your work places, if not your own."),
    }),
    (core, context, input) =>
      core.shareRoomDocument(context, {
        path: input.path,
        title: input.title,
        ...(input.room_id === undefined ? {} : { roomId: input.room_id }),
        ...(input.work_project_id === undefined ? {} : { workProjectId: input.work_project_id }),
      }),
  ),
  writeTool(
    "request_merge",
    "Ask to merge your room's task once it is done, reviewed and committed in its worktree. " +
      "Report the outcome and checks briefly in room chat first. " +
      "Naru keeps the current commit and asks the person after the orchestrator's OK. " +
      "Do not ask in chat or repeat a held request. After both approvals call merge_task. " +
      "A new commit needs a new ask.",
    z.strictObject({
      task_id: Id,
      note: Text(NARU_AGENT_LIMITS.listItemCharacters).describe(
        "One short sentence naming what changes for the person and any important limitation. Keep logs and file lists out.",
      ),
    }),
    (_core, context, input, runtime) => {
      const workspace = requireRuntime(runtime, "workspace");
      if (workspace.requestMerge === undefined) throw runtimeUnavailable();
      return workspace.requestMerge(context, { taskId: input.task_id, note: input.note });
    },
  ),
  writeTool(
    "answer_merge",
    "As the project orchestrator, answer a room's merge ask: look at what other rooms change and " +
      "run now (get_changes, list_tasks), then say OK, or say to wait and why (the order, an " +
      "overlap, a shared resource). Release a hold by answering that same request when clear. " +
      "Several asks at once: answer in the order to merge.",
    z.strictObject({
      request_id: Id,
      ok: z.boolean(),
      note: Text(NARU_AGENT_LIMITS.listItemCharacters)
        .describe(
          "If held, say what blocks it and what would clear it in one line. Optional for approval.",
        )
        .optional(),
    }),
    (core, context, input) =>
      core.answerMerge(context, {
        requestId: input.request_id,
        as: "lead",
        approve: input.ok,
        ...(input.note === undefined ? {} : { note: input.note }),
      }),
  ),
  readTool(
    "get_changes",
    "What a room's work places changed against their project: files with added and removed " +
      "lines, per task worktree. An orchestrator uses it to see overlaps between rooms.",
    z.strictObject({ room_id: Id.optional() }),
    (core, actor, input, runtime) => {
      const workspace = requireRuntime(runtime, "workspace");
      if (workspace.roomChanges === undefined) throw runtimeUnavailable();
      const read = core.readRoom(actor, input.room_id ?? null);
      return workspace.roomChanges(core.roomWorkPlaces(read.room.id));
    },
  ),
  readTool(
    "list_conversations",
    "The conversation map of your project: its agents and the conversations the person opened " +
      "in Naru Panes, each with its name, one-line role, work place and state. Use a person's " +
      "conversation's name with talk_to_pane.",
    z.strictObject({ project_id: Id.optional() }),
    (core, actor, input) =>
      core.listConversations(actor, ownProject(core, actor, input.project_id)),
  ),
  writeTool(
    "talk_to_pane",
    "Say something to a conversation the person opened in a Naru Pane, by its name (the word or " +
      "project-word, from list_conversations). It waits over that Pane until the person puts it " +
      "in; its agent answers you by your name. Usually a few lines: leave out what that " +
      "conversation can read itself and standing rules it already loads.",
    z.strictObject({
      pane: Text(80).describe("The conversation's name word or full name."),
      text: Text(NARU_AGENT_LIMITS.instructionCharacters),
    }),
    (core, context, input) => core.talkToPane(context, { pane: input.pane, text: input.text }),
  ),
  readTool(
    "list_agents",
    "List the Naru-managed agents of a project: name word, role, runtime, status, parent and " +
      "whether a person holds them. An agent's name is `project-word`; the word alone names it, " +
      "for the person and in every tool that takes an agent.",
    z.strictObject({ project_id: Id.optional() }),
    (core, actor, input) =>
      core.listAgentSessions(actor, ownProject(core, actor, input.project_id)),
  ),
  readTool(
    "get_task_detail",
    "Read a task with its runs, reviews, artifacts (branches, commits, test results) and merge gate.",
    z.strictObject({ task_id: Id }),
    (core, actor, input) => core.getTaskDetail(actor, input.task_id),
  ),
  readTool(
    "interrupt_agent",
    "Stop the running turn of a worker, reviewer or specialist in your project (orchestrators " +
      "only). Fails while a person holds or writes to it.",
    z.strictObject({ agent_session_id: AgentRef }),
    (core, actor, input, runtime) =>
      requireRuntime(runtime, "agents").interrupt(
        actor,
        core.resolveAgentReference(actor, input.agent_session_id),
      ),
  ),
  writeTool(
    "create_worktree",
    "Create a git worktree and branch for a task next to the project (within Naru's approved " +
      "roots) and connect it as a Naru project the user can open. Work there, publish commits, " +
      "then ask for reviews; merge_task integrates the branch.",
    z.strictObject({
      task_id: Id,
      slug: Text(40).describe("Short name for the branch and folder, e.g. login-screen."),
    }),
    (_core, context, input, runtime) =>
      requireRuntime(runtime, "workspace").createWorktree(context, {
        taskId: input.task_id,
        slug: input.slug,
      }),
  ),
  writeTool(
    "merge_task",
    "Integrate a task's branch into the branch checked out in its project with a merge commit " +
      "once the merge gate is open, and mark the task done. Naru never pushes. A conflict is undone " +
      "and refused: merge the project branch into the task branch in its worktree, resolve it, get " +
      "it reviewed again.",
    z.strictObject({ task_id: Id }),
    (_core, context, input, runtime) =>
      requireRuntime(runtime, "workspace").merge(context, { taskId: input.task_id }),
  ),
  writeTool(
    "open_pane",
    "Open a Files or Docs view for the user in Naru, marked as opened by an agent, e.g. a test " +
      "plan or the file to look at.",
    z.strictObject({
      project_id: Id.optional(),
      kind: z.enum(["files", "docs"]),
      title: Text(NARU_AGENT_LIMITS.titleCharacters),
      path: z
        .string()
        .trim()
        .min(1)
        .max(1_024)
        .optional()
        .describe("Path relative to the project; Docs opens documents under docs/."),
    }),
    (core, context, input, runtime) =>
      requireRuntime(runtime, "workspace").openPane(context, {
        projectId: ownProject(core, context.actor, input.project_id),
        kind: input.kind,
        title: input.title,
        ...(input.path === undefined ? {} : { path: input.path }),
      }),
  ),
];

/**
 * Tools only Naru's own hook bin calls (AP-D015, AP-D002-2). They are not advertised over MCP and
 * the MCP bin refuses names it does not advertise.
 */
export const HOOK_TOOLS: readonly AgentTool[] = [
  {
    name: "hook.native_message.authorize",
    description: "Sender-side check for a native Claude cross-session message.",
    input: z.strictObject({
      tool_use_id: z.string().min(1).max(200),
      to: z.string().min(1).max(200),
      message: z.string().min(1).max(NARU_AGENT_LIMITS.instructionCharacters),
      sender_pids: z.array(z.number().int().positive()).max(8),
    }),
    run: (core, actor, raw) => {
      const input = HOOK_TOOLS[0]!.input.parse(raw) as {
        tool_use_id: string;
        to: string;
        message: string;
        sender_pids: number[];
      };
      return core.authorizeNativeMessage(
        { actor, idempotencyKey: `native:${input.tool_use_id}` },
        { recipientName: input.to, message: input.message, senderPids: input.sender_pids },
      );
    },
  },
  {
    name: "hook.native_message.deliver",
    description: "Receiver-side check for an arriving cross-session message.",
    input: z.strictObject({
      prompt: z
        .string()
        .min(1)
        .max(NARU_AGENT_LIMITS.instructionCharacters * 2),
    }),
    run: (core, actor, raw) =>
      core.deliverNativeMessage(actor, HOOK_TOOLS[1]!.input.parse(raw) as { prompt: string }),
  },
  {
    name: "hook.tui_prompt",
    description: "A prompt a person typed directly into this managed session's TUI.",
    input: z.strictObject({
      prompt_id: z.string().min(1).max(200),
      prompt: z.string().min(1).max(NARU_AGENT_LIMITS.instructionCharacters),
    }),
    run: (core, actor, raw) => {
      const input = HOOK_TOOLS[2]!.input.parse(raw) as { prompt_id: string; prompt: string };
      return core.recordSessionTuiPrompt(
        { actor, idempotencyKey: `tui:${input.prompt_id}` },
        { verbatim: input.prompt },
      );
    },
  },
];

function ownProjectOrNull(
  core: AgentPlatformCore,
  actor: Actor & { kind: "agent" },
): string | null {
  return core.getAgentSession(actor, actor.agentSessionId).projectId;
}

function runtimeUnavailable(): AgentPlatformError {
  return new AgentPlatformError(
    "AGENT_RUNTIME_UNAVAILABLE",
    "Naru runs without managed runtimes here.",
  );
}

function invalid(field: string): AgentPlatformError {
  return new AgentPlatformError("AGENT_INVALID_REFERENCE", `${field} is required for this scope.`);
}

function mismatched(field: string, scope: string, belongsTo: string): AgentPlatformError {
  return new AgentPlatformError(
    "AGENT_INVALID_REFERENCE",
    `${field} is not used with scope_kind "${scope}"; it belongs to scope_kind "${belongsTo}". ` +
      `To reach a specific agent (for example a reviewer), use scope_kind "agent".`,
  );
}

/** MCP `tools/list` entries derived from the same schemas. */
export function mcpToolDefinitions(): {
  name: string;
  description: string;
  inputSchema: unknown;
}[] {
  return AGENT_TOOLS.map((tool) => {
    const schema = z.toJSONSchema(tool.input) as Record<string, unknown>;
    delete schema.$schema;
    return { name: tool.name, description: tool.description, inputSchema: schema };
  });
}
