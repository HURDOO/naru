import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  AGENT_ROLE_COMMANDS,
  AgentTaskStatusSchema,
  HANDOFF_ATTACHMENT_LIMIT,
  JobReportSchema,
  NARU_AGENT_LIMITS,
  StallCauseSchema,
  WORKER_TASK_STATUSES,
  type Actor,
  type AgentCommandName,
  type AgentEvent,
  type AgentEventType,
  type AgentOverview,
  type AgentPlatformErrorCode,
  type AgentRole,
  type AgentRuntime,
  type AgentSession,
  type AgentTask,
  type AgentTaskDetail,
  type AgentTaskStatus,
  type AgentWorktree,
  type Artifact,
  type Handoff,
  type HandoffPayload,
  type Instruction,
  type InstructionReceipt,
  type PaneHandover,
  type HandoffReceipt,
  type InstructionScope,
  type IntentContract,
  type JobMessage,
  type JobReport,
  type JobReportReach,
  type JobTestStep,
  type Plan,
  type ProjectStall,
  type Review,
  type Run,
  type SharedProcess,
  type StallCause,
  type WorkPreview,
  type WorkDraft,
  type PaneConversation,
  type PaneMessage,
} from "@naru/contracts/naru-agent/v1";
import { agentNameWordOf } from "./agent-names.js";
import type { AgentPlatformStore, JobState } from "./store.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export class AgentPlatformError extends Error {
  constructor(
    readonly code: AgentPlatformErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AgentPlatformError";
  }
}

export interface CommandContext {
  /** Derived by the transport (Gateway session or agent capability), never from tool arguments. */
  readonly actor: Actor;
  readonly idempotencyKey: string;
}

/** One conversation on the map as agents read it (AP-D080). */
export interface ConversationEntry {
  /** `project-word`; the word alone names it. */
  readonly name: string;
  readonly kind: "agent" | "person-pane";
  /** A managed agent's role, or the runtime of a conversation the person opened. */
  readonly role: string;
  readonly roleLine: string | null;
  /** The project or Naru worktree it works in, by name. */
  readonly workPlace: string | null;
  /** A managed agent's status (or held by the person); a Pane's activity or run. */
  readonly state: string;
  readonly agentSessionId: string | null;
  readonly paneId: string | null;
}

export interface AgentPlatformCoreOptions {
  readonly now?: () => Date;
  readonly newId?: () => string;
}

type EventDraft = {
  readonly type: AgentEventType;
  readonly projectId: string | null;
  readonly subjectId: string;
  readonly correlationId?: string | null;
  readonly data?: AgentEvent["data"];
};

/**
 * The single command/query entry point for Web UI, MCP and CLI (ARCHITECTURE §1). It enforces
 * infrastructure policy only: scope, role permissions, human holds, provenance and idempotency.
 * Product judgement stays with the orchestrator LLMs (INV-02).
 */
export class AgentPlatformCore {
  readonly #store: AgentPlatformStore;
  readonly #now: () => Date;
  readonly #newId: () => string;
  readonly #listeners = new Set<(event: AgentEvent) => void>();

  constructor(store: AgentPlatformStore, options: AgentPlatformCoreOptions = {}) {
    this.#store = store;
    this.#now = options.now ?? (() => new Date());
    this.#newId = options.newId ?? randomUUID;
  }

  /** Listeners run after commit; a lost notification is recovered by reading events by cursor. */
  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  // Instructions ---------------------------------------------------------------------------------

  /** A human instruction entered through Naru (Chat, Inbox, Project screen). */
  createHumanInstruction(
    context: CommandContext,
    input: {
      readonly scope: InstructionScope;
      readonly verbatim: string;
      readonly supersedesId?: string;
    },
  ): Instruction {
    this.#requireHuman(context.actor);
    return this.#command(
      context,
      "instruction.create",
      input,
      "instruction",
      (events) => {
        this.#assertScope(input.scope);
        if (input.supersedesId !== undefined) this.#requireSupersedable(input.supersedesId);
        const instruction = this.#instruction({
          scope: input.scope,
          author: { kind: "human" },
          channel: "naru-ui",
          originUserInstructionId: null,
          supersedesId: input.supersedesId ?? null,
          verbatim: input.verbatim,
        });
        events.push(instructionCreated(instruction));
        return instruction.id;
      },
      (id) => this.#requireInstruction(id),
    );
  }

  /**
   * A prompt the user submitted directly in the TUI of a Naru-managed agent session (AP-D002). Only
   * the Naru runtime integration (system actor) may record it; the author is the human.
   */
  recordTuiPrompt(
    context: CommandContext,
    input: { readonly agentSessionId: string; readonly verbatim: string },
  ): Instruction {
    if (context.actor.kind !== "system") {
      throw new AgentPlatformError(
        "AGENT_ROLE_DENIED",
        "Only the runtime integration records TUI prompts.",
      );
    }
    return this.#command(
      context,
      "instruction.tui",
      input,
      "instruction",
      (events) => {
        const session = this.#requireAgentSession(input.agentSessionId);
        const instruction = this.#instruction({
          scope: { kind: "agent", projectId: session.projectId, agentSessionId: session.id },
          author: { kind: "human" },
          channel: "tui",
          originUserInstructionId: null,
          supersedesId: null,
          verbatim: input.verbatim,
        });
        events.push(instructionCreated(instruction));
        return instruction.id;
      },
      (id) => this.#requireInstruction(id),
    );
  }

  /** An agent's delegation message; it must name the human instruction it serves (INV-01). */
  delegate(
    context: CommandContext,
    input: {
      readonly scope: InstructionScope;
      readonly verbatim: string;
      readonly originUserInstructionId: string;
    },
  ): Instruction {
    const asking = this.#askingAnotherProject(context.actor, input.scope);
    const agent = this.#authorize(
      context.actor,
      "instruction.delegate",
      asking === null ? scopeProjectId(input.scope) : asking.projectId,
    );
    return this.#command(
      context,
      "instruction.delegate",
      input,
      "instruction",
      (events) => {
        this.#assertScope(input.scope);
        const origin = this.#requireInstruction(input.originUserInstructionId);
        if (origin.author.kind !== "human") {
          throw new AgentPlatformError(
            "AGENT_INVALID_REFERENCE",
            "A delegation must reference the original human instruction.",
          );
        }
        if (asking !== null) {
          // Another project's help is part of the job it serves (AP-D077): the orchestrator asks
          // only for a job it works on, and that project joins the job.
          const { goal, tasks, delegations } = this.#jobWork(this.#jobGoalOf(origin.id));
          if (!this.#jobTouches(goal, tasks, delegations, asking.projectId)) {
            throw new AgentPlatformError(
              "AGENT_SCOPE_DENIED",
              "Ask another project only for a job of your own project.",
            );
          }
          if (this.#store.getJobState(goal.id)?.completedAt) {
            throw new AgentPlatformError("AGENT_INVALID_STATE", "The job is completed.");
          }
        }
        if (input.scope.kind === "agent")
          this.#assertNotHeld(context.actor, input.scope.agentSessionId);
        // A person stopped this agent on purpose; work sent to it would wait unseen (AP-D034).
        const recipients = this.#recipients(input.scope);
        // Task scope reaches the assignee only; with none, the work would reach nobody (AP-D083).
        if (input.scope.kind === "task" && recipients.length === 0) {
          throw new AgentPlatformError(
            "AGENT_INVALID_STATE",
            "The task has no assignee, so nobody would receive this. Set one with update_task " +
              "(assignee_agent_session_id), or give the work with scope_kind agent.",
          );
        }
        if (recipients.length > 0 && recipients.every((agent) => agent.status === "stopped")) {
          throw new AgentPlatformError(
            "AGENT_INVALID_STATE",
            "The person stopped this agent. Give the work to another agent or ask the person.",
          );
        }
        const instruction = this.#instruction({
          scope: input.scope,
          author: { kind: "agent", agentSessionId: agent!.id },
          channel: "mcp",
          originUserInstructionId: origin.id,
          supersedesId: null,
          verbatim: input.verbatim,
        });
        events.push(instructionCreated(instruction));
        return instruction.id;
      },
      (id) => this.#requireInstruction(id),
    );
  }

  /**
   * A project orchestrator asking another connected project (AP-D077), or null for any other
   * delegation. Only project scope: the other project's orchestrator takes it.
   */
  #askingAnotherProject(actor: Actor, scope: InstructionScope): AgentSession | null {
    if (actor.kind !== "agent" || scope.kind !== "project") return null;
    const agent = this.#store.getAgentSession(actor.agentSessionId);
    if (agent?.role !== "project-orchestrator" || agent.projectId === null) return null;
    if (scope.projectId === agent.projectId) return null;
    this.#requireProject(scope.projectId);
    if (this.#store.getWorktree(scope.projectId) !== null) {
      throw new AgentPlatformError(
        "AGENT_INVALID_REFERENCE",
        "Ask the project, not one of its worktrees.",
      );
    }
    return agent;
  }

  forgetInstruction(
    context: CommandContext,
    input: { readonly instructionId: string },
  ): Instruction {
    this.#requireHuman(context.actor);
    return this.#command(
      context,
      "instruction.forget",
      input,
      "instruction",
      (events) => {
        const instruction = this.#requireInstruction(input.instructionId);
        if (this.#store.forgetInstruction(instruction.id, this.#timestamp())) {
          events.push({
            type: "instruction.forgotten",
            projectId: scopeProjectId(instruction.scope),
            subjectId: instruction.id,
          });
        }
        return instruction.id;
      },
      (id) => this.#requireInstruction(id),
    );
  }

  /** Human instructions in force for a target; agents may only read inside their own scope. */
  getApplicableInstructions(actor: Actor, target: InstructionTarget): Instruction[] {
    return this.#applicableInstructions(actor, target, false);
  }

  /**
   * The person's words an agent works by (AP-D044): every instruction of an open job that has work,
   * and the latest of the rest (a goal not taken up yet, words typed to an agent). A completed job's
   * instructions and words to a cleaned-up agent leave it; reopening the job brings them back.
   */
  getInstructionsInForce(
    actor: Actor,
    target: InstructionTarget,
  ): { readonly instructions: Instruction[]; readonly earlierWordsLeftOut: number } {
    const all = this.#applicableInstructions(actor, target, true);
    // A goal is its own job; its next rounds name it (AP-D036).
    const jobOf = (instruction: Instruction): string | null =>
      instruction.originUserInstructionId ??
      (instruction.scope.kind === "global" || instruction.scope.kind === "project"
        ? instruction.id
        : null);
    const jobs = [...new Set(all.map(jobOf).filter((id): id is string => id !== null))];
    const work = this.#store.listGoalWork(jobs);
    const working = new Set([...work.tasks, ...work.delegations].map((item) => item.goalId));
    const words = all.filter((instruction) => !working.has(jobOf(instruction) ?? ""));
    const recent = new Set(words.slice(-RECENT_WORDS).map((instruction) => instruction.id));
    const left = new Set(
      words.filter((instruction) => !recent.has(instruction.id)).map((item) => item.id),
    );
    const instructions = all.filter((instruction) => !left.has(instruction.id));
    this.#recordReads(actor, instructions);
    return { instructions, earlierWordsLeftOut: left.size };
  }

  /** What an agent's tool call just returned to it, as read receipts (AP-D069). */
  #recordReads(actor: Actor, instructions: readonly Instruction[]): void {
    if (actor.kind !== "agent" || instructions.length === 0) return;
    this.#store.recordInstructionReads(
      actor.agentSessionId,
      instructions.map((instruction) => instruction.id),
      this.#timestamp(),
    );
  }

  /**
   * The instructions a turn of an agent started with (AP-D069): Naru delivered a wakeup that named
   * them and the runtime accepted the turn. Only Naru records this.
   */
  recordInstructionDeliveries(
    actor: Actor,
    input: { readonly agentSessionId: string; readonly instructionIds: readonly string[] },
  ): void {
    this.#requireSystem(actor);
    const known = input.instructionIds.filter((id) => this.#store.getInstruction(id) !== null);
    if (known.length === 0) return;
    this.#store.recordInstructionDeliveries(input.agentSessionId, known, this.#timestamp());
  }

  #applicableInstructions(
    actor: Actor,
    target: InstructionTarget,
    openJobsOnly: boolean,
  ): Instruction[] {
    const agent = this.#authorize(actor, "state.read", target.projectId);
    // Orchestrators also read what the person said directly to the project's agents, so a word
    // typed into one agent's chat ("I turned it off") is not lost to the rest of the team.
    const orchestrator =
      agent !== null &&
      (agent.role === "main-orchestrator" || agent.role === "project-orchestrator");
    return this.#store.listApplicableHumanInstructions({
      projectId: target.projectId,
      taskId: target.taskId ?? null,
      agentSessionId: target.agentSessionId ?? null,
      agentWords: orchestrator,
      openJobsOnly,
    });
  }

  /**
   * The work addressed to the acting agent (delegations to it or its tasks, by orchestrators or the
   * user; for a project orchestrator also to its project) and the original user instruction each
   * one serves, verbatim (AP-D002, A03).
   */
  getDelegatedWork(actor: Actor): {
    readonly instructions: Instruction[];
    readonly origins: Instruction[];
  } {
    if (actor.kind !== "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only an agent has delegated work.");
    }
    const agent = this.#authorize(actor, "state.read", this.#actorProject(actor))!;
    // A project orchestrator owns its project: work sent to the project is addressed to it too. A
    // second one (AP-D038) has only what is addressed to it by name; the project's work is its lead's.
    const leads =
      agent.role === "project-orchestrator" &&
      agent.projectId !== null &&
      this.leadProjectOrchestrator(agent.projectId)?.id === agent.id;
    // A completed job's work is done (AP-D044); reopening it addresses it again.
    const instructions = this.#store.listAddressedInstructions(
      agent.id,
      leads ? agent.projectId : null,
      50,
      { openJobsOnly: true },
    );
    const origins = this.#origins(instructions);
    this.#recordReads(actor, [...instructions, ...origins]);
    return { instructions, origins };
  }

  /**
   * What was said to one agent, by anyone, verbatim, for the person's conversation view (AP-D022):
   * the instructions addressed to it as `getDelegatedWork` reads them, for the main orchestrator
   * also the user's global instructions, and the user instruction each delegation serves. The
   * person's decisions on what it asked come along, to show as the person's words (AP-D035).
   */
  getAgentInstructions(
    actor: Actor,
    agentSessionId: string,
  ): {
    readonly instructions: Instruction[];
    readonly origins: Instruction[];
    readonly decisions: AgentDecision[];
  } {
    this.#requireHuman(actor);
    const agent = this.#requireAgentSession(agentSessionId);
    const addressed = this.#store.listAddressedInstructions(
      agent.id,
      agent.role === "project-orchestrator" ? agent.projectId : null,
      CONVERSATION_INSTRUCTIONS,
    );
    const global =
      agent.role === "main-orchestrator"
        ? this.#store
            .listApplicableHumanInstructions({
              projectId: null,
              taskId: null,
              agentSessionId: null,
            })
            .slice(-CONVERSATION_INSTRUCTIONS)
        : [];
    const instructions = [...addressed, ...global]
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .slice(-CONVERSATION_INSTRUCTIONS);
    return {
      instructions,
      origins: this.#origins(instructions),
      decisions: this.#decisionsFor(agent),
    };
  }

  /** The person's answers to this agent's questions, and to its intent contracts (AP-D035). */
  #decisionsFor(agent: AgentSession): AgentDecision[] {
    const answers: AgentDecision[] = this.#store
      .listAnsweredHandoffs(agent.id, CONVERSATION_INSTRUCTIONS)
      .filter((handoff) => handoff.resolution !== null && handoff.resolvedAt !== null)
      .map((handoff) => ({
        kind: "handoff",
        id: handoff.id,
        question: handoff.payload.reason,
        decision: handoff.resolution!.decision,
        chosenOption: handoff.resolution!.chosenOption,
        at: handoff.resolvedAt!,
      }));
    // Only a project orchestrator proposes a project's contract.
    const approvals: AgentDecision[] =
      agent.role === "project-orchestrator" && agent.projectId !== null
        ? this.#store
            .listContractApprovals(agent.projectId, CONVERSATION_INSTRUCTIONS)
            .map((approval) => ({
              kind: "contract",
              id: approval.contractId,
              version: approval.version,
              at: approval.at,
            }))
        : [];
    return [...answers, ...approvals].sort((left, right) => left.at.localeCompare(right.at));
  }

  #origins(instructions: readonly Instruction[]): Instruction[] {
    const originIds = [
      ...new Set(
        instructions
          .map((instruction) => instruction.originUserInstructionId)
          .filter((id): id is string => id !== null),
      ),
    ];
    return originIds
      .map((id) => this.#store.getInstruction(id))
      .filter((instruction): instruction is Instruction => instruction !== null);
  }

  /**
   * AP-D015 sender side: a managed Claude session is about to send a native cross-session message.
   * Naru allows only managed recipients in scope that no human holds, and records the verbatim
   * message as a delegation tied to the sender's originating user instruction.
   */
  authorizeNativeMessage(
    context: CommandContext,
    input: {
      readonly recipientName: string;
      readonly message: string;
      readonly senderPids: readonly number[];
    },
  ): Instruction {
    const sender = this.#authorize(
      context.actor,
      "message.send",
      this.#actorProject(context.actor),
    );
    if (sender === null) {
      throw new AgentPlatformError(
        "AGENT_ROLE_DENIED",
        "Only managed agents send native messages.",
      );
    }
    return this.#command(
      context,
      "native_message.authorize",
      input,
      "instruction",
      (events) => {
        const recipient = this.#nativeRecipient(input.recipientName);
        if (
          recipient.id === sender.id ||
          !(
            recipient.projectId === sender.projectId ||
            sender.role === "main-orchestrator" ||
            recipient.role === "main-orchestrator"
          )
        ) {
          throw new AgentPlatformError(
            "AGENT_SCOPE_DENIED",
            "The recipient is outside your scope.",
          );
        }
        this.#assertNotHeld(context.actor, recipient.id);
        const origin = this.#originFor(sender);
        const instruction = this.#instruction({
          scope: { kind: "agent", projectId: recipient.projectId, agentSessionId: recipient.id },
          author: { kind: "agent", agentSessionId: sender.id },
          channel: "native-message",
          originUserInstructionId: origin,
          supersedesId: null,
          verbatim: input.message,
        });
        this.#store.insertNativeMessage({
          instructionId: instruction.id,
          senderAgentSessionId: sender.id,
          recipientAgentSessionId: recipient.id,
          bodyDigest: nativeBodyDigest(input.message),
          senderPids: input.senderPids.filter((pid) => Number.isSafeInteger(pid) && pid > 1),
          createdAt: instruction.createdAt,
        });
        events.push(instructionCreated(instruction));
        return instruction.id;
      },
      (id) => this.#requireInstruction(id),
    );
  }

  /**
   * AP-D015 receiver side: a cross-session prompt arrived. It passes only when it matches an
   * authorized record for this recipient from a sender process Naru recorded; otherwise the hook
   * blocks it.
   */
  deliverNativeMessage(actor: Actor, input: { readonly prompt: string }): Instruction {
    const recipient = this.#authorize(actor, "state.read", this.#actorProject(actor));
    if (recipient === null) {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only managed agents receive messages.");
    }
    const parsed = parseCrossSessionPrompt(input.prompt);
    if (parsed === null) {
      throw new AgentPlatformError("AGENT_INVALID_REFERENCE", "Not a cross-session message.");
    }
    const appended: AgentEvent[] = [];
    const instruction = this.#store.transaction(() => {
      const match = this.#store
        .findPendingNativeMessages(recipient.id, nativeBodyDigest(parsed.body))
        .find((pending) => parsed.pid !== null && pending.senderPids.includes(parsed.pid));
      if (match === undefined) {
        throw new AgentPlatformError(
          "AGENT_INVALID_REFERENCE",
          "No authorized Naru record matches.",
        );
      }
      this.#store.markNativeMessageDelivered(match.instructionId, this.#timestamp());
      const delivered = this.#requireInstruction(match.instructionId);
      appended.push(
        this.#store.appendEvent({
          id: this.#newId(),
          type: "instruction.delivered",
          projectId: recipient.projectId,
          actor,
          subjectId: delivered.id,
          correlationId: delivered.originUserInstructionId,
          data: { channel: "native-message", sender: match.senderAgentSessionId },
          createdAt: this.#timestamp(),
        }),
      );
      return delivered;
    });
    this.#emit(appended);
    return instruction;
  }

  /**
   * A prompt a person typed directly into this managed session's TUI (AP-D002-2), reported by the
   * session's own Naru hook. Recorded as the human's instruction to that agent.
   */
  recordSessionTuiPrompt(
    context: CommandContext,
    input: { readonly verbatim: string },
  ): Instruction {
    const session = this.#authorize(context.actor, "state.read", this.#actorProject(context.actor));
    if (session === null) {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only a managed session reports its TUI.");
    }
    return this.#command(
      context,
      "instruction.tui",
      input,
      "instruction",
      (events) => {
        const instruction = this.#instruction({
          scope: { kind: "agent", projectId: session.projectId, agentSessionId: session.id },
          author: { kind: "human" },
          channel: "tui",
          originUserInstructionId: null,
          supersedesId: null,
          verbatim: input.verbatim,
        });
        events.push(instructionCreated(instruction));
        return instruction.id;
      },
      (id) => this.#requireInstruction(id),
    );
  }

  // Intent contracts and plans -------------------------------------------------------------------

  proposeIntentContract(
    context: CommandContext,
    input: {
      readonly projectId: string;
      readonly body: IntentContract["body"];
      readonly sourceInstructionId: string;
    },
  ): IntentContract {
    this.#authorize(context.actor, "intent_contract.propose", input.projectId);
    return this.#command(
      context,
      "intent_contract.propose",
      input,
      "intent_contract",
      (events) => {
        this.#requireProject(input.projectId);
        this.#requireInstruction(input.sourceInstructionId);
        const contract: IntentContract = {
          id: this.#newId(),
          projectId: input.projectId,
          version: this.#store.nextIntentContractVersion(input.projectId),
          status: "proposed",
          body: input.body,
          sourceInstructionId: input.sourceInstructionId,
          approvedByHandoffId: null,
          createdAt: this.#timestamp(),
        };
        this.#store.insertIntentContract(contract);
        events.push({
          type: "intent_contract.proposed",
          projectId: contract.projectId,
          subjectId: contract.id,
          data: { version: contract.version },
        });
        return contract.id;
      },
      (id) => this.#requireIntentContract(id),
    );
  }

  approveIntentContract(
    context: CommandContext,
    input: { readonly intentContractId: string; readonly handoffId?: string },
  ): IntentContract {
    this.#requireHuman(context.actor);
    return this.#command(
      context,
      "intent_contract.approve",
      input,
      "intent_contract",
      (events) => {
        const contract = this.#requireIntentContract(input.intentContractId);
        if (contract.status !== "proposed") {
          throw new AgentPlatformError(
            "AGENT_INVALID_STATE",
            "Only a proposed contract can be approved.",
          );
        }
        this.#store.approveIntentContract(contract.id, contract.projectId, input.handoffId ?? null);
        events.push({
          type: "intent_contract.approved",
          projectId: contract.projectId,
          subjectId: contract.id,
          data: { version: contract.version },
        });
        return contract.id;
      },
      (id) => this.#requireIntentContract(id),
    );
  }

  createPlan(
    context: CommandContext,
    input: { readonly projectId: string; readonly summary: string; readonly activate: boolean },
  ): Plan {
    const agent = this.#authorize(context.actor, "plan.create", input.projectId);
    return this.#command(
      context,
      "plan.create",
      input,
      "plan",
      (events) => {
        this.#requireProject(input.projectId);
        const plan: Plan = {
          id: this.#newId(),
          projectId: input.projectId,
          version: this.#store.nextPlanVersion(input.projectId),
          status: input.activate ? "active" : "draft",
          ownerAgentSessionId: agent?.id ?? null,
          summary: input.summary,
          intentContractId: this.#store.getApprovedIntentContract(input.projectId)?.id ?? null,
          createdAt: this.#timestamp(),
        };
        this.#store.insertPlan(plan);
        events.push({
          type: "plan.created",
          projectId: plan.projectId,
          subjectId: plan.id,
          data: { version: plan.version, status: plan.status },
        });
        return plan.id;
      },
      (id) => this.#requirePlan(id),
    );
  }

  // Tasks ----------------------------------------------------------------------------------------

  createTask(
    context: CommandContext,
    input: {
      readonly projectId: string;
      readonly planId?: string;
      readonly title: string;
      readonly purpose: string;
      readonly completionCriteria: readonly string[];
      readonly priority?: number;
      readonly assigneeAgentSessionId?: string;
      readonly originInstructionId: string;
      readonly dependsOn?: readonly string[];
    },
  ): AgentTask {
    this.#authorize(context.actor, "task.create", input.projectId);
    return this.#command(
      context,
      "task.create",
      input,
      "task",
      (events) => {
        this.#requireProject(input.projectId);
        if (input.planId !== undefined) this.#requirePlanInProject(input.planId, input.projectId);
        this.#requireOriginForProject(input.originInstructionId, input.projectId);
        const dependsOn = [...new Set(input.dependsOn ?? [])];
        for (const dependency of dependsOn) this.#requireTaskInProject(dependency, input.projectId);
        if (input.assigneeAgentSessionId !== undefined) {
          this.#requireAssignable(context.actor, input.assigneeAgentSessionId, input.projectId);
        }
        const now = this.#timestamp();
        const task: AgentTask = {
          id: this.#newId(),
          projectId: input.projectId,
          planId: input.planId ?? null,
          title: input.title,
          purpose: input.purpose,
          completionCriteria: [...input.completionCriteria],
          status: dependsOn.length === 0 ? "ready" : "pending",
          priority: input.priority ?? 500,
          assigneeAgentSessionId: input.assigneeAgentSessionId ?? null,
          originInstructionId: input.originInstructionId,
          intentContractId: this.#store.getApprovedIntentContract(input.projectId)?.id ?? null,
          dependsOn,
          revision: 1,
          createdAt: now,
          updatedAt: now,
        };
        this.#store.insertTask(task);
        events.push({
          type: "task.created",
          projectId: task.projectId,
          subjectId: task.id,
          data: { status: task.status, assignee: task.assigneeAgentSessionId },
        });
        return task.id;
      },
      (id) => this.#requireTask(id),
    );
  }

  updateTask(
    context: CommandContext,
    input: {
      readonly taskId: string;
      readonly expectedRevision: number;
      readonly status?: AgentTaskStatus;
      readonly priority?: number;
      readonly assigneeAgentSessionId?: string | null;
      readonly dependsOn?: readonly string[];
    },
  ): AgentTask {
    const current = this.#requireTask(input.taskId);
    const ownStatusOnly =
      input.priority === undefined &&
      input.assigneeAgentSessionId === undefined &&
      input.dependsOn === undefined;
    const agent = this.#authorizeTaskUpdate(context.actor, current, ownStatusOnly, input.status);
    return this.#command(
      context,
      "task.update",
      input,
      "task",
      (events) => {
        const task = this.#requireTask(input.taskId);
        if (task.revision !== input.expectedRevision) {
          throw new AgentPlatformError("AGENT_REVISION_STALE", "The task changed; read it again.");
        }
        const dependsOn =
          input.dependsOn === undefined ? task.dependsOn : [...new Set(input.dependsOn)];
        if (input.dependsOn !== undefined) {
          for (const dependency of dependsOn)
            this.#requireTaskInProject(dependency, task.projectId);
          if (this.#store.dependencyClosure(dependsOn).has(task.id)) {
            throw new AgentPlatformError(
              "AGENT_DEPENDENCY_CYCLE",
              "Task dependencies would form a cycle.",
            );
          }
        }
        if (input.assigneeAgentSessionId !== undefined && input.assigneeAgentSessionId !== null) {
          this.#requireAssignable(context.actor, input.assigneeAgentSessionId, task.projectId);
        }
        const next: AgentTask = {
          ...task,
          status: input.status ?? task.status,
          priority: input.priority ?? task.priority,
          assigneeAgentSessionId:
            input.assigneeAgentSessionId === undefined
              ? task.assigneeAgentSessionId
              : input.assigneeAgentSessionId,
          dependsOn,
          revision: task.revision + 1,
          updatedAt: this.#timestamp(),
        };
        if (!this.#store.updateTask(next, input.expectedRevision)) {
          throw new AgentPlatformError("AGENT_REVISION_STALE", "The task changed; read it again.");
        }
        events.push({
          type: "task.updated",
          projectId: next.projectId,
          subjectId: next.id,
          data: {
            status: next.status,
            previousStatus: task.status,
            revision: next.revision,
            by: agent?.role ?? context.actor.kind,
          },
        });
        return next.id;
      },
      (id) => this.#requireTask(id),
    );
  }

  listTasks(actor: Actor, projectId: string): AgentTask[] {
    this.#authorize(actor, "state.read", projectId);
    return this.#store.listTasks(projectId);
  }

  // Runs -----------------------------------------------------------------------------------------

  startRun(
    context: CommandContext,
    input: {
      readonly taskId: string;
      readonly agentSessionId?: string;
      readonly runtime: AgentRuntime;
      readonly model?: string;
    },
  ): Run {
    const task = this.#requireTask(input.taskId);
    this.#authorize(context.actor, "run.start", task.projectId);
    return this.#command(
      context,
      "run.start",
      input,
      "run",
      (events) => {
        if (input.agentSessionId !== undefined) {
          this.#requireAgentSessionInProject(input.agentSessionId, task.projectId);
        }
        const run: Run = {
          id: this.#newId(),
          taskId: task.id,
          agentSessionId: input.agentSessionId ?? null,
          runtime: input.runtime,
          model: input.model ?? null,
          status: "starting",
          attempt: this.#store.nextRunAttempt(task.id),
          errorClass: null,
          summary: null,
          startedAt: this.#timestamp(),
          finishedAt: null,
        };
        this.#store.insertRun(run);
        events.push({
          type: "run.started",
          projectId: task.projectId,
          subjectId: run.id,
          correlationId: task.id,
          data: { attempt: run.attempt, runtime: run.runtime },
        });
        return run.id;
      },
      (id) => this.#requireRun(id),
    );
  }

  reportProgress(
    context: CommandContext,
    input: { readonly runId: string; readonly summary: string; readonly status?: "running" },
  ): Run {
    const run = this.#requireRun(input.runId);
    const task = this.#requireTask(run.taskId);
    this.#authorizeRunActor(context.actor, "run.report_progress", task, run);
    return this.#command(
      context,
      "run.report_progress",
      input,
      "run",
      (events) => {
        const current = this.#requireRun(input.runId);
        if (isFinished(current.status)) {
          throw new AgentPlatformError("AGENT_INVALID_STATE", "The run already finished.");
        }
        this.#store.updateRun({ ...current, status: "running", summary: input.summary });
        events.push({
          type: "run.progress",
          projectId: task.projectId,
          subjectId: current.id,
          correlationId: task.id,
        });
        return current.id;
      },
      (id) => this.#requireRun(id),
    );
  }

  finishRun(
    context: CommandContext,
    input: {
      readonly runId: string;
      readonly status: "succeeded" | "failed" | "cancelled";
      readonly errorClass?: string;
      readonly summary?: string;
    },
  ): Run {
    const run = this.#requireRun(input.runId);
    const task = this.#requireTask(run.taskId);
    this.#authorizeRunActor(context.actor, "run.finish", task, run);
    return this.#command(
      context,
      "run.finish",
      input,
      "run",
      (events) => {
        const current = this.#requireRun(input.runId);
        if (isFinished(current.status)) {
          throw new AgentPlatformError("AGENT_INVALID_STATE", "The run already finished.");
        }
        this.#store.updateRun({
          ...current,
          status: input.status,
          errorClass: input.errorClass ?? null,
          summary: input.summary ?? current.summary,
          finishedAt: this.#timestamp(),
        });
        events.push({
          type: "run.finished",
          projectId: task.projectId,
          subjectId: current.id,
          correlationId: task.id,
          data: { status: input.status, errorClass: input.errorClass ?? null },
        });
        return current.id;
      },
      (id) => this.#requireRun(id),
    );
  }

  /**
   * Restart recovery (INV-07, SOURCE_SPEC §12): runs that were live when Naru stopped become
   * `unknown`. Success or failure is never invented; the runtime adapter must confirm it later.
   */
  markInterruptedRunsUnknown(
    context: CommandContext,
    filter: { readonly agentSessionId?: string } = {},
  ): Run[] {
    if (context.actor.kind !== "system") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only Naru recovery marks runs unknown.");
    }
    const changed: Run[] = [];
    const events: AgentEvent[] = [];
    this.#store.transaction(() => {
      for (const run of this.#store.listRunsByStatus(["starting", "running"])) {
        // Recovery is per runtime: a run whose agent came back keeps running (A13).
        if (filter.agentSessionId !== undefined && run.agentSessionId !== filter.agentSessionId) {
          continue;
        }
        const next: Run = { ...run, status: "unknown" };
        this.#store.updateRun(next);
        changed.push(next);
        const task = this.#requireTask(run.taskId);
        events.push(
          this.#store.appendEvent({
            id: this.#newId(),
            type: "run.finished",
            projectId: task.projectId,
            actor: context.actor,
            subjectId: run.id,
            correlationId: task.id,
            data: { status: "unknown", errorClass: null },
            createdAt: this.#timestamp(),
          }),
        );
      }
    });
    this.#emit(events);
    return changed;
  }

  // Agent sessions -------------------------------------------------------------------------------

  registerAgentSession(
    context: CommandContext,
    input: {
      readonly projectId: string | null;
      readonly role: AgentRole;
      readonly runtime: AgentRuntime;
      readonly runtimeSessionRef?: string;
      readonly parentAgentSessionId?: string;
      readonly native: boolean;
      readonly observation: AgentSession["observation"];
      readonly conversationWriter: AgentSession["conversationWriter"];
      /** The task it is started for and the worktree it works in (AP-D049). */
      readonly taskId?: string;
      readonly workProjectId?: string;
      /** What it is for, in one line (AP-D080). */
      readonly roleLine?: string;
    },
  ): AgentSession {
    const agent = this.#authorize(context.actor, "agent_session.register", input.projectId);
    if (agent !== null && roleRank(input.role) <= roleRank(agent.role)) {
      throw new AgentPlatformError(
        "AGENT_ROLE_DENIED",
        "An agent may only register sessions below its own role.",
      );
    }
    return this.#command(
      context,
      "agent_session.register",
      input,
      "agent_session",
      (events) => {
        if (input.projectId !== null) this.#requireProject(input.projectId);
        if (input.role !== "main-orchestrator" && input.projectId === null) {
          throw new AgentPlatformError(
            "AGENT_SCOPE_DENIED",
            "Only the main orchestrator is global.",
          );
        }
        if (input.parentAgentSessionId !== undefined) {
          this.#requireAgentSession(input.parentAgentSessionId);
        }
        const now = this.#timestamp();
        const id = this.#newId();
        const session: AgentSession = {
          id,
          projectId: input.projectId,
          role: input.role,
          runtime: input.runtime,
          runtimeSessionRef: input.runtimeSessionRef ?? null,
          parentAgentSessionId: input.parentAgentSessionId ?? null,
          native: input.native,
          observation: input.observation,
          conversationWriter: input.conversationWriter,
          humanHoldSince: null,
          status: "starting",
          paneId: null,
          launchMode: "runner",
          taskId: input.taskId ?? null,
          workProjectId: input.workProjectId ?? null,
          // Its name is `project-word`; the word alone names it while it is not cleaned up (AP-D070).
          nameWord: this.#store.freeNameWord(id),
          ...(input.roleLine === undefined ? {} : { roleLine: input.roleLine }),
          createdAt: now,
          updatedAt: now,
        };
        this.#store.insertAgentSession(session);
        events.push({
          type: "agent_session.registered",
          projectId: session.projectId,
          subjectId: session.id,
          data: { role: session.role, runtime: session.runtime, observation: session.observation },
        });
        return session.id;
      },
      (id) => this.#requireAgentSession(id),
    );
  }

  /**
   * Direct human intervention (AP-D005). While held, agent actors cannot delegate to or assign work
   * to this session; the release event wakes the orchestrators so they re-plan from current state.
   */
  setHumanHold(
    context: CommandContext,
    input: {
      readonly agentSessionId: string;
      readonly held: boolean;
      readonly reason: "takeover" | "release" | "disconnect-timeout" | "idle-timeout";
    },
  ): AgentSession {
    if (context.actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only a human or Naru changes a hold.");
    }
    return this.#command(
      context,
      "agent_session.hold",
      input,
      "agent_session",
      (events) => {
        const session = this.#requireAgentSession(input.agentSessionId);
        const now = this.#timestamp();
        if (input.held === (session.humanHoldSince !== null)) return session.id;
        if (input.held && session.retiredAt) throw retiredAgent();
        this.#store.updateAgentSession({
          ...session,
          humanHoldSince: input.held ? now : null,
          updatedAt: now,
        });
        events.push({
          type: input.held ? "agent_session.hold_started" : "agent_session.hold_released",
          projectId: session.projectId,
          subjectId: session.id,
          data: {
            reason: input.reason,
            heldSince: session.humanHoldSince,
          },
        });
        return session.id;
      },
      (id) => this.#requireAgentSession(id),
    );
  }

  /**
   * An agent starts a Naru-managed agent session below its own role (AP-D006, K4). The parent link
   * is recorded so the new session shows under its creator in Naru.
   */
  spawnAgentSession(
    context: CommandContext,
    input: {
      readonly projectId: string;
      readonly role: AgentRole;
      readonly runtime?: "claude" | "codex";
      /** The task it will work on or review (AP-D049): its job, and its worktree if it has one. */
      readonly taskId?: string;
      /** What it is for, in one line, for the conversation map (AP-D080). */
      readonly roleLine?: string;
    },
  ): AgentSession {
    const agent = this.#authorize(context.actor, "agent.spawn", input.projectId);
    const place = this.#workPlace(input.projectId, input.role, input.taskId);
    // One orchestrator per project (AP-D037): one that is down comes back when work is sent to it.
    if (
      agent?.role === "main-orchestrator" &&
      input.role === "project-orchestrator" &&
      !this.commandRecorded(context.actor, context.idempotencyKey) &&
      this.#store
        .listAgentSessions(place.projectId)
        .some((session) => session.role === "project-orchestrator")
    ) {
      throw new AgentPlatformError(
        "AGENT_INVALID_STATE",
        "This project already has an orchestrator. Delegate to it; Naru starts it again if it is down.",
      );
    }
    return this.registerAgentSession(context, {
      projectId: place.projectId,
      role: input.role,
      runtime: input.runtime ?? "claude",
      native: false,
      observation: "transcript",
      conversationWriter: "orchestrator",
      ...(agent === null ? {} : { parentAgentSessionId: agent.id }),
      ...(place.taskId === null ? {} : { taskId: place.taskId }),
      ...(place.workProjectId === null ? {} : { workProjectId: place.workProjectId }),
      ...(input.roleLine === undefined ? {} : { roleLine: input.roleLine }),
    });
  }

  /**
   * Where a new agent belongs and works (AP-D049). A worktree Naru made stands for its parent
   * project: the agent belongs there and works in the worktree. A task places it in that task's
   * job and in the task's worktree when there is one. Orchestrators take many jobs and stay in
   * the project.
   */
  #workPlace(
    projectId: string,
    role: AgentRole,
    taskId: string | undefined,
  ): {
    readonly projectId: string;
    readonly taskId: string | null;
    readonly workProjectId: string | null;
  } {
    const worktree = this.#store.getWorktree(projectId);
    const parentId = worktree?.parentProjectId ?? projectId;
    if (role === "main-orchestrator" || role === "project-orchestrator") {
      if (taskId !== undefined) {
        throw new AgentPlatformError(
          "AGENT_INVALID_REFERENCE",
          "Orchestrators take many jobs; start them without a task.",
        );
      }
      return { projectId: parentId, taskId: null, workProjectId: null };
    }
    const task = taskId ?? worktree?.taskId ?? null;
    if (task !== null) this.#requireTaskInProject(task, parentId);
    let workProjectId = worktree === null ? null : projectId;
    if (workProjectId === null && task !== null) {
      workProjectId = this.#store.listTaskWorktrees([task]).at(-1)?.projectId ?? null;
    }
    return { projectId: parentId, taskId: task, workProjectId };
  }

  // Shared processes (AP-D006, AP-D005) ----------------------------------------------------------

  /**
   * Records a process an agent wants to run before any Host session exists (AP-D006): project,
   * task, run, agent, purpose, the verbatim command and ports. The runtime then creates the Pane.
   */
  startSharedProcess(
    context: CommandContext,
    input: {
      readonly projectId: string;
      readonly taskId?: string;
      readonly runId?: string;
      readonly purpose: string;
      readonly command: string;
      readonly ports: readonly number[];
      readonly keep: SharedProcess["keep"];
    },
  ): SharedProcess {
    const agent = this.#authorize(context.actor, "process.start", input.projectId);
    return this.#command(
      context,
      "process.start",
      input,
      "shared_process",
      (events) => {
        this.#requireProject(input.projectId);
        if (input.taskId !== undefined) this.#requireTaskInProject(input.taskId, input.projectId);
        if (input.runId !== undefined) {
          const run = this.#requireRun(input.runId);
          if (agent !== null && run.agentSessionId !== agent.id) {
            throw new AgentPlatformError("AGENT_SCOPE_DENIED", "The run belongs to another agent.");
          }
        }
        if (input.keep === "run" && input.runId === undefined) {
          throw new AgentPlatformError(
            "AGENT_INVALID_REFERENCE",
            "A process tied to its run needs the run.",
          );
        }
        const now = this.#timestamp();
        const process: SharedProcess = {
          id: this.#newId(),
          projectId: input.projectId,
          taskId: input.taskId ?? null,
          runId: input.runId ?? null,
          agentSessionId: agent?.id ?? null,
          purpose: input.purpose,
          command: input.command,
          ports: [...input.ports],
          keep: input.keep,
          paneId: null,
          humanHoldSince: null,
          status: "starting",
          exitCode: null,
          createdAt: now,
          updatedAt: now,
        };
        this.#store.insertSharedProcess(process);
        events.push({
          type: "shared_process.started",
          projectId: process.projectId,
          subjectId: process.id,
          correlationId: process.runId,
          data: { keep: process.keep, ports: process.ports.join(","), taskId: process.taskId },
        });
        return process.id;
      },
      (id) => this.#requireSharedProcess(id),
    );
  }

  getSharedProcess(actor: Actor, processId: string): SharedProcess {
    const process = this.#requireSharedProcess(processId);
    this.#authorize(actor, "process.read", process.projectId);
    return process;
  }

  listSharedProcesses(actor: Actor, projectId: string): SharedProcess[] {
    this.#authorize(actor, "state.read", projectId);
    return this.#store.listSharedProcesses({ projectId });
  }

  /** Processes to stop when their run ends (keep = "run"). */
  sharedProcessesForRun(actor: Actor, runId: string): SharedProcess[] {
    this.#requireSystemOrHuman(actor);
    return this.#store.listSharedProcesses({ runId });
  }

  /**
   * Agent input to its own process, recorded verbatim (AP-D003). The creating agent is the holder;
   * while a person holds the process the input is refused, not queued (AP-D005).
   */
  recordSharedProcessInput(
    context: CommandContext,
    input: { readonly processId: string; readonly text: string },
  ): { readonly process: SharedProcess; readonly replayed: boolean } {
    // A retried call (same key, e.g. after a Naru restart) must not type the input twice.
    const replayed = this.commandRecorded(context.actor, context.idempotencyKey);
    const process = this.#command(
      context,
      "process.input",
      input,
      "shared_process",
      () => {
        const current = this.#requireSharedProcess(input.processId);
        const agent = this.#authorize(context.actor, "process.input", current.projectId);
        if (agent !== null && current.agentSessionId !== agent.id) {
          throw new AgentPlatformError(
            "AGENT_SCOPE_DENIED",
            "Only the agent that started the process writes to it; ask it or request a handoff.",
          );
        }
        this.#assertProcessWritable(current);
        if (agent !== null) {
          this.#store.insertSharedProcessInput({
            id: this.#newId(),
            processId: current.id,
            agentSessionId: agent.id,
            verbatim: input.text,
            createdAt: this.#timestamp(),
          });
        }
        return current.id;
      },
      (id) => this.#requireSharedProcess(id),
    );
    return { process, replayed };
  }

  /** The creating agent, an orchestrator of the project, or a person may stop a process. */
  authorizeSharedProcessStop(actor: Actor, processId: string): SharedProcess {
    const process = this.#requireSharedProcess(processId);
    const agent = this.#authorize(actor, "process.stop", process.projectId);
    if (
      agent !== null &&
      process.agentSessionId !== agent.id &&
      agent.role !== "project-orchestrator"
    ) {
      throw new AgentPlatformError("AGENT_SCOPE_DENIED", "Another agent's process.");
    }
    return process;
  }

  bindSharedProcessPane(actor: Actor, processId: string, paneId: string): SharedProcess {
    this.#requireSystem(actor);
    const process = this.#requireSharedProcess(processId);
    const next = { ...process, paneId, updatedAt: this.#timestamp() };
    this.#store.updateSharedProcess(next);
    return next;
  }

  updateSharedProcessState(
    actor: Actor,
    input: {
      readonly processId: string;
      readonly status: SharedProcess["status"];
      readonly exitCode?: number | null;
    },
  ): SharedProcess {
    this.#requireSystem(actor);
    const appended: AgentEvent[] = [];
    const updated = this.#store.transaction(() => {
      const process = this.#requireSharedProcess(input.processId);
      const exitCode = input.exitCode === undefined ? process.exitCode : input.exitCode;
      if (process.status === input.status && process.exitCode === exitCode) return process;
      const next: SharedProcess = {
        ...process,
        status: input.status,
        exitCode,
        updatedAt: this.#timestamp(),
      };
      this.#store.updateSharedProcess(next);
      appended.push(
        this.#store.appendEvent({
          id: this.#newId(),
          type: "shared_process.updated",
          projectId: process.projectId,
          actor,
          subjectId: process.id,
          correlationId: process.runId,
          data: { status: next.status, previousStatus: process.status, exitCode },
          createdAt: next.updatedAt,
        }),
      );
      return next;
    });
    this.#emit(appended);
    return updated;
  }

  /**
   * A person takes over a process (AP-D005 "직접 개입") or Naru returns it: explicitly, after the
   * person's device stayed disconnected, or after no human input for a while.
   */
  setSharedProcessHold(
    context: CommandContext,
    input: {
      readonly processId: string;
      readonly held: boolean;
      readonly reason: "takeover" | "release" | "disconnect-timeout" | "idle-timeout";
    },
  ): SharedProcess {
    if (context.actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only a human or Naru changes a hold.");
    }
    return this.#command(
      context,
      "shared_process.hold",
      input,
      "shared_process",
      (events) => {
        const process = this.#requireSharedProcess(input.processId);
        if (input.held === (process.humanHoldSince !== null)) return process.id;
        const now = this.#timestamp();
        this.#store.updateSharedProcess({
          ...process,
          humanHoldSince: input.held ? now : null,
          updatedAt: now,
        });
        events.push({
          type: input.held ? "shared_process.hold_started" : "shared_process.hold_released",
          projectId: process.projectId,
          subjectId: process.id,
          correlationId: process.runId,
          data: {
            reason: input.reason,
            heldSince: process.humanHoldSince,
            agentSessionId: process.agentSessionId,
          },
        });
        // Handing the terminal back is the answer to asking for it (AP-D085): its open
        // terminal-control requests close here, so the agent gets both at once and the person
        // never picks an option that was not about the terminal. Naru's own returns after a
        // timeout leave them open; the person may not have done it yet.
        if (input.reason === "release") this.#closeTerminalRequests(process.id, now, events);
        return process.id;
      },
      (id) => this.#requireSharedProcess(id),
    );
  }

  /**
   * Mints the bearer capability that binds MCP calls to this agent session (AP-D004, V13). The
   * token is returned once and only its digest is stored. It proves accountability, not isolation:
   * agents run as the same OS user.
   */
  issueAgentCapability(actor: Actor, agentSessionId: string): string {
    if (actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Agents cannot mint capabilities.");
    }
    const token = randomBytes(32).toString("base64url");
    this.#store.transaction(() => {
      this.#requireAgentSession(agentSessionId);
      this.#store.insertCapability(capabilityDigest(token), agentSessionId, this.#timestamp());
    });
    return token;
  }

  /**
   * The runner's channel token (separate from the agent capability so the agent's own tools never
   * hold it). Only its digest is stored, so a runner can re-authenticate after a Naru restart.
   */
  issueRuntimeLaunchToken(actor: Actor, agentSessionId: string): string {
    if (actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Agents cannot launch runtimes.");
    }
    const token = randomBytes(32).toString("base64url");
    this.#store.transaction(() => {
      if (this.#requireAgentSession(agentSessionId).retiredAt) throw retiredAgent();
      this.#store.replaceRuntimeLaunch(agentSessionId, capabilityDigest(token), this.#timestamp());
    });
    return token;
  }

  authenticateRuntime(token: string): string | null {
    if (!CAPABILITY_PATTERN.test(token)) return null;
    return this.#store.findRuntimeLaunch(capabilityDigest(token));
  }

  endRuntimeLaunch(actor: Actor, agentSessionId: string): void {
    if (actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Agents cannot end runtimes.");
    }
    this.#store.deleteRuntimeLaunch(agentSessionId);
  }

  /**
   * Runtime-reported state (system actor): conversation identity, liveness, which form hosts it
   * and who writes to it. No content.
   */
  updateAgentRuntimeState(
    actor: Actor,
    input: {
      readonly agentSessionId: string;
      readonly runtimeSessionRef?: string;
      readonly status?: AgentSession["status"];
      readonly launchMode?: AgentSession["launchMode"];
      readonly conversationWriter?: AgentSession["conversationWriter"];
    },
  ): AgentSession {
    if (actor.kind !== "system") {
      throw new AgentPlatformError(
        "AGENT_ROLE_DENIED",
        "Only Naru's runtime supervisor reports state.",
      );
    }
    const appended: AgentEvent[] = [];
    const updated = this.#store.transaction(() => {
      const session = this.#requireAgentSession(input.agentSessionId);
      const next: AgentSession = {
        ...session,
        runtimeSessionRef: input.runtimeSessionRef ?? session.runtimeSessionRef,
        status: input.status ?? session.status,
        launchMode: input.launchMode ?? session.launchMode,
        conversationWriter: input.conversationWriter ?? session.conversationWriter,
        updatedAt: this.#timestamp(),
      };
      if (
        next.runtimeSessionRef === session.runtimeSessionRef &&
        next.status === session.status &&
        next.launchMode === session.launchMode &&
        next.conversationWriter === session.conversationWriter
      ) {
        return session;
      }
      this.#store.updateAgentSession(next);
      appended.push(
        this.#store.appendEvent({
          id: this.#newId(),
          type: "agent_session.updated",
          projectId: session.projectId,
          actor,
          subjectId: session.id,
          correlationId: null,
          data: {
            status: next.status,
            previousStatus: session.status,
            launchMode: next.launchMode,
            conversationWriter: next.conversationWriter,
          },
          createdAt: next.updatedAt,
        }),
      );
      return next;
    });
    this.#emit(appended);
    return updated;
  }

  revokeAgentCapabilities(actor: Actor, agentSessionId: string): number {
    if (actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Agents cannot revoke capabilities.");
    }
    return this.#store.revokeCapabilities(agentSessionId, this.#timestamp());
  }

  /** Resolves a presented capability to its agent actor, or null when unknown, revoked or ended. */
  // Naru tools in the person's own Panes (AP-D075) ----------------------------------------------

  /**
   * A credential for the Naru tools of the person's own Claude or Codex Pane, minted when Naru
   * launches it. It reaches only the Pane tools, never an agent's.
   */
  issuePaneCapability(actor: Actor, paneId: string): string {
    if (actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Agents cannot mint capabilities.");
    }
    const token = randomBytes(32).toString("base64url");
    this.#store.insertPaneCapability(capabilityDigest(token), paneId, this.#timestamp());
    return token;
  }

  /** The Pane a credential belongs to, or null. */
  authenticatePane(token: string): string | null {
    if (!CAPABILITY_PATTERN.test(token)) return null;
    return this.#store.findPaneByCapability(capabilityDigest(token));
  }

  revokePaneCapabilities(actor: Actor, paneId: string): void {
    this.#requireSystem(actor);
    this.#store.revokePaneCapabilities(paneId, this.#timestamp());
  }

  /**
   * The agent in the person's Pane proposes to hand over (AP-D075): a goal for a project, or words
   * to an agent by its name. It waits over that Pane until the person sends, edits or drops it.
   */
  proposeHandover(
    paneId: string,
    input:
      | { readonly kind: "ask"; readonly project: string; readonly text: string }
      | { readonly kind: "say"; readonly agent: string; readonly text: string },
  ): PaneHandover {
    const text = input.text.trim();
    if (text === "")
      throw new AgentPlatformError("AGENT_INVALID_REFERENCE", "Nothing to hand over.");
    let projectId: string;
    let agentSessionId: string | null = null;
    if (input.kind === "ask") {
      projectId = this.#projectNamed(input.project);
    } else {
      const agent = this.#requireAgentSession(this.resolveAgentReference(HUMAN_ACTOR, input.agent));
      if (agent.retiredAt || agent.projectId === null) {
        throw new AgentPlatformError("AGENT_NOT_FOUND", `No live agent is named ${input.agent}.`);
      }
      agentSessionId = agent.id;
      projectId = agent.projectId;
    }
    const handover: PaneHandover = {
      id: this.#newId(),
      paneId,
      kind: input.kind,
      projectId,
      agentSessionId,
      text,
      status: "pending",
      instructionId: null,
      createdAt: this.#timestamp(),
      decidedAt: null,
    };
    this.#store.insertHandover(handover);
    return handover;
  }

  /** A connected project by its name (any case) or id; Naru's worktrees are not projects. */
  #projectNamed(reference: string): string {
    const projects = this.#store
      .listProjects()
      .filter((project) => this.#store.getWorktree(project.id) === null);
    const wanted = reference.trim().toLowerCase();
    const found = projects.filter(
      (project) => project.id === reference || project.name.toLowerCase() === wanted,
    );
    if (found.length !== 1) {
      throw new AgentPlatformError(
        "AGENT_NOT_FOUND",
        `No single project is named ${reference}. Projects: ${projects.map((item) => item.name).join(", ")}.`,
      );
    }
    return found[0]!.id;
  }

  /** What a Pane handed over lately, with what became of it, for its agent. */
  listPaneHandovers(paneId: string): PaneHandover[] {
    return this.#store.listHandovers({ paneId });
  }

  /** Everything waiting over the person's Panes. */
  listPendingHandovers(actor: Actor): PaneHandover[] {
    this.#requireHuman(actor);
    return this.#store.listHandovers({ pending: true });
  }

  /** The runtime of the Pane a handover came from: an orchestrator it needs starts with it. */
  handoverRuntime(actor: Actor, handoverId: string): "claude" | "codex" {
    this.#requireHuman(actor);
    const handover = this.#store.getHandover(handoverId);
    return handover !== null && this.#store.getPaneKind(handover.paneId) === "codex"
      ? "codex"
      : "claude";
  }

  /**
   * The person sends a handover from the bar over their Pane, as written or edited: it becomes
   * their own words, verbatim (AP-D002). A goal for a project starts a job; words to an agent
   * are addressed to it.
   */
  sendHandover(
    context: CommandContext,
    input: { readonly handoverId: string; readonly text: string },
  ): { readonly handover: PaneHandover; readonly instruction: Instruction } {
    this.#requireHuman(context.actor);
    return this.#command(
      context,
      "handover.send",
      input,
      "instruction",
      (events) => {
        const handover = this.#requirePendingHandover(input.handoverId);
        const scope: InstructionScope =
          handover.kind === "ask"
            ? { kind: "project", projectId: handover.projectId! }
            : {
                kind: "agent",
                projectId: handover.projectId,
                agentSessionId: handover.agentSessionId!,
              };
        this.#assertScope(scope);
        const instruction = this.#instruction({
          scope,
          author: { kind: "human" },
          channel: "naru-ui",
          originUserInstructionId: null,
          supersedesId: null,
          verbatim: input.text.trim(),
        });
        events.push(instructionCreated(instruction));
        this.#store.decideHandover(handover.id, {
          status: "sent",
          text: input.text.trim(),
          instructionId: instruction.id,
          at: this.#timestamp(),
        });
        return instruction.id;
      },
      (id) => {
        const instruction = this.#requireInstruction(id);
        const handover = this.#store.getHandover(input.handoverId)!;
        return { handover, instruction };
      },
    );
  }

  /** The person drops a handover: nothing of it is recorded as their words. */
  dropHandover(actor: Actor, handoverId: string): PaneHandover {
    this.#requireHuman(actor);
    const handover = this.#requirePendingHandover(handoverId);
    this.#store.decideHandover(handover.id, {
      status: "dropped",
      text: handover.text,
      instructionId: null,
      at: this.#timestamp(),
    });
    return this.#store.getHandover(handover.id)!;
  }

  #requirePendingHandover(handoverId: string): PaneHandover {
    const handover = this.#store.getHandover(handoverId);
    if (handover === null) throw notFound("handover");
    if (handover.status !== "pending") {
      throw new AgentPlatformError("AGENT_INVALID_STATE", "It was already sent or dropped.");
    }
    return handover;
  }

  authenticateAgent(token: string): Actor | null {
    if (!CAPABILITY_PATTERN.test(token)) return null;
    // Lookup is by SHA-256 digest of a 256-bit token, so timing reveals nothing useful.
    const agentSessionId = this.#store.findCapabilitySession(capabilityDigest(token));
    if (agentSessionId === null) return null;
    const session = this.#store.getAgentSession(agentSessionId);
    if (session === null || session.status === "stopped" || session.status === "failed") {
      return null;
    }
    return { kind: "agent", agentSessionId };
  }

  getAgentSession(actor: Actor, agentSessionId: string): AgentSession {
    const session = this.#requireAgentSession(agentSessionId);
    this.#authorize(actor, "state.read", session.projectId);
    return session;
  }

  /** A compact project snapshot for orchestrators; content stays referenced, not expanded. */
  getProjectState(
    actor: Actor,
    projectId: string,
  ): {
    readonly intentContract: IntentContract | null;
    readonly activePlan: Plan | null;
    readonly tasks: AgentTask[];
    readonly openHandoffs: Handoff[];
  } {
    this.#authorize(actor, "state.read", projectId);
    this.#requireProject(projectId);
    return {
      intentContract: this.#store.getApprovedIntentContract(projectId),
      activePlan: this.#store.getActivePlan(projectId),
      tasks: this.#store.listTasks(projectId),
      openHandoffs: this.#store.listOpenHandoffs(projectId),
    };
  }

  /**
   * The project as an agent works on it (AP-D044): the tasks of completed jobs are counted, not
   * listed, so the snapshot does not grow with every job done.
   */
  getProjectWork(
    actor: Actor,
    projectId: string,
  ): {
    readonly intentContract: IntentContract | null;
    readonly activePlan: Plan | null;
    readonly tasks: AgentTask[];
    readonly tasksOfCompletedJobs: number;
    readonly openHandoffs: Handoff[];
  } {
    this.#authorize(actor, "state.read", projectId);
    this.#requireProject(projectId);
    return {
      intentContract: this.#store.getApprovedIntentContract(projectId),
      activePlan: this.#store.getActivePlan(projectId),
      tasks: this.#store.listTasks(projectId, { openJobsOnly: true }),
      tasksOfCompletedJobs: this.#store.countCompletedJobTasks(projectId),
      openHandoffs: this.#store.listOpenHandoffs(projectId),
    };
  }

  /** A proposed intent contract still waiting for the user's approval, for the Project view. */
  getPendingIntentContract(actor: Actor, projectId: string): IntentContract | null {
    this.#authorize(actor, "state.read", projectId);
    this.#requireProject(projectId);
    return this.#store.getPendingIntentContract(projectId);
  }

  /** The user's cross-project view (Home); agents never call this. */
  getOverview(actor: Actor): AgentOverview {
    this.#requireHuman(actor);
    const projects = this.#store.listAgentProjectIds().map((projectId) => {
      // Every status is present (0 when empty) so the contract's exhaustive record holds.
      const taskCounts = Object.fromEntries(
        AgentTaskStatusSchema.options.map((status) => [status, 0]),
      ) as Record<AgentTaskStatus, number>;
      for (const task of this.#store.listTasks(projectId)) taskCounts[task.status] += 1;
      const agents = this.#store.listAgentSessions(projectId);
      return {
        projectId,
        taskCounts,
        openHandoffs: this.#store.listOpenHandoffs(projectId).length,
        agents: agents.length,
        heldAgents: agents.filter((agent) => agent.humanHoldSince !== null).length,
      };
    });
    return {
      projects,
      openHandoffs: this.#store.listOpenHandoffs(null),
      globalAgents: this.#store.listAgentSessions(null),
    };
  }

  /**
   * The user's connected projects with their agent work, for the main orchestrator's global view
   * (a project-scoped agent is refused). Names only; paths stay with Naru.
   */
  listProjects(actor: Actor): {
    readonly projectId: string;
    readonly name: string;
    readonly tasks: number;
    readonly openHandoffs: number;
    readonly agents: number;
    readonly hasOrchestrator: boolean;
  }[] {
    // A project orchestrator reads the other projects' names to ask them (AP-D077), not their work.
    const agent = actor.kind === "agent" ? this.#store.getAgentSession(actor.agentSessionId) : null;
    this.#authorize(
      actor,
      "state.read",
      agent?.role === "project-orchestrator" ? agent.projectId : null,
    );
    // Naru's worktrees are a project's work places, not projects to ask.
    const projects = this.#store
      .listProjects()
      .filter((project) => this.#store.getWorktree(project.id) === null);
    return projects.map((project) => {
      const agents = this.#store.listAgentSessions(project.id);
      return {
        projectId: project.id,
        name: project.name,
        tasks: this.#store.listTasks(project.id).length,
        openHandoffs: this.#store.listOpenHandoffs(project.id).length,
        agents: agents.length,
        hasOrchestrator: agents.some(
          (agent) =>
            agent.role === "project-orchestrator" &&
            agent.status !== "stopped" &&
            agent.status !== "failed",
        ),
      };
    });
  }

  /** Naru-launched agents Naru still considers alive (restart reconciliation, AP-T10). */
  listLiveManagedAgents(actor: Actor): AgentSession[] {
    this.#requireSystem(actor);
    return this.#store
      .listLiveAgentSessions()
      .filter((agent) => agent.paneId !== null && !agent.native);
  }

  listAgentSessions(actor: Actor, projectId: string | null): AgentSession[] {
    this.#authorize(actor, "state.read", projectId);
    return this.#store.listAgentSessions(projectId);
  }

  /**
   * The orchestrator a project's own events and instructions go to (AP-D038). A project has one; when
   * an older one came back next to a newer one, or the person started a second, the owner of the
   * active plan leads (it manages the work), else the first one, so adding one does not take the
   * work away. The others hear only what is addressed to them by name.
   */
  leadProjectOrchestrator(projectId: string): AgentSession | null {
    // Listed oldest first.
    const orchestrators = this.#store
      .listAgentSessions(projectId)
      .filter((agent) => agent.role === "project-orchestrator");
    const owner = this.#store.getActivePlan(projectId)?.ownerAgentSessionId ?? null;
    return orchestrators.find((agent) => agent.id === owner) ?? orchestrators[0] ?? null;
  }

  /**
   * Who receives an instruction (AP-D034): the agent for agent scope, the task's assignee for task
   * scope, the project's lead orchestrator for project scope and main orchestrators for global scope.
   */
  /**
   * An agent's request to a project that has no orchestrator left to take it (AP-D077): the
   * project, and the runtime of the agent that asked, for the one Naru starts. Naru only.
   */
  orchestratorNeededFor(
    actor: Actor,
    instructionId: string,
  ): { readonly projectId: string; readonly runtime: "claude" | "codex" } | null {
    this.#requireSystem(actor);
    const instruction = this.#store.getInstruction(instructionId);
    if (instruction?.scope.kind !== "project" || instruction.author.kind !== "agent") return null;
    const projectId = instruction.scope.projectId;
    const staffed = this.#store
      .listAgentSessions(projectId)
      .some((agent) => agent.role === "project-orchestrator" && !agent.retiredAt);
    if (staffed) return null;
    const author = this.#store.getAgentSession(instruction.author.agentSessionId);
    return { projectId, runtime: author?.runtime === "codex" ? "codex" : "claude" };
  }

  instructionRecipients(actor: Actor, instructionId: string): AgentSession[] {
    if (actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only Naru resolves recipients.");
    }
    const instruction = this.#store.getInstruction(instructionId);
    return instruction === null ? [] : this.#recipients(instruction.scope);
  }

  #recipients(scope: InstructionScope): AgentSession[] {
    switch (scope.kind) {
      case "agent": {
        const agent = this.#store.getAgentSession(scope.agentSessionId);
        return agent === null || agent.retiredAt ? [] : [agent];
      }
      case "task": {
        const assignee = this.#store.getTask(scope.taskId)?.assigneeAgentSessionId ?? null;
        const agent = assignee === null ? null : this.#store.getAgentSession(assignee);
        return agent === null || agent.retiredAt ? [] : [agent];
      }
      case "project": {
        const lead = this.leadProjectOrchestrator(scope.projectId);
        return lead === null ? [] : [lead];
      }
      case "global":
        return this.#store
          .listAgentSessions(null)
          .filter((agent) => agent.role === "main-orchestrator");
    }
  }

  /**
   * Records that a project's open work stands still (AP-D034). The event wakes the project
   * orchestrator; at the `person` stage the person's screens show it too. A person can also ask
   * for a check ("오케스트레이터에게 확인시키기"), which is an `orchestrator` stage by the person.
   */
  recordStall(
    context: CommandContext,
    input: {
      readonly projectId: string;
      readonly stage: ProjectStall["stage"];
      readonly cause: StallCause;
      readonly taskId: string | null;
      readonly minutes: number;
    },
  ): ProjectStall | null {
    if (context.actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only Naru or the person reports a stall.");
    }
    return this.#command(
      context,
      "project.stall",
      input,
      "project",
      (events) => {
        this.#requireProject(input.projectId);
        events.push({
          type: "project.stalled",
          projectId: input.projectId,
          subjectId: input.taskId ?? input.projectId,
          data: {
            stage: input.stage,
            cause: input.cause,
            taskId: input.taskId,
            minutes: input.minutes,
          },
        });
        return input.projectId;
      },
      (projectId) => this.projectProgress(projectId).stall,
    );
  }

  /**
   * When a project last made progress (anything but runtime state reports and stall notes), and
   * the stall noticed since then, if any (AP-D034). The newest note sets the stage, so a person's
   * nudge after a `person` note hands it back to the orchestrator until it is noticed again.
   */
  projectProgress(projectId: string): {
    readonly lastProgressAt: string | null;
    /** When the newest stall note since that progress was recorded. */
    readonly lastNoteAt: string | null;
    readonly stall: ProjectStall | null;
  } {
    const events = this.#store.latestProjectEvents(projectId, 400);
    const notes: AgentEvent[] = [];
    let lastProgressAt: string | null = events.at(-1)?.createdAt ?? null;
    for (const event of events) {
      if (event.type === "project.stalled") notes.push(event);
      else if (event.type !== "agent_session.updated") {
        lastProgressAt = event.createdAt;
        break;
      }
    }
    const newest = notes[0];
    const oldest = notes.at(-1);
    if (newest === undefined || oldest === undefined) {
      return { lastProgressAt, lastNoteAt: null, stall: null };
    }
    // The newest note gives the stage and cause; the oldest one since progress gives `since`.
    const cause = StallCauseSchema.safeParse(newest.data.cause);
    const stage = newest.data.stage === "person" ? "person" : "orchestrator";
    return {
      lastProgressAt,
      lastNoteAt: newest.createdAt,
      stall: {
        stage,
        since: oldest.createdAt,
        cause: cause.success ? cause.data : "no-activity",
        taskId: typeof newest.data.taskId === "string" ? newest.data.taskId : null,
        minutes: typeof newest.data.minutes === "number" ? newest.data.minutes : 0,
        lastProgressAt,
      },
    };
  }

  /**
   * "맡긴 일" (AP-D034): the person's goals with the tasks they became, each with its latest review
   * verdicts and run, so the person sees how a goal was divided and where it is. A goal given to a
   * project is a job with its conversation from the moment it is sent (AP-D069). A global goal
   * (before AP-D058) with no task yet shows only while it is new and an orchestrator took it.
   */
  listJobs(actor: Actor): AgentJob[] {
    if (actor.kind !== "human") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only the person reads their jobs.");
    }
    const goals = this.#store.listHumanGoals(40);
    const work = this.#store.listGoalWork(goals.map((goal) => goal.id));
    const states = new Map(
      this.#store.listJobStates(goals.map((goal) => goal.id)).map((state) => [state.goalId, state]),
    );
    const reports = new Map(
      this.#store
        .listLatestJobReports(goals.map((goal) => goal.id))
        .map((report) => [report.goalId, report]),
    );
    const now = Date.parse(this.#timestamp());
    const jobs: AgentJob[] = [];
    for (const goal of goals) {
      const tasks = work.tasks.filter((item) => item.goalId === goal.id).map((item) => item.task);
      const delegations = work.delegations
        .filter((item) => item.goalId === goal.id)
        .map((item) => item.instruction);
      const followUps = work.followUps
        .filter((item) => item.goalId === goal.id)
        .map((item) => item.instruction);
      const replies = work.replies
        .filter((item) => item.goalId === goal.id)
        .map((item) => item.instruction);
      const latest = [goal, ...followUps, ...replies]
        .map((instruction) => instruction.createdAt)
        .sort()
        .at(-1)!;
      const fresh = now - Date.parse(latest) < 30 * 60_000;
      const conversation = goal.scope.kind === "project";
      if (tasks.length === 0 && !conversation && (delegations.length === 0 || !fresh)) continue;
      const projectIds = [
        ...new Set(
          [
            scopeProjectId(goal.scope),
            ...tasks.map((task) => task.projectId),
            ...delegations.map((delegation) => scopeProjectId(delegation.scope)),
          ].filter((id): id is string => id !== null),
        ),
      ];
      jobs.push(
        this.#jobView(goal, {
          projectIds,
          delegations,
          followUps,
          replies,
          tasks,
          state: states.get(goal.id),
          report: reports.get(goal.id),
        }),
      );
      if (jobs.length === 12) break;
    }
    return jobs;
  }

  /**
   * What completing a job would clean up (AP-D036): the workers and reviewers that worked on it,
   * each with why it stays if it does, and the worktrees Naru made for its tasks. Orchestrators are
   * never part of it; they take many jobs.
   */
  jobCompletionPlan(actor: Actor, goalId: string): JobCompletionPlan {
    this.#requireHuman(actor);
    const { goal, tasks, delegations } = this.#jobWork(goalId);
    const linked = this.#jobAgentIds(tasks, delegations);
    const ownTaskIds = new Set(tasks.map((task) => task.id));
    const agents: JobCompletionPlan["agents"][number][] = [];
    for (const id of linked) {
      const agent = this.#store.getAgentSession(id);
      if (agent === null || agent.retiredAt || agent.native) continue;
      if (agent.role === "main-orchestrator" || agent.role === "project-orchestrator") continue;
      const projectTasks = agent.projectId === null ? [] : this.#store.listTasks(agent.projectId);
      // Open work outside this job still needs it: a worker's own task, or anything to review.
      const otherWork = projectTasks.some(
        (task) =>
          !ownTaskIds.has(task.id) &&
          OPEN_TASK_STATUSES.has(task.status) &&
          (agent.role === "reviewer" || task.assigneeAgentSessionId === agent.id),
      );
      agents.push({
        agent,
        keep: agent.humanHoldSince !== null ? "held" : otherWork ? "other-work" : null,
      });
    }
    agents.sort(
      (left, right) =>
        ROLE_ORDER.indexOf(left.agent.role) - ROLE_ORDER.indexOf(right.agent.role) ||
        left.agent.createdAt.localeCompare(right.agent.createdAt),
    );
    const worktrees = this.#store.listTaskWorktrees([...ownTaskIds]).map((worktree) => {
      const task = tasks.find((item) => item.id === worktree.taskId)!;
      const merge =
        task.status === "done"
          ? this.#store
              .listArtifacts(task.id)
              .filter((artifact) => artifact.kind === "commit")
              .at(-1)
          : undefined;
      return { worktree, task, mergeCommit: merge?.reference ?? null };
    });
    return {
      goal,
      openTasks: tasks.filter((task) => OPEN_TASK_STATUSES.has(task.status)).length,
      agents,
      worktrees,
    };
  }

  /**
   * The person completes a job (AP-D036). Its open tasks must be finished; the given agents, which
   * the runtime has already stopped, are recorded stopped and cleaned up, and listed on the job so
   * that reopening it resumes them.
   */
  completeJob(
    context: CommandContext,
    input: { readonly goalId: string; readonly retireAgentSessionIds: readonly string[] },
  ): JobState {
    this.#requireHuman(context.actor);
    return this.#command(
      context,
      "job.complete",
      // A retry asks for the same completion even when the agents have been cleaned up since.
      { goalId: input.goalId },
      "job",
      (events) => {
        const { goal, tasks } = this.#jobWork(input.goalId);
        const state = this.#store.getJobState(goal.id);
        if (state?.completedAt) {
          throw new AgentPlatformError("AGENT_INVALID_STATE", "The job is already completed.");
        }
        if (tasks.some((task) => OPEN_TASK_STATUSES.has(task.status))) {
          throw new AgentPlatformError("AGENT_INVALID_STATE", "The job still has open tasks.");
        }
        const now = this.#timestamp();
        const retired: string[] = [];
        for (const id of new Set(input.retireAgentSessionIds)) {
          const agent = this.#requireAgentSession(id);
          if (agent.retiredAt) continue;
          if (agent.role === "main-orchestrator" || agent.role === "project-orchestrator") {
            throw new AgentPlatformError("AGENT_INVALID_STATE", "Orchestrators stay.");
          }
          if (agent.humanHoldSince !== null) {
            throw new AgentPlatformError("AGENT_HELD_BY_HUMAN", "A person holds this agent.");
          }
          // The runtime ended it for the completion; a form Naru could not stop is ended with its Pane.
          const status = RETIRABLE_AGENT_STATUSES.has(agent.status) ? agent.status : "stopped";
          if (status !== agent.status) {
            this.#store.updateAgentSession({ ...agent, status, updatedAt: now });
          }
          this.#store.retireAgentSession(agent.id, now);
          retired.push(agent.id);
          events.push({
            type: "agent_session.updated",
            projectId: agent.projectId,
            subjectId: agent.id,
            data: { status, retired: true },
          });
        }
        this.#store.saveJobState({
          goalId: goal.id,
          round: state?.round ?? 1,
          completedAt: now,
          retiredAgentSessionIds: retired,
          updatedAt: now,
        });
        events.push({
          type: "job.completed",
          projectId: scopeProjectId(goal.scope),
          subjectId: goal.id,
          data: { round: state?.round ?? 1, retired: retired.length },
        });
        return goal.id;
      },
      (id) => this.#store.getJobState(id)!,
    );
  }

  /**
   * The person reopens a completed job for another round (AP-D036): what they ask next is recorded
   * verbatim as a user instruction that continues the goal (`originUserInstructionId`), and the
   * agents the completion cleaned up come back to resume their own conversations.
   */
  reopenJob(
    context: CommandContext,
    input: { readonly goalId: string; readonly verbatim: string },
  ): { readonly instruction: Instruction; readonly resumed: AgentSession[] } {
    this.#requireHuman(context.actor);
    const instruction = this.#command(
      context,
      "job.reopen",
      input,
      "instruction",
      (events) => {
        const { goal, tasks, delegations } = this.#jobWork(input.goalId);
        const state = this.#store.getJobState(goal.id);
        if (!state?.completedAt) {
          throw new AgentPlatformError("AGENT_INVALID_STATE", "Only a completed job reopens.");
        }
        this.#assertScope(goal.scope);
        const now = this.#timestamp();
        // Its own cleaned-up agents, and those another job's completion took that worked on it.
        const cleanedByJobs = new Set(this.#store.listJobRetiredAgentIds());
        const linked = new Set([
          ...state.retiredAgentSessionIds,
          ...this.#jobAgentIds(tasks, delegations),
        ]);
        const followUp = this.#instruction({
          scope: goal.scope,
          author: { kind: "human" },
          channel: "naru-ui",
          originUserInstructionId: goal.id,
          supersedesId: null,
          verbatim: input.verbatim,
        });
        for (const id of linked) {
          const agent = this.#store.getAgentSession(id);
          if (agent === null || !agent.retiredAt) continue;
          if (!state.retiredAgentSessionIds.includes(id) && !cleanedByJobs.has(id)) continue;
          this.#store.unretireAgentSession(agent.id, now);
          // Tied to the round's instruction, so a retried reopening finds whom it brought back.
          events.push({
            type: "agent_session.updated",
            projectId: agent.projectId,
            subjectId: agent.id,
            correlationId: followUp.id,
            data: { status: agent.status, retired: false },
          });
        }
        this.#store.saveJobState({
          goalId: goal.id,
          round: state.round + 1,
          completedAt: null,
          retiredAgentSessionIds: [],
          updatedAt: now,
        });
        events.push({
          type: "job.reopened",
          projectId: scopeProjectId(goal.scope),
          subjectId: goal.id,
          correlationId: followUp.id,
          data: { round: state.round + 1 },
        });
        events.push(instructionCreated(followUp));
        return followUp.id;
      },
      (id) => this.#requireInstruction(id),
    );
    const resumed = this.#store
      .listCorrelatedEvents(instruction.id, "agent_session.updated")
      .filter((event) => event.data.retired === false)
      .map((event) => this.#store.getAgentSession(event.subjectId))
      .filter((agent): agent is AgentSession => agent !== null && !agent.retiredAt);
    return { instruction, resumed };
  }

  /** One job as the screens show it (AP-D034, AP-D036, AP-D052). */
  #jobView(
    goal: Instruction,
    work: {
      readonly projectIds: readonly string[];
      readonly delegations: readonly Instruction[];
      readonly followUps: readonly Instruction[];
      readonly replies: readonly Instruction[];
      readonly tasks: readonly AgentTask[];
      readonly state: JobState | undefined;
      readonly report: JobReport | undefined;
    },
  ): AgentJob {
    const round = work.state?.round ?? 1;
    const requested = this.#store
      .listCorrelatedEvents(goal.id, "job.report_requested")
      .filter((event) => event.data.round === round)
      .at(-1);
    return {
      goal,
      projectIds: work.projectIds,
      delegatedAt: work.delegations[0]?.createdAt ?? null,
      followUps: work.followUps,
      replies: work.replies,
      round,
      completedAt: work.state?.completedAt ?? null,
      cleanedUpAgentSessionIds: work.state?.completedAt ? work.state.retiredAgentSessionIds : [],
      report: work.report !== undefined && work.report.round === round ? work.report : null,
      reportRequestedAt: requested?.createdAt ?? null,
      tasks: work.tasks.map((task) => {
        const verdicts: AgentJob["tasks"][number]["reviews"] = {};
        for (const review of this.#store.listReviews(task.id)) {
          verdicts[review.kind] = { verdict: review.verdict, at: review.createdAt };
        }
        const runs = this.#store.listRuns(task.id);
        return { task, reviews: verdicts, latestRun: runs.at(-1) ?? null };
      }),
    };
  }

  /**
   * Everything a job left, for the person to read before completing it (AP-D052): its rounds, its
   * tasks with their runs, reviews and artifacts, its questions and checks, and its result reports.
   */
  getJobRecord(actor: Actor, goalId: string): JobRecord {
    this.#requireHuman(actor);
    const { goal, tasks, delegations } = this.#jobWork(goalId);
    const work = this.#store.listGoalWork([goal.id]);
    const followUps = work.followUps.map((item) => item.instruction);
    const replies = work.replies.map((item) => item.instruction);
    const reports = this.#store.listJobReports(goal.id);
    const projectIds = [
      ...new Set(
        [
          scopeProjectId(goal.scope),
          ...tasks.map((task) => task.projectId),
          ...delegations.map((delegation) => scopeProjectId(delegation.scope)),
        ].filter((id): id is string => id !== null),
      ),
    ];
    const planIds = [
      ...new Set(tasks.flatMap((task) => (task.planId === null ? [] : [task.planId]))),
    ];
    return {
      job: this.#jobView(goal, {
        projectIds,
        delegations,
        followUps,
        replies,
        tasks,
        state: this.#store.getJobState(goal.id) ?? undefined,
        report: reports.at(-1),
      }),
      delegations,
      plans: planIds
        .map((id) => this.#store.getPlan(id))
        .filter((plan): plan is Plan => plan !== null),
      tasks: tasks.map((task) => ({
        task,
        runs: this.#store.listRuns(task.id),
        reviews: this.#store.listReviews(task.id),
        artifacts: this.#store.listArtifacts(task.id),
        mergeGate: this.mergeGate(actor, task.id),
      })),
      handoffs: this.#store.listJobHandoffs(goal.id),
      reports,
    };
  }

  /**
   * An orchestrator reports a job's result for the person to check (AP-D052). Where to check was
   * resolved and seen to answer before this (the MCP tool); decisions become product-decision
   * handoffs of the job, so they are answered the way every question is.
   */
  reportJob(
    context: CommandContext,
    input: JobReportInput,
    /** What Naru made of `input.check`; not part of the command, so a retry stays the same. */
    checked: {
      readonly url: string | null;
      readonly reach: JobReportReach | null;
      readonly checkedAt: string | null;
    },
  ): JobReport {
    if (context.actor.kind !== "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "An orchestrator reports a job.");
    }
    const reporter = this.#requireAgentSession(context.actor.agentSessionId);
    const projectId = reporter.role === "main-orchestrator" ? null : reporter.projectId;
    this.#authorize(context.actor, "job.report", projectId);
    return this.#command(
      context,
      "job.report",
      input,
      "job_report",
      (events) => {
        const { goal, tasks, delegations } = this.#jobWork(input.goalId);
        if (projectId !== null && !this.#jobTouches(goal, tasks, delegations, projectId)) {
          throw notFound("job");
        }
        const state = this.#store.getJobState(goal.id);
        if (state?.completedAt) {
          throw new AgentPlatformError("AGENT_INVALID_STATE", "The job is already completed.");
        }
        if (input.check.kind === "process" || input.check.kind === "url") {
          if (checked.url === null || checked.reach === null) {
            throw new AgentPlatformError("AGENT_INVALID_REFERENCE", "The address was not checked.");
          }
        }
        if (input.check.kind === "process") {
          if (checked.url === null) {
            throw new AgentPlatformError("AGENT_INVALID_REFERENCE", "The process has no address.");
          }
          const process = this.#requireSharedProcess(input.check.processId);
          const own =
            projectId === null
              ? this.#jobTouches(goal, tasks, delegations, process.projectId)
              : this.#inAgentProject(reporter, process.projectId);
          if (!own) throw notFound("shared process");
          if (process.status !== "running" && process.status !== "starting") {
            throw new AgentPlatformError("AGENT_INVALID_STATE", "The process is not running.");
          }
        }
        const now = this.#timestamp();
        const decisionHandoffIds: string[] = [];
        for (const decision of input.decisions) {
          if (!decision.options.some((option) => option.label === decision.recommended)) {
            throw new AgentPlatformError(
              "AGENT_INVALID_REFERENCE",
              "A decision recommends one of its options.",
            );
          }
          const handoff: Handoff = {
            id: this.#newId(),
            projectId,
            kind: "product-decision",
            status: "open",
            requestedBy: context.actor,
            payload: {
              reason:
                decision.context === undefined || decision.context.trim() === ""
                  ? decision.question
                  : `${decision.question}\n\n${decision.context}`,
              blockingTaskIds: [],
              independentWorkToContinue: [],
              options: [...decision.options],
              recommendation: decision.recommended,
              risks: [],
              preparedEnvironment: [],
              resumeCondition: "결과 확인에서 고르면 전합니다.",
            },
            resolution: null,
            jobGoalId: goal.id,
            round: 1,
            createdAt: now,
            updatedAt: null,
            resolvedAt: null,
          };
          this.#store.insertHandoff(handoff);
          decisionHandoffIds.push(handoff.id);
          events.push({
            type: "handoff.requested",
            projectId,
            subjectId: handoff.id,
            correlationId: goal.id,
            // The person hears of the report itself, not of each question in it.
            data: { kind: handoff.kind, blockingTasks: 0, report: true },
          });
        }
        const round = state?.round ?? 1;
        const report = JobReportSchema.parse({
          id: this.#newId(),
          goalId: goal.id,
          round,
          reportedBy: reporter.id,
          summary: input.summary,
          check: reportCheck(input.check, checked),
          checkedAt: checked.checkedAt,
          testFlow: input.testFlow,
          changed: input.changed,
          verified: input.verified,
          notes: input.notes,
          decisionHandoffIds,
          createdAt: now,
        });
        this.#store.insertJobReport(report);
        events.push({
          type: "job.reported",
          projectId: scopeProjectId(goal.scope) ?? projectId,
          subjectId: goal.id,
          correlationId: goal.id,
          data: { round, decisions: decisionHandoffIds.length, check: report.check.kind },
        });
        return report.id;
      },
      (id) => this.#store.getJobReport(id)!,
    );
  }

  /**
   * Asks for a job's result report (AP-D052): Naru when the job's work is done without one, or the
   * person. Each project the job touches gets the event, so its orchestrator is woken.
   */
  requestJobReport(context: CommandContext, input: { readonly goalId: string }): AgentJob {
    if (context.actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Naru or the person asks for a report.");
    }
    const goalId = this.#command(
      context,
      "job.request_report",
      input,
      "job",
      (events) => {
        const { goal, tasks, delegations } = this.#jobWork(input.goalId);
        const state = this.#store.getJobState(goal.id);
        if (state?.completedAt) {
          throw new AgentPlatformError("AGENT_INVALID_STATE", "The job is already completed.");
        }
        const projects = [
          ...new Set(
            [
              scopeProjectId(goal.scope),
              ...tasks.map((task) => task.projectId),
              ...delegations.map((delegation) => scopeProjectId(delegation.scope)),
            ].filter((id): id is string => id !== null),
          ),
        ];
        for (const projectId of projects.length === 0 ? [null] : projects) {
          events.push({
            type: "job.report_requested",
            projectId,
            subjectId: goal.id,
            correlationId: goal.id,
            data: { round: state?.round ?? 1, by: context.actor.kind },
          });
        }
        return goal.id;
      },
      (id) => id,
    );
    return this.getJobRecord(HUMAN_ACTOR, goalId).job;
  }

  /**
   * Open jobs whose tasks are all finished with no result report for this round and none asked
   * for yet (AP-D052), with when their last task settled, for Naru to ask once.
   */
  jobsAwaitingReport(actor: Actor): JobAwaitingReport[] {
    if (actor.kind !== "system") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only Naru looks for missing reports.");
    }
    const goals = this.#store.listHumanGoals(40);
    const states = new Map(
      this.#store.listJobStates(goals.map((goal) => goal.id)).map((state) => [state.goalId, state]),
    );
    const open = goals.filter((goal) => !states.get(goal.id)?.completedAt);
    const work = this.#store.listGoalWork(open.map((goal) => goal.id));
    const reports = new Map(
      this.#store
        .listLatestJobReports(open.map((goal) => goal.id))
        .map((report) => [report.goalId, report]),
    );
    const waiting: JobAwaitingReport[] = [];
    for (const goal of open) {
      const tasks = work.tasks.filter((item) => item.goalId === goal.id).map((item) => item.task);
      if (tasks.length === 0 || tasks.some((task) => OPEN_TASK_STATUSES.has(task.status))) continue;
      const round = states.get(goal.id)?.round ?? 1;
      if (reports.get(goal.id)?.round === round) continue;
      const asked = this.#store
        .listCorrelatedEvents(goal.id, "job.report_requested")
        .some((event) => event.data.round === round);
      if (asked) continue;
      const projectIds = [
        ...new Set(
          [scopeProjectId(goal.scope), ...tasks.map((task) => task.projectId)].filter(
            (id): id is string => id !== null,
          ),
        ),
      ];
      waiting.push({
        goalId: goal.id,
        round,
        projectIds,
        settledAt: tasks
          .map((task) => task.updatedAt)
          .sort()
          .at(-1)!,
      });
    }
    return waiting;
  }

  /**
   * The person asks for changes to a job that is still open, after reading its result (AP-D052):
   * recorded verbatim as a user instruction that continues the goal, for its orchestrators. The
   * job's next round starts, so the result reported before no longer counts.
   */
  followUpJob(
    context: CommandContext,
    input: { readonly goalId: string; readonly verbatim: string },
  ): Instruction {
    this.#requireHuman(context.actor);
    return this.#command(
      context,
      "job.follow_up",
      input,
      "instruction",
      (events) => {
        const { goal } = this.#jobWork(input.goalId);
        const state = this.#store.getJobState(goal.id);
        if (state?.completedAt) {
          throw new AgentPlatformError("AGENT_INVALID_STATE", "Reopen a completed job instead.");
        }
        this.#assertScope(goal.scope);
        const now = this.#timestamp();
        const followUp = this.#instruction({
          scope: goal.scope,
          author: { kind: "human" },
          channel: "naru-ui",
          originUserInstructionId: goal.id,
          supersedesId: null,
          verbatim: input.verbatim,
        });
        const round = (state?.round ?? 1) + 1;
        this.#store.saveJobState({
          goalId: goal.id,
          round,
          completedAt: null,
          retiredAgentSessionIds: state?.retiredAgentSessionIds ?? [],
          updatedAt: now,
        });
        events.push({
          type: "job.follow_up",
          projectId: scopeProjectId(goal.scope),
          subjectId: goal.id,
          correlationId: followUp.id,
          data: { round },
        });
        events.push(instructionCreated(followUp));
        return followUp.id;
      },
      (id) => this.#requireInstruction(id),
    );
  }

  // Job conversations (AP-D069) ------------------------------------------------------------------

  /**
   * An agent says something to the person in a job's conversation: what it understood, its plan,
   * how the work goes. Recorded verbatim and woken for by nobody; the person answers in the same
   * conversation, and that is a user instruction of the job. The job may be named by its goal or by
   * any of the person's later words in it.
   */
  postJobMessage(
    context: CommandContext,
    input: { readonly goalId: string; readonly text: string },
  ): JobMessage {
    const agent = this.#authorize(context.actor, "job.message", this.#actorProject(context.actor));
    if (agent === null) {
      throw new AgentPlatformError(
        "AGENT_ROLE_DENIED",
        "The person writes in a job's conversation as an instruction.",
      );
    }
    return this.#command(
      context,
      "job.message",
      input,
      "job_message",
      (events) => {
        const { goal, tasks, delegations } = this.#jobWork(this.#jobGoalOf(input.goalId));
        // The orchestrator speaks for the whole job; a worker, reviewer or specialist for its own
        // piece, so only in a job it works on (AP-D057).
        const orchestrator =
          agent.role === "project-orchestrator" || agent.role === "main-orchestrator";
        const member = orchestrator
          ? this.#jobTouches(goal, tasks, delegations, agent.projectId)
          : this.#jobAgentIds(tasks, delegations).has(agent.id);
        if (!member) {
          throw new AgentPlatformError(
            "AGENT_SCOPE_DENIED",
            orchestrator ? "This job does not reach your project." : "You do not work on this job.",
          );
        }
        if (this.#store.getJobState(goal.id)?.completedAt) {
          throw new AgentPlatformError(
            "AGENT_INVALID_STATE",
            "The person completed this job; it continues only when they reopen it.",
          );
        }
        const message: JobMessage = {
          id: this.#newId(),
          goalId: goal.id,
          authorAgentSessionId: agent.id,
          text: input.text.trim(),
          createdAt: this.#timestamp(),
        };
        if (message.text === "") {
          throw new AgentPlatformError("AGENT_INVALID_REFERENCE", "A message needs text.");
        }
        this.#store.insertJobMessage(message);
        events.push({
          type: "job.message",
          projectId: agent.projectId,
          subjectId: goal.id,
          correlationId: message.id,
        });
        return message.id;
      },
      (id) => this.#store.getJobMessage(id)!,
    );
  }

  /**
   * The person writes in an open job's conversation: their words are recorded verbatim as a user
   * instruction that continues the goal, for its orchestrator. Unlike a follow-up after the result
   * (AP-D052) it starts no new round.
   */
  replyInJob(
    context: CommandContext,
    input: {
      readonly goalId: string;
      readonly verbatim: string;
      /** The project whose orchestrator gets the words, as the person chose it (AP-D085). */
      readonly to?: string;
    },
  ): Instruction {
    this.#requireHuman(context.actor);
    return this.#command(
      context,
      "job.reply",
      input,
      "instruction",
      (events) => {
        const { goal, tasks, delegations } = this.#jobWork(input.goalId);
        if (this.#store.getJobState(goal.id)?.completedAt) {
          throw new AgentPlatformError("AGENT_INVALID_STATE", "Reopen a completed job instead.");
        }
        this.#assertScope(goal.scope);
        // Words go to the job's own orchestrator, or to the one the person chose (AP-D085);
        // without a choice, naming another project's orchestrator that joined the job by its
        // name word sends them there (AP-D077).
        const named =
          input.to === undefined
            ? this.#namedJobOrchestrator(goal, tasks, delegations, input.verbatim)
            : this.#chosenJobOrchestrator(goal, tasks, delegations, input.to);
        const reply = this.#instruction({
          scope: named === null ? goal.scope : { kind: "project", projectId: named },
          author: { kind: "human" },
          channel: "naru-ui",
          originUserInstructionId: goal.id,
          supersedesId: null,
          verbatim: input.verbatim,
        });
        events.push(instructionCreated(reply));
        return reply.id;
      },
      (id) => this.#requireInstruction(id),
    );
  }

  /** The other projects a job reached through requests (AP-D077), oldest first. */
  #jobOtherProjects(
    goal: Instruction,
    tasks: readonly AgentTask[],
    delegations: readonly Instruction[],
  ): string[] {
    const own = scopeProjectId(goal.scope);
    const projects = [
      ...delegations.map((delegation) => scopeProjectId(delegation.scope)),
      ...tasks.map((task) => task.projectId),
    ];
    return [
      ...new Set(
        projects.filter(
          (projectId): projectId is string =>
            projectId !== null &&
            projectId !== own &&
            // A worktree is the project's own work place, not another project.
            this.#store.getWorktree(projectId) === null,
        ),
      ),
    ];
  }

  /**
   * The other project whose orchestrator the person named in words to a job (its name word or
   * full name), or null. Only orchestrators of projects the job reached count; naming several
   * leaves the words with the job's own orchestrator.
   */
  #namedJobOrchestrator(
    goal: Instruction,
    tasks: readonly AgentTask[],
    delegations: readonly Instruction[],
    verbatim: string,
  ): string | null {
    const text = verbatim.toLowerCase();
    const named = this.#jobOtherProjects(goal, tasks, delegations).filter((projectId) => {
      const lead = this.leadProjectOrchestrator(projectId);
      const word = lead?.nameWord;
      if (lead === null || lead.retiredAt || word === undefined || word === null) return false;
      return new RegExp(`(^|[^a-z0-9])${word}([^a-z0-9]|$)`, "u").test(text);
    });
    return named.length === 1 ? named[0]! : null;
  }

  /**
   * The project the person chose to write to in a job (AP-D085): null for the job's own, else
   * another project the job asked whose orchestrator is still there. Anything else is refused;
   * the words never go somewhere the person did not see.
   */
  #chosenJobOrchestrator(
    goal: Instruction,
    tasks: readonly AgentTask[],
    delegations: readonly Instruction[],
    to: string,
  ): string | null {
    if (to === scopeProjectId(goal.scope)) return null;
    const joined = this.#jobOtherProjects(goal, tasks, delegations).includes(to);
    const lead = joined ? this.leadProjectOrchestrator(to) : null;
    if (lead === null || lead.retiredAt) {
      throw new AgentPlatformError(
        "AGENT_INVALID_REFERENCE",
        "Words in a job go to its own orchestrator or to one of a project the job asked.",
      );
    }
    return to;
  }

  /**
   * One job as a conversation (AP-D069): the person's words in order, what its agents said, and
   * for each of the person's words whom it reached and who read it, as Naru saw it.
   */
  getJobConversation(actor: Actor, goalId: string): JobConversation {
    this.#requireHuman(actor);
    const { goal, tasks, delegations } = this.#jobWork(goalId);
    const work = this.#store.listGoalWork([goal.id]);
    const followUps = work.followUps.map((item) => item.instruction);
    const replies = work.replies.map((item) => item.instruction);
    const words = [goal, ...followUps, ...replies].sort((left, right) =>
      left.createdAt.localeCompare(right.createdAt),
    );
    const receipts = this.#store.listInstructionReceipts(words.map((word) => word.id));
    const messages = this.#store.listJobMessages(goal.id);
    const handoffs = this.#store.listJobHandoffs(goal.id);
    const reports = this.#store.listJobReports(goal.id);
    const recipients = this.#recipients(goal.scope).map((agent) => agent.id);
    // Other projects the job asked (AP-D077): their requests and orchestrators, whom the person
    // reaches by name.
    const own = scopeProjectId(goal.scope);
    const requests = delegations.filter(
      (delegation) =>
        delegation.scope.kind === "project" &&
        delegation.scope.projectId !== own &&
        delegation.author.kind === "agent",
    );
    const joined = this.#jobOtherProjects(goal, tasks, delegations)
      .map((projectId) => this.leadProjectOrchestrator(projectId))
      .filter((agent): agent is AgentSession => agent !== null && !agent.retiredAt)
      .map((agent) => agent.id);
    // Everyone its work went to, reviewers too, though they rarely speak in it (AP-D085).
    const members = [...this.#jobAgentIds(tasks, delegations)];
    const agentIds = new Set([
      ...recipients,
      ...joined,
      ...members,
      ...requests.flatMap((request) =>
        request.author.kind === "agent" ? [request.author.agentSessionId] : [],
      ),
      ...messages.map((message) => message.authorAgentSessionId),
      ...receipts.map((receipt) => receipt.agentSessionId),
      ...handoffs.flatMap((handoff) =>
        handoff.requestedBy.kind === "agent" ? [handoff.requestedBy.agentSessionId] : [],
      ),
      ...reports.map((report) => report.reportedBy),
    ]);
    const projectIds = [
      ...new Set(
        [
          scopeProjectId(goal.scope),
          ...tasks.map((task) => task.projectId),
          ...delegations.map((delegation) => scopeProjectId(delegation.scope)),
        ].filter((id): id is string => id !== null),
      ),
    ];
    return {
      job: this.#jobView(goal, {
        projectIds,
        delegations,
        followUps,
        replies,
        tasks,
        state: this.#store.getJobState(goal.id) ?? undefined,
        report: reports.at(-1),
      }),
      words,
      messages,
      handoffs,
      reports,
      // What changed in its projects outside the agents' turns while it was open (AP-D071).
      outsideChanges: this.#store.listProjectEventsSince(
        projectIds,
        "project.changed_outside",
        goal.createdAt,
      ),
      receipts,
      handoffReceipts: this.#store.listHandoffReceipts(handoffs.map((handoff) => handoff.id)),
      requests,
      recipientAgentSessionIds: recipients,
      joinedAgentSessionIds: joined,
      memberAgentSessionIds: members,
      agents: [...agentIds]
        .map((id) => this.#store.getAgentSession(id))
        .filter((agent): agent is AgentSession => agent !== null),
    };
  }

  /**
   * Whether a worker or specialist finished a run of a job's task without saying anything in that
   * job's conversation (AP-D057). Naru then reminds it once, in the tool's answer.
   */
  pieceUnreported(actor: Actor, runId: string): boolean {
    if (actor.kind !== "agent") return false;
    const agent = this.#store.getAgentSession(actor.agentSessionId);
    if (agent === null || (agent.role !== "worker" && agent.role !== "specialist")) return false;
    const run = this.#store.getRun(runId);
    const task = run === null ? null : this.#store.getTask(run.taskId);
    if (task === null) return false;
    try {
      const goalId = this.#jobGoalOf(task.originInstructionId);
      this.#jobWork(goalId);
      return !this.#store
        .listJobMessages(goalId)
        .some((message) => message.authorAgentSessionId === agent.id);
    } catch {
      // A task that serves no job the person gave has no conversation to speak in.
      return false;
    }
  }

  /**
   * The goal a job is named by: the goal itself, one of the person's later words in it, or a
   * delegation that serves one of them (what a worker was given).
   */
  #jobGoalOf(instructionId: string): string {
    let instruction = this.#requireInstruction(instructionId);
    if (instruction.author.kind === "agent" && instruction.originUserInstructionId !== null) {
      instruction = this.#requireInstruction(instruction.originUserInstructionId);
    }
    return instruction.author.kind === "human" && instruction.originUserInstructionId !== null
      ? instruction.originUserInstructionId
      : instruction.id;
  }

  /**
   * The agent a person or agent named (AP-D070): its id, its word or its whole name
   * `project-word`. Only agents that are not cleaned up have their word.
   */
  resolveAgentReference(actor: Actor, reference: string): string {
    if (UUID.test(reference)) return reference;
    const agent = this.#store.findLiveAgentSessionByNameWord(agentNameWordOf(reference));
    if (agent === null) throw notFound(`agent named ${reference}`);
    this.#authorize(actor, "state.read", agent.projectId);
    return agent.id;
  }

  /** Whether a job's goal, tasks or delegations reach a project. */
  #jobTouches(
    goal: Instruction,
    tasks: readonly AgentTask[],
    delegations: readonly Instruction[],
    projectId: string | null,
  ): boolean {
    return (
      goal.scope.kind === "global" ||
      scopeProjectId(goal.scope) === projectId ||
      tasks.some((task) => task.projectId === projectId) ||
      delegations.some((delegation) => scopeProjectId(delegation.scope) === projectId)
    );
  }

  /** A person's goal and everything that serves it, across its rounds. */
  /**
   * Who worked on a job (AP-D036, AP-D049): its tasks' assignees and reviewers, the agents its
   * delegations went to, and the agents started for its tasks. Callers leave out orchestrators.
   */
  #jobAgentIds(tasks: readonly AgentTask[], delegations: readonly Instruction[]): Set<string> {
    const linked = new Set<string>();
    for (const task of tasks) {
      if (task.assigneeAgentSessionId !== null) linked.add(task.assigneeAgentSessionId);
      for (const review of this.#store.listReviews(task.id)) {
        if (review.reviewerAgentSessionId !== null) linked.add(review.reviewerAgentSessionId);
      }
    }
    for (const delegation of delegations) {
      if (delegation.scope.kind === "agent") linked.add(delegation.scope.agentSessionId);
    }
    for (const agent of this.#store.listAgentSessionsForTasks(tasks.map((task) => task.id))) {
      linked.add(agent.id);
    }
    return linked;
  }

  /**
   * The open jobs with Panes in a project, and those Panes (AP-D049): the job's workers and
   * reviewers, then its shared processes. Naru keeps one job workspace for each.
   */
  jobWorkspaceMembers(actor: Actor, projectId: string): JobWorkspaceMembers[] {
    if (actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only Naru arranges job workspaces.");
    }
    const goals = this.#store.listHumanGoals(40);
    const states = new Map(
      this.#store.listJobStates(goals.map((goal) => goal.id)).map((state) => [state.goalId, state]),
    );
    const open = goals.filter((goal) => !states.get(goal.id)?.completedAt);
    const work = this.#store.listGoalWork(open.map((goal) => goal.id));
    const agents = this.#store
      .listAgentSessions(projectId)
      .filter(
        (agent) =>
          !agent.native &&
          agent.paneId !== null &&
          agent.role !== "main-orchestrator" &&
          agent.role !== "project-orchestrator",
      );
    const processes = this.#store
      .listSharedProcesses({ projectId })
      .filter((process) => process.paneId !== null);
    const members: JobWorkspaceMembers[] = [];
    // Oldest first, so a job's workspace keeps its place among the others.
    for (const goal of [...open].reverse()) {
      const tasks = work.tasks.filter((item) => item.goalId === goal.id).map((item) => item.task);
      const delegations = work.delegations
        .filter((item) => item.goalId === goal.id)
        .map((item) => item.instruction);
      const linked = this.#jobAgentIds(tasks, delegations);
      const own = agents.filter((agent) => linked.has(agent.id));
      const ownIds = new Set(own.map((agent) => agent.id));
      const taskIds = new Set(tasks.map((task) => task.id));
      const ownProcesses = processes.filter((process) =>
        process.taskId !== null
          ? taskIds.has(process.taskId)
          : process.agentSessionId !== null && ownIds.has(process.agentSessionId),
      );
      if (own.length === 0 && ownProcesses.length === 0) continue;
      members.push({
        goalId: goal.id,
        name: jobWorkspaceName(goal.verbatim ?? ""),
        agentPaneIds: own.map((agent) => agent.paneId!),
        processPaneIds: ownProcesses.map((process) => process.paneId!),
      });
    }
    return members;
  }

  #jobWork(goalId: string): {
    readonly goal: Instruction;
    readonly tasks: AgentTask[];
    readonly delegations: Instruction[];
  } {
    const goal = this.#requireInstruction(goalId);
    if (
      goal.author.kind !== "human" ||
      goal.originUserInstructionId !== null ||
      (goal.scope.kind !== "global" && goal.scope.kind !== "project")
    ) {
      throw new AgentPlatformError("AGENT_INVALID_REFERENCE", "This is not a job the person gave.");
    }
    const work = this.#store.listGoalWork([goal.id]);
    return {
      goal,
      tasks: work.tasks.map((item) => item.task),
      delegations: work.delegations.map((item) => item.instruction),
    };
  }

  /** Agent Platform rows in a project; a worktree project with any stays connected (AP-D036). */
  countProjectAgentRecords(projectId: string): number {
    return this.#store.countProjectAgentRecords(projectId);
  }

  /** Projects with any agent session, task or handoff, for Naru's own sweeps. */
  listAgentProjectIds(actor: Actor): string[] {
    if (actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only Naru lists these projects.");
    }
    return this.#store.listAgentProjectIds();
  }

  /** Projects with open tasks, for the stall check. */
  listProjectsWithOpenTasks(actor: Actor): string[] {
    if (actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only Naru checks for stalls.");
    }
    return this.#store.listProjectsWithOpenTasks();
  }

  /** Projects that open jobs reach (their goal, tasks or delegations), for Naru's own watches. */
  listOpenJobProjectIds(actor: Actor): string[] {
    if (actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only Naru watches projects.");
    }
    const goals = this.#store.listHumanGoals(40);
    const completed = new Set(
      this.#store
        .listJobStates(goals.map((goal) => goal.id))
        .filter((state) => state.completedAt)
        .map((state) => state.goalId),
    );
    const open = goals.filter((goal) => !completed.has(goal.id));
    const work = this.#store.listGoalWork(open.map((goal) => goal.id));
    return [
      ...new Set(
        [
          ...open.map((goal) => scopeProjectId(goal.scope)),
          ...work.tasks.map((item) => item.task.projectId),
          ...work.delegations.map((item) => scopeProjectId(item.instruction.scope)),
        ].filter((id): id is string => id !== null),
      ),
    ].sort();
  }

  /**
   * Naru saw a project change outside its agents' turns (AP-D071): new commits, a branch move or
   * files in git status. The event wakes the project's orchestrator and shows in the conversations
   * of the project's open jobs. Only the paths and counts are kept, never file contents.
   */
  recordOutsideChange(
    context: CommandContext,
    input: {
      readonly projectId: string;
      /** The project or worktree checkout it was seen in, when that is not the project itself. */
      readonly checkoutProjectId?: string;
      readonly branch: string | null;
      readonly commits: number;
      readonly paths: readonly string[];
    },
  ): void {
    this.#requireSystem(context.actor);
    this.#command(
      context,
      "project.changed_outside",
      input,
      "project",
      (events) => {
        this.#requireProject(input.projectId);
        // An event value holds up to 200 characters: the paths that fit, one per line, and a count.
        const kept: string[] = [];
        for (const path of input.paths) {
          if ([...kept, path].join("\n").length > OUTSIDE_CHANGE_PATH_CHARACTERS) break;
          kept.push(path);
        }
        events.push({
          type: "project.changed_outside",
          projectId: input.projectId,
          subjectId: input.checkoutProjectId ?? input.projectId,
          data: {
            branch: input.branch,
            commits: input.commits,
            files: input.paths.length,
            paths: kept.join("\n"),
          },
        });
        return input.projectId;
      },
      (id) => id,
    );
  }

  // The conversation map (AP-D064, AP-D080) ------------------------------------------------------

  /**
   * The conversations the person opened in Naru Panes (Claude, Codex), each named the first time
   * Naru sees it with a word no live agent or other conversation has.
   */
  listPaneConversations(actor: Actor): PaneConversation[] {
    this.#requireHuman(actor);
    this.#nameNewPaneConversations();
    return this.#store.listPaneConversations();
  }

  /** The whole map for the agent in a conversation the person opened (Pane tool). */
  conversationMapForPane(paneId: string): {
    readonly you: string | null;
    readonly conversations: ConversationEntry[];
  } {
    const conversations = this.listConversations(HUMAN_ACTOR);
    const you = conversations.find((entry) => entry.paneId === paneId)?.name ?? null;
    return { you, conversations };
  }

  /**
   * The agent in a conversation the person opened talks to another by name (Pane tool
   * `talk_to_agent`): to a managed agent it is a handover the person sends from the bar over this
   * Pane (AP-D075); to another conversation the person opened it waits over that Pane (AP-D080).
   */
  talkFromPane(
    paneId: string,
    input: { readonly name: string; readonly text: string },
  ): { readonly handover: PaneHandover } | { readonly message: PaneMessage } {
    const word = agentNameWordOf(input.name);
    if (this.#store.findLiveAgentSessionByNameWord(word) !== null) {
      return {
        handover: this.proposeHandover(paneId, {
          kind: "say",
          agent: input.name,
          text: input.text,
        }),
      };
    }
    const target = this.#paneConversationNamed(input.name);
    if (target === null) {
      throw new AgentPlatformError(
        "AGENT_NOT_FOUND",
        `No agent or conversation is named ${input.name}; see list_conversations.`,
      );
    }
    if (target.paneId === paneId) {
      throw new AgentPlatformError("AGENT_INVALID_REFERENCE", "That is this conversation.");
    }
    const self = this.#requirePaneConversation(paneId);
    const text = input.text.trim();
    if (text === "") throw new AgentPlatformError("AGENT_INVALID_REFERENCE", "Nothing to say.");
    const message: PaneMessage = {
      id: this.#newId(),
      paneId: target.paneId,
      fromName: this.#conversationName(self.projectId, self.nameWord),
      fromAgentSessionId: null,
      fromPaneId: paneId,
      text,
      status: "pending",
      createdAt: this.#timestamp(),
      decidedAt: null,
    };
    this.#store.insertPaneMessage(message);
    return { message };
  }

  #nameNewPaneConversations(): void {
    this.#store.transaction(() => this.#store.nameNewPaneConversations(this.#timestamp()));
  }

  /**
   * The map as an agent reads it: live agents and the person's own conversations, by name, with
   * their one-line role, work place and state. A project narrows it to that project's.
   */
  listConversations(actor: Actor, projectId?: string): ConversationEntry[] {
    if (projectId !== undefined) this.#authorize(actor, "state.read", projectId);
    else if (actor.kind === "agent") this.#requireHuman(actor);
    this.#nameNewPaneConversations();
    const names = new Map(this.#store.listProjects().map((project) => [project.id, project.name]));
    const inScope = (id: string | null) =>
      projectId === undefined ||
      id === projectId ||
      (id !== null && this.#store.getWorktree(id)?.parentProjectId === projectId);
    const agents = (projectId === undefined ? this.#allLiveAgents() : this.#liveAgents(projectId))
      .filter((agent) => agent.nameWord !== null && agent.nameWord !== undefined)
      .map((agent): ConversationEntry => ({
        name: `${names.get(agent.projectId ?? "") ?? "naru"}-${agent.nameWord}`,
        kind: "agent",
        role: agent.role,
        roleLine: agent.roleLine ?? null,
        workPlace: names.get(agent.workProjectId ?? agent.projectId ?? "") ?? null,
        state: agent.humanHoldSince === null ? agent.status : "held-by-person",
        agentSessionId: agent.id,
        paneId: agent.paneId,
      }));
    const panes = this.#store
      .listPaneConversations()
      .filter((pane) => inScope(pane.projectId))
      .map((pane): ConversationEntry => ({
        name: `${names.get(pane.projectId) ?? "naru"}-${pane.nameWord}`,
        kind: "person-pane",
        role: pane.kind === "codex" ? "codex" : "claude",
        roleLine: pane.roleLine,
        workPlace: names.get(pane.projectId) ?? null,
        state: pane.status === "running" ? pane.activity : pane.status,
        agentSessionId: null,
        paneId: pane.paneId,
      }));
    return [...agents, ...panes];
  }

  #liveAgents(projectId: string): AgentSession[] {
    return this.#store.listAgentSessions(projectId).filter((agent) => !agent.retiredAt);
  }

  #allLiveAgents(): AgentSession[] {
    return this.#store
      .listProjects()
      .flatMap((project) => this.#liveAgents(project.id))
      .filter((agent) => this.#store.getWorktree(agent.projectId ?? "") === null);
  }

  /** The person writes or clears a conversation's one-line role from the map (AP-D080). */
  setRoleLine(
    actor: Actor,
    target: { readonly agentSessionId: string } | { readonly paneId: string },
    roleLine: string | null,
  ): void {
    this.#requireHuman(actor);
    const line = roleLine === null ? null : roleLine.trim() || null;
    if ("agentSessionId" in target) {
      this.#requireAgentSession(target.agentSessionId);
      this.#store.setAgentRoleLine(target.agentSessionId, line, this.#timestamp());
      return;
    }
    this.#requirePaneConversation(target.paneId);
    this.#store.setPaneRoleLine(target.paneId, line, this.#timestamp());
  }

  /** The agent in a conversation the person opened writes what it is for (Pane tool). */
  setOwnPaneRoleLine(paneId: string, roleLine: string): PaneConversation {
    this.#nameNewPaneConversations();
    this.#requirePaneConversation(paneId);
    this.#store.setPaneRoleLine(paneId, roleLine.trim(), this.#timestamp());
    return this.#requirePaneConversation(paneId);
  }

  /** A person-opened conversation by its word or full name. */
  #paneConversationNamed(reference: string): PaneConversation | null {
    this.#nameNewPaneConversations();
    return this.#store.findPaneConversationByNameWord(agentNameWordOf(reference));
  }

  #requirePaneConversation(paneId: string): PaneConversation {
    const conversation = this.#store.getPaneConversation(paneId);
    if (conversation === null) throw notFound(`conversation in Pane ${paneId}`);
    return conversation;
  }

  #conversationName(projectId: string | null, word: string): string {
    const project = this.#store.listProjects().find((item) => item.id === projectId);
    return `${project?.name ?? "naru"}-${word}`;
  }

  /**
   * A managed agent says something to a conversation the person opened, by its name (AP-D080).
   * It waits over that Pane until the person puts it in; Naru never types into their Pane.
   */
  talkToPane(
    context: CommandContext,
    input: { readonly pane: string; readonly text: string },
  ): PaneMessage {
    if (context.actor.kind !== "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Agents talk to the person's Panes.");
    }
    const target = this.#paneConversationNamed(input.pane);
    if (target === null) {
      throw new AgentPlatformError(
        "AGENT_NOT_FOUND",
        `No conversation the person opened is named ${input.pane}; see list_conversations.`,
      );
    }
    const agent = this.#authorize(context.actor, "message.send", target.projectId)!;
    return this.#command(
      context,
      "pane.talk",
      input,
      "pane_message",
      () => {
        const message: PaneMessage = {
          id: this.#newId(),
          paneId: target.paneId,
          fromName: this.#conversationName(agent.projectId, agent.nameWord ?? "agent"),
          fromAgentSessionId: agent.id,
          fromPaneId: null,
          text: input.text.trim(),
          status: "pending",
          createdAt: this.#timestamp(),
          decidedAt: null,
        };
        this.#store.insertPaneMessage(message);
        return message.id;
      },
      (id) => this.#store.getPaneMessage(id)!,
    );
  }

  /** Messages waiting over the person's Panes for them to put in or drop. */
  listPendingPaneMessages(actor: Actor): PaneMessage[] {
    this.#requireHuman(actor);
    return this.#store.listPendingPaneMessages();
  }

  /** The person put a message in its Pane's input, or dropped it. */
  decidePaneMessage(actor: Actor, messageId: string, status: "put" | "dropped"): PaneMessage {
    this.#requireHuman(actor);
    const message = this.#store.getPaneMessage(messageId);
    if (message === null) throw notFound(`message ${messageId}`);
    if (!this.#store.decidePaneMessage(messageId, status, this.#timestamp())) {
      throw new AgentPlatformError("AGENT_INVALID_STATE", "That message was already handled.");
    }
    return this.#store.getPaneMessage(messageId)!;
  }

  // Versions and alternatives (AP-D079) ----------------------------------------------------------

  /**
   * A request's version and its alternatives are drafts of the requester's own work place: the
   * person checks what that agent made, not something of another place.
   */
  #checkHandoffDrafts(
    agent: AgentSession | null,
    draftId: string | undefined,
    payload: HandoffPayload,
  ): void {
    const drafts = [
      ...(draftId === undefined ? [] : [draftId]),
      ...payload.options.flatMap((option) =>
        option.draftId === undefined ? [] : [option.draftId],
      ),
    ];
    if (drafts.length === 0) return;
    const place = agent === null ? null : (agent.workProjectId ?? agent.projectId);
    for (const id of drafts) {
      const draft = this.#store.getDraft(id);
      if (draft === null || (place !== null && draft.workProjectId !== place)) {
        throw new AgentPlatformError(
          "AGENT_INVALID_REFERENCE",
          "A draft named here is not one of your work place's drafts.",
        );
      }
    }
  }

  /**
   * The person answers the version they looked at (T6): when the request moved to a newer draft,
   * or its work place has one since, the answer waits until they look at it.
   */
  #requireCurrentVersion(handoff: Handoff, seenDraftId: string | undefined): void {
    if (handoff.draftId === null || handoff.draftId === undefined || seenDraftId === undefined) {
      return;
    }
    const asked = this.#store.getDraft(handoff.draftId);
    const seen = this.#store.getDraft(seenDraftId);
    if (asked === null) return;
    const latest = this.#store.latestDraft(asked.workProjectId);
    const current = latest !== null && latest.seq > asked.seq ? latest : asked;
    if (seen === null || seen.workProjectId !== asked.workProjectId || seen.seq < current.seq) {
      throw new AgentPlatformError(
        "AGENT_REVISION_STALE",
        `It changed since: look at draft ${current.seq} and answer again.`,
      );
    }
  }

  /**
   * What a request asks the person to look at (AP-D079): the draft it asked about, the one that is
   * current now (newer when the work place moved on), and the draft of each alternative.
   */
  handoffDrafts(
    actor: Actor,
    handoffId: string,
  ): {
    readonly asked: WorkDraft | null;
    readonly current: WorkDraft | null;
    readonly options: readonly { readonly label: string; readonly draft: WorkDraft }[];
  } {
    this.#requireHuman(actor);
    const handoff = this.#requireHandoff(handoffId);
    const asked =
      handoff.draftId === null || handoff.draftId === undefined
        ? null
        : this.#store.getDraft(handoff.draftId);
    const latest = asked === null ? null : this.#store.latestDraft(asked.workProjectId);
    return {
      asked,
      current: latest !== null && asked !== null && latest.seq > asked.seq ? latest : asked,
      options: handoff.payload.options.flatMap((option) => {
        const draft = option.draftId === undefined ? null : this.#store.getDraft(option.draftId);
        return draft === null ? [] : [{ label: option.label, draft }];
      }),
    };
  }

  /** A work place's draft by its number, for an agent naming its alternatives (AP-D079). */
  draftIdBySeq(actor: Actor, workProjectId: string, seq: number): string {
    this.#authorize(actor, "state.read", this.workPlaceProject(workProjectId));
    const draft = this.#store.findDraft(workProjectId, seq);
    if (draft === null) throw notFound(`draft ${seq}`);
    return draft.id;
  }

  /** The latest draft of a work place, for Naru recording a request's version. */
  latestDraft(actor: Actor, workProjectId: string): WorkDraft | null {
    this.#requireSystem(actor);
    return this.#store.latestDraft(workProjectId);
  }

  // Work place drafts (AP-D063, AP-D076, AP-D078) ------------------------------------------------

  /** The latest draft's number and tree, for Naru to number the next and skip an unchanged one. */
  lastDraft(
    actor: Actor,
    workProjectId: string,
  ): { readonly seq: number; readonly tree: string } | null {
    this.#requireSystem(actor);
    return this.#store.lastDraft(workProjectId);
  }

  /** Naru stacked a draft of a work place (AP-D078). Nobody is woken. */
  recordDraft(
    actor: Actor,
    input: {
      readonly workProjectId: string;
      readonly seq: number;
      readonly ref: string;
      readonly commit: string;
      readonly tree: string;
      readonly head: string | null;
      readonly picture: WorkDraft["picture"];
      readonly agentSessionId: string | null;
      /** The agent's name for it, e.g. an alternative (AP-D079). */
      readonly label?: string | null;
    },
  ): WorkDraft {
    this.#requireSystem(actor);
    this.#requireProject(input.workProjectId);
    const projectId = this.workPlaceProject(input.workProjectId);
    const appended: AgentEvent[] = [];
    const draft = this.#store.transaction(() => {
      const created: WorkDraft & { readonly tree: string } = {
        id: this.#newId(),
        workProjectId: input.workProjectId,
        projectId,
        seq: input.seq,
        ref: input.ref,
        commit: input.commit,
        tree: input.tree,
        head: input.head,
        picture: input.picture,
        agentSessionId: input.agentSessionId,
        label: input.label ?? null,
        starredAt: null,
        createdAt: this.#timestamp(),
      };
      this.#store.insertDraft(created);
      appended.push(
        this.#store.appendEvent({
          id: this.#newId(),
          type: "draft.created",
          projectId,
          actor,
          subjectId: created.id,
          correlationId: input.workProjectId,
          data: { seq: input.seq, picture: input.picture },
          createdAt: created.createdAt,
        }),
      );
      return this.#store.getDraft(created.id)!;
    });
    this.#emit(appended);
    return draft;
  }

  /** A work place's drafts, oldest first: for the person, and for agents of its project. */
  listDrafts(actor: Actor, workProjectId: string): WorkDraft[] {
    this.#requireProject(workProjectId);
    this.#authorize(actor, "state.read", this.workPlaceProject(workProjectId));
    return this.#store.listDrafts(workProjectId);
  }

  getDraft(actor: Actor, draftId: string): WorkDraft {
    const draft = this.#store.getDraft(draftId);
    if (draft === null) throw notFound("draft");
    this.#authorize(actor, "state.read", draft.projectId);
    return draft;
  }

  /** The person stars a draft, or takes the star away. */
  setDraftStar(
    actor: Actor,
    input: { readonly draftId: string; readonly starred: boolean },
  ): WorkDraft {
    this.#requireHuman(actor);
    const draft = this.#store.getDraft(input.draftId);
    if (draft === null) throw notFound("draft");
    this.#store.setDraftStar(draft.id, input.starred ? this.#timestamp() : null);
    return this.#store.getDraft(draft.id)!;
  }

  // Work place previews (AP-D062, AP-D073) -------------------------------------------------------

  /** The project a work place belongs to: a worktree Naru made belongs to its parent. */
  workPlaceProject(workProjectId: string): string {
    return this.#store.getWorktree(workProjectId)?.parentProjectId ?? workProjectId;
  }

  /** Whether the actor may start a work place's preview: agents that start processes there. */
  authorizePreview(actor: Actor, workProjectId: string): void {
    this.#requireProject(workProjectId);
    this.#authorize(actor, "process.start", this.workPlaceProject(workProjectId));
  }

  getPreview(actor: Actor, workProjectId: string): WorkPreview | null {
    this.#authorize(actor, "state.read", this.workPlaceProject(workProjectId));
    return this.#store.getPreview(workProjectId);
  }

  /** Every work place's preview for the person or Naru; an agent reads its own project's. */
  listPreviews(actor: Actor): WorkPreview[] {
    if (actor.kind !== "agent") return this.#store.listPreviews();
    const projectId = this.#actorProject(actor);
    return projectId === null ? [] : this.#store.listPreviews([projectId]);
  }

  /**
   * Records that a work place's preview runs (AP-D073): on the port Naru fixed for it, with the
   * command, path, process and the commit it was started from. A work place keeps its port, unless
   * something else took it where the person's phone opens it (AP-D082): `movedFrom` names that
   * port and the preview moves once.
   */
  recordPreviewStarted(
    context: CommandContext,
    input: {
      readonly workProjectId: string;
      readonly port: number;
      readonly command: string;
      readonly path: string;
      readonly processId: string;
      readonly commit: string | null;
      readonly movedFrom?: number;
    },
  ): WorkPreview {
    this.authorizePreview(context.actor, input.workProjectId);
    return this.#command(
      context,
      "preview.start",
      input,
      "preview",
      (events) => {
        const existing = this.#store.getPreview(input.workProjectId);
        if (
          existing !== null &&
          existing.port !== input.port &&
          existing.port !== input.movedFrom
        ) {
          throw new AgentPlatformError("AGENT_INVALID_STATE", "A work place keeps its port.");
        }
        const projectId = this.workPlaceProject(input.workProjectId);
        const now = this.#timestamp();
        this.#store.savePreview({
          workProjectId: input.workProjectId,
          projectId,
          port: input.port,
          command: input.command,
          path: input.path,
          processId: input.processId,
          commit: input.commit,
          startedAt: now,
          stoppedAt: null,
          updatedAt: now,
        });
        events.push({
          type: "preview.started",
          projectId,
          subjectId: input.workProjectId,
          correlationId: input.processId,
          data: {
            port: input.port,
            commit: input.commit,
            ...(input.movedFrom === undefined ? {} : { movedFrom: input.movedFrom }),
          },
        });
        return input.workProjectId;
      },
      (id) => this.#store.getPreview(id)!,
    );
  }

  /**
   * Naru gave up starting a preview that keeps ending right after it starts (T10): the project's
   * orchestrator is woken to look at why. Naru only.
   */
  recordPreviewFailed(
    actor: Actor,
    input: { readonly workProjectId: string; readonly exitCode: number | null },
  ): void {
    this.#requireSystem(actor);
    const preview = this.#store.getPreview(input.workProjectId);
    if (preview === null) throw notFound("preview");
    const event = this.#store.appendEvent({
      id: this.#newId(),
      type: "preview.failed",
      projectId: preview.projectId,
      actor,
      subjectId: preview.workProjectId,
      correlationId: preview.processId,
      data: { port: preview.port, exitCode: input.exitCode },
      createdAt: this.#timestamp(),
    });
    this.#emit([event]);
  }

  /** Whether Naru itself runs this process (a preview), not an agent. */
  isNaruProcess(processId: string): boolean {
    return this.#store.getSharedProcess(processId)?.agentSessionId === null;
  }

  /** The person turns a preview off; Naru starts it again only when someone starts it. */
  recordPreviewStopped(context: CommandContext, input: { readonly workProjectId: string }): void {
    if (context.actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only the person turns a preview off.");
    }
    this.#command(
      context,
      "preview.stop",
      input,
      "preview",
      (events) => {
        const preview = this.#store.getPreview(input.workProjectId);
        if (preview === null) throw notFound("preview");
        const now = this.#timestamp();
        this.#store.savePreview({ ...preview, stoppedAt: now, updatedAt: now });
        events.push({
          type: "preview.stopped",
          projectId: preview.projectId,
          subjectId: preview.workProjectId,
        });
        return preview.workProjectId;
      },
      (id) => id,
    );
  }

  /**
   * Projects where the person's words of the last day were not read by an orchestrator (AP-D069):
   * the conversation shows them unread, and Naru notices the stall like stopped work.
   */
  listProjectsWithUnreadWords(actor: Actor): string[] {
    if (actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only Naru checks for stalls.");
    }
    const since = new Date(Date.parse(this.#timestamp()) - 24 * 3_600_000).toISOString();
    return this.#store.listProjectsWithUnreadHumanWords(since);
  }

  /** Cleaned-up agents, for the person's screens to name them in old records (AP-D033). */
  listRetiredAgentSessions(actor: Actor): AgentSession[] {
    if (actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only the person reads cleaned-up agents.");
    }
    return this.#store.listRetiredAgentSessions();
  }

  /**
   * The person cleans up an agent that no longer runs (AP-D033): it leaves every list and cannot be
   * launched or messaged again; its instructions, events, tasks and runs stay.
   */
  retireAgentSession(
    context: CommandContext,
    input: { readonly agentSessionId: string },
  ): AgentSession {
    if (context.actor.kind !== "human") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only the person cleans up agents.");
    }
    return this.#command(
      context,
      "agent_session.retire",
      input,
      "agent_session",
      (events) => {
        const session = this.#requireAgentSession(input.agentSessionId);
        if (session.retiredAt) return session.id;
        if (!RETIRABLE_AGENT_STATUSES.has(session.status) || session.humanHoldSince !== null) {
          throw new AgentPlatformError(
            "AGENT_INVALID_STATE",
            "Only an agent that no longer runs and is not held can be cleaned up.",
          );
        }
        this.#store.retireAgentSession(session.id, this.#timestamp());
        events.push({
          type: "agent_session.updated",
          projectId: session.projectId,
          subjectId: session.id,
          data: { status: session.status, retired: true },
        });
        return session.id;
      },
      (id) => this.#requireAgentSession(id),
    );
  }

  /**
   * Cleans up several at once: every one is checked first, so a running agent in the list changes
   * nothing. Each item is its own idempotent command under a key derived from the request's.
   */
  cleanup(
    context: CommandContext,
    input: { readonly agentSessionIds: readonly string[]; readonly processIds: readonly string[] },
  ): { readonly agents: AgentSession[]; readonly processes: SharedProcess[] } {
    if (context.actor.kind !== "human") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only the person cleans up agents.");
    }
    for (const id of input.agentSessionIds) {
      const session = this.#requireAgentSession(id);
      if (
        !session.retiredAt &&
        (!RETIRABLE_AGENT_STATUSES.has(session.status) || session.humanHoldSince !== null)
      ) {
        throw new AgentPlatformError(
          "AGENT_INVALID_STATE",
          "Only agents that no longer run and are not held can be cleaned up.",
        );
      }
    }
    for (const id of input.processIds) {
      const process = this.#requireSharedProcess(id);
      if (
        !process.retiredAt &&
        (!RETIRABLE_PROCESS_STATUSES.has(process.status) || process.humanHoldSince !== null)
      ) {
        throw new AgentPlatformError(
          "AGENT_INVALID_STATE",
          "Only processes that have ended and are not held can be cleaned up.",
        );
      }
    }
    const item = (id: string): CommandContext => ({
      actor: context.actor,
      idempotencyKey: createHash("sha256")
        .update(context.idempotencyKey)
        .update("\0")
        .update(id)
        .digest("hex"),
    });
    return {
      agents: input.agentSessionIds.map((id) =>
        this.retireAgentSession(item(id), { agentSessionId: id }),
      ),
      processes: input.processIds.map((id) =>
        this.retireSharedProcess(item(id), { processId: id }),
      ),
    };
  }

  /** The person cleans up a shared process that has ended (AP-D033). */
  retireSharedProcess(
    context: CommandContext,
    input: { readonly processId: string },
  ): SharedProcess {
    if (context.actor.kind !== "human") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only the person cleans up processes.");
    }
    return this.#command(
      context,
      "shared_process.retire",
      input,
      "shared_process",
      (events) => {
        const process = this.#requireSharedProcess(input.processId);
        if (process.retiredAt) return process.id;
        if (!RETIRABLE_PROCESS_STATUSES.has(process.status) || process.humanHoldSince !== null) {
          throw new AgentPlatformError(
            "AGENT_INVALID_STATE",
            "Only a process that has ended and is not held can be cleaned up.",
          );
        }
        this.#store.retireSharedProcess(process.id, this.#timestamp());
        events.push({
          type: "shared_process.updated",
          projectId: process.projectId,
          subjectId: process.id,
          data: { status: process.status, retired: true },
        });
        return process.id;
      },
      (id) => this.#requireSharedProcess(id),
    );
  }

  /**
   * The agent that ran a process closes it once nobody needs it (AP-D041): it ended what ran in the
   * terminal first, so only the record leaves the lists here, as in the person's cleanup.
   */
  closeSharedProcess(
    context: CommandContext,
    input: { readonly processId: string },
  ): SharedProcess {
    return this.#command(
      context,
      "shared_process.close",
      input,
      "shared_process",
      (events) => {
        const process = this.authorizeSharedProcessStop(context.actor, input.processId);
        if (process.retiredAt) return process.id;
        if (process.humanHoldSince !== null) {
          throw new AgentPlatformError(
            "AGENT_HELD_BY_HUMAN",
            "The person holds this process; it stays until they return it.",
          );
        }
        if (!RETIRABLE_PROCESS_STATUSES.has(process.status)) {
          throw new AgentPlatformError(
            "AGENT_INVALID_STATE",
            "Stop the process before closing it.",
          );
        }
        this.#store.retireSharedProcess(process.id, this.#timestamp());
        events.push({
          type: "shared_process.updated",
          projectId: process.projectId,
          subjectId: process.id,
          data: { status: process.status, retired: true },
        });
        return process.id;
      },
      (id) => this.#requireSharedProcess(id),
    );
  }

  getHandoff(actor: Actor, handoffId: string): Handoff {
    const handoff = this.#requireHandoff(handoffId);
    this.#authorize(actor, "state.read", handoff.projectId);
    // The requesting agent read the person's answer (AP-D074).
    if (
      actor.kind === "agent" &&
      handoff.status === "resolved" &&
      handoff.requestedBy.kind === "agent" &&
      handoff.requestedBy.agentSessionId === actor.agentSessionId
    ) {
      this.#store.recordHandoffReceipt(
        actor.agentSessionId,
        [handoff.id],
        "read_at",
        this.#timestamp(),
      );
    }
    return handoff;
  }

  /**
   * The answers a turn of an agent started with (AP-D074): Naru delivered a wakeup that named the
   * resolution of its own requests and the runtime accepted the turn. Only Naru records this.
   */
  recordHandoffDeliveries(
    actor: Actor,
    input: { readonly agentSessionId: string; readonly handoffIds: readonly string[] },
  ): void {
    this.#requireSystem(actor);
    const own = input.handoffIds.filter((id) => {
      const handoff = this.#store.getHandoff(id);
      return (
        handoff?.status === "resolved" &&
        handoff.requestedBy.kind === "agent" &&
        handoff.requestedBy.agentSessionId === input.agentSessionId
      );
    });
    if (own.length === 0) return;
    this.#store.recordHandoffReceipt(input.agentSessionId, own, "delivered_at", this.#timestamp());
  }

  // Handoffs -------------------------------------------------------------------------------------

  requestHandoff(
    context: CommandContext,
    input: {
      readonly projectId: string | null;
      readonly kind: Handoff["kind"];
      readonly payload: HandoffPayload;
      /** The job it belongs to (AP-D050); Naru finds it when not given. */
      readonly jobGoalId?: string;
      /** The version the person checks: a draft of the requester's work place (AP-D079). */
      readonly draftId?: string;
    },
  ): Handoff {
    const agent = this.#authorize(context.actor, "handoff.request", input.projectId);
    return this.#command(
      context,
      "handoff.request",
      input,
      "handoff",
      (events) => {
        if (input.projectId !== null) this.#requireProject(input.projectId);
        const payload =
          input.kind === "terminal-control"
            ? this.#withOwnProcess(agent, input.projectId, input.payload)
            : input.payload;
        this.#checkHandoffPayload(input.projectId, payload);
        this.#checkHandoffDrafts(agent, input.draftId, payload);
        if (input.kind === "manual-test") this.#requireReviewedPiece(agent, payload);
        const handoff: Handoff = {
          id: this.#newId(),
          projectId: input.projectId,
          kind: input.kind,
          status: "open",
          requestedBy: context.actor,
          payload,
          resolution: null,
          jobGoalId: this.#handoffJob(
            agent,
            input.projectId,
            input.jobGoalId,
            input.payload.blockingTaskIds,
          ),
          round: 1,
          draftId: input.draftId ?? null,
          createdAt: this.#timestamp(),
          updatedAt: null,
          resolvedAt: null,
        };
        this.#store.insertHandoff(handoff);
        events.push({
          type: "handoff.requested",
          projectId: handoff.projectId,
          subjectId: handoff.id,
          data: { kind: handoff.kind, blockingTasks: input.payload.blockingTaskIds.length },
        });
        return handoff.id;
      },
      (id) => this.#requireHandoff(id),
    );
  }

  /**
   * A worker's check of its own piece goes to the person once the piece passed review (AP-D057):
   * the person sees work a reviewer already judged. Choosing between drafts is a question
   * (`product-decision`) and goes at once. Orchestrators check whole jobs and are not held here.
   */
  #requireReviewedPiece(agent: AgentSession | null, payload: HandoffPayload): void {
    if (agent === null || (agent.role !== "worker" && agent.role !== "specialist")) return;
    const own = new Set<string>(
      [agent.taskId ?? null, this.#store.findCurrentTaskForAgent(agent.id)?.id ?? null].filter(
        (id): id is string => id !== null,
      ),
    );
    for (const taskId of payload.blockingTaskIds) {
      if (this.#store.getTask(taskId)?.assigneeAgentSessionId === agent.id) own.add(taskId);
    }
    for (const taskId of own) {
      const reviews = this.#store.listReviews(taskId);
      const passed = (["correctness", "intent"] as const).every(
        (kind) => reviews.filter((review) => review.kind === kind).at(-1)?.verdict === "pass",
      );
      if (!passed) {
        throw new AgentPlatformError(
          "AGENT_INVALID_STATE",
          "The person checks a piece after its review passed. Put your task to review and ask " +
            "again once both reviews pass; to let the person choose between drafts, ask a " +
            "product-decision instead.",
        );
      }
    }
  }

  resolveHandoff(
    context: CommandContext,
    input: {
      readonly handoffId: string;
      readonly decision: string;
      readonly chosenOption?: string;
      /** The draft the person looked at (AP-D079). */
      readonly seenDraftId?: string;
    },
  ): Handoff {
    this.#requireHuman(context.actor);
    return this.#command(
      context,
      "handoff.resolve",
      input,
      "handoff",
      (events) => {
        const handoff = this.#requireHandoff(input.handoffId);
        this.#requireCurrentVersion(handoff, input.seenDraftId);
        const resolved: Handoff = {
          ...handoff,
          status: "resolved",
          resolution: {
            decision: input.decision,
            chosenOption: input.chosenOption ?? null,
            ...(input.seenDraftId === undefined ? {} : { seenDraftId: input.seenDraftId }),
          },
          resolvedAt: this.#timestamp(),
        };
        if (!this.#store.closeHandoff(resolved)) {
          throw new AgentPlatformError("AGENT_INVALID_STATE", "The handoff is no longer open.");
        }
        events.push({
          type: "handoff.resolved",
          projectId: handoff.projectId,
          subjectId: handoff.id,
          data: { kind: handoff.kind, chosenOption: input.chosenOption ?? null },
        });
        return handoff.id;
      },
      (id) => this.#requireHandoff(id),
    );
  }

  /**
   * The requesting agent's next round of its open request after the person's feedback (AP-D050):
   * the whole request again, with the same kind and job. The person closes it, not the agent.
   */
  updateHandoff(
    context: CommandContext,
    input: {
      readonly handoffId: string;
      readonly payload: HandoffPayload;
      /** The next round's version (AP-D079); the last one stays when not given. */
      readonly draftId?: string;
    },
  ): Handoff {
    const current = this.#requireHandoff(input.handoffId);
    const agent = this.#authorize(context.actor, "handoff.update", current.projectId);
    if (
      context.actor.kind !== "agent" ||
      current.requestedBy.kind !== "agent" ||
      current.requestedBy.agentSessionId !== context.actor.agentSessionId
    ) {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only the requester may update it.");
    }
    return this.#command(
      context,
      "handoff.update",
      input,
      "handoff",
      (events) => {
        const handoff = this.#requireHandoff(input.handoffId);
        const payload =
          handoff.kind === "terminal-control"
            ? this.#withOwnProcess(agent, handoff.projectId, input.payload)
            : input.payload;
        this.#checkHandoffPayload(handoff.projectId, payload);
        this.#checkHandoffDrafts(agent, input.draftId, payload);
        const updated: Handoff = {
          ...handoff,
          payload,
          round: (handoff.round ?? 1) + 1,
          draftId: input.draftId ?? handoff.draftId ?? null,
          updatedAt: this.#timestamp(),
        };
        if (!this.#store.updateOpenHandoff(updated)) {
          throw new AgentPlatformError("AGENT_INVALID_STATE", "The handoff is no longer open.");
        }
        events.push({
          type: "handoff.updated",
          projectId: handoff.projectId,
          subjectId: handoff.id,
          data: { kind: handoff.kind, round: updated.round ?? 1 },
        });
        return handoff.id;
      },
      (id) => this.#requireHandoff(id),
    );
  }

  /**
   * A terminal-control request carries its terminal (AP-D085). When its agent attached no process
   * and runs exactly one live process of its own in the request's project, Naru attaches that one,
   * so the person opens the terminal from the request. Naru's previews are never an agent's own.
   */
  #withOwnProcess(
    agent: AgentSession | null,
    projectId: string | null,
    payload: HandoffPayload,
  ): HandoffPayload {
    const attachments = payload.attachments ?? [];
    if (
      agent === null ||
      projectId === null ||
      attachments.some((attachment) => attachment.kind === "process") ||
      attachments.length >= HANDOFF_ATTACHMENT_LIMIT
    ) {
      return payload;
    }
    const previews = new Set(this.#store.listPreviews().map((preview) => preview.processId));
    const own = this.#store
      .listSharedProcesses({ projectId })
      .filter(
        (process) =>
          process.agentSessionId === agent.id &&
          (process.status === "starting" || process.status === "running") &&
          !previews.has(process.id),
      );
    if (own.length !== 1) return payload;
    return {
      ...payload,
      attachments: [...attachments, { kind: "process", processId: own[0]!.id }],
    };
  }

  /**
   * Closes the open terminal-control requests that attach a process the person handed back
   * (AP-D085). The answer says what happened; no option was chosen.
   */
  #closeTerminalRequests(processId: string, now: string, events: EventDraft[]): void {
    const process = this.#requireSharedProcess(processId);
    for (const handoff of this.#store.listOpenHandoffs(process.projectId)) {
      const attached = (handoff.payload.attachments ?? []).some(
        (attachment) => attachment.kind === "process" && attachment.processId === processId,
      );
      if (handoff.kind !== "terminal-control" || !attached) continue;
      const resolved: Handoff = {
        ...handoff,
        status: "resolved",
        resolution: { decision: "터미널을 돌려줬어요.", chosenOption: null },
        resolvedAt: now,
      };
      if (!this.#store.closeHandoff(resolved)) continue;
      events.push({
        type: "handoff.resolved",
        projectId: handoff.projectId,
        subjectId: handoff.id,
        data: { kind: handoff.kind, chosenOption: null, by: "hold-release" },
      });
    }
  }

  /** Blocking tasks and attached processes must be the handoff's project's (AP-D050). */
  #checkHandoffPayload(projectId: string | null, payload: HandoffPayload): void {
    for (const taskId of payload.blockingTaskIds) {
      if (projectId === null) {
        throw new AgentPlatformError("AGENT_SCOPE_DENIED", "Blocking tasks need a project.");
      }
      this.#requireTaskInProject(taskId, projectId);
    }
    for (const attachment of payload.attachments ?? []) {
      if (attachment.kind !== "process") continue;
      const process = this.#requireSharedProcess(attachment.processId);
      if (process.projectId !== projectId) throw notFound("shared process");
    }
  }

  /**
   * The job a handoff belongs to (AP-D050): the one named, else its first blocking task's, else
   * the job of the task its agent was started for, else the agent's only open job. Orchestrators
   * take many jobs, so only what they name or block counts.
   */
  #handoffJob(
    agent: AgentSession | null,
    projectId: string | null,
    named: string | undefined,
    blockingTaskIds: readonly string[],
  ): string | null {
    if (named !== undefined) {
      const { goal, tasks, delegations } = this.#jobWork(named);
      if (!this.#jobTouches(goal, tasks, delegations, projectId)) throw notFound("job");
      return goal.id;
    }
    const blocking = blockingTaskIds[0];
    if (blocking !== undefined) return this.#goalOfTask(blocking);
    if (agent === null || agent.role === "main-orchestrator") return null;
    // An orchestrator runs many jobs and names the one it asks for; with only one open job in its
    // project, the request is that job's (AP-D074), so it shows in that job's conversation.
    if (agent.role === "project-orchestrator") {
      const goals = this.#store
        .listHumanGoals(40)
        .filter((goal) => goal.scope.kind === "project" && goal.scope.projectId === projectId);
      const completed = new Set(
        this.#store
          .listJobStates(goals.map((goal) => goal.id))
          .filter((state) => state.completedAt)
          .map((state) => state.goalId),
      );
      const open = goals.filter((goal) => !completed.has(goal.id));
      return open.length === 1 ? open[0]!.id : null;
    }
    if (agent.taskId) {
      const goal = this.#goalOfTask(agent.taskId);
      if (goal !== null) return goal;
    }
    const goals = this.#store.listHumanGoals(40);
    const states = new Map(
      this.#store.listJobStates(goals.map((goal) => goal.id)).map((state) => [state.goalId, state]),
    );
    const open = goals.filter((goal) => !states.get(goal.id)?.completedAt);
    const work = this.#store.listGoalWork(open.map((goal) => goal.id));
    const mine = open.filter((goal) =>
      this.#jobAgentIds(
        work.tasks.filter((item) => item.goalId === goal.id).map((item) => item.task),
        work.delegations.filter((item) => item.goalId === goal.id).map((item) => item.instruction),
      ).has(agent.id),
    );
    return mine.length === 1 ? mine[0]!.id : null;
  }

  /** The person's goal a task serves, through rounds and delegations; null if none. */
  #goalOfTask(taskId: string): string | null {
    let instruction = this.#store.getInstruction(this.#requireTask(taskId).originInstructionId);
    for (let depth = 0; instruction !== null && depth < 4; depth += 1) {
      if (instruction.originUserInstructionId === null) {
        return instruction.author.kind === "human" ? instruction.id : null;
      }
      instruction = this.#store.getInstruction(instruction.originUserInstructionId);
    }
    return null;
  }

  cancelHandoff(context: CommandContext, input: { readonly handoffId: string }): Handoff {
    const handoff = this.#requireHandoff(input.handoffId);
    if (context.actor.kind === "agent") {
      this.#authorize(context.actor, "handoff.cancel", handoff.projectId);
      if (
        handoff.requestedBy.kind !== "agent" ||
        handoff.requestedBy.agentSessionId !== context.actor.agentSessionId
      ) {
        throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only the requester may cancel it.");
      }
    }
    return this.#command(
      context,
      "handoff.cancel",
      input,
      "handoff",
      (events) => {
        const current = this.#requireHandoff(input.handoffId);
        const cancelled: Handoff = {
          ...current,
          status: "cancelled",
          resolvedAt: this.#timestamp(),
        };
        if (!this.#store.closeHandoff(cancelled)) {
          throw new AgentPlatformError("AGENT_INVALID_STATE", "The handoff is no longer open.");
        }
        events.push({
          type: "handoff.cancelled",
          projectId: current.projectId,
          subjectId: current.id,
        });
        return current.id;
      },
      (id) => this.#requireHandoff(id),
    );
  }

  listOpenHandoffs(actor: Actor, projectId: string | null): Handoff[] {
    this.#authorize(actor, "state.read", projectId);
    return this.#store.listOpenHandoffs(projectId);
  }

  // Reviews, merge gate, artifacts ---------------------------------------------------------------

  submitReview(
    context: CommandContext,
    input: {
      readonly taskId: string;
      readonly runId?: string;
      readonly kind: Review["kind"];
      readonly verdict: Review["verdict"];
      readonly findings: string;
    },
  ): Review {
    const task = this.#requireTask(input.taskId);
    const agent = this.#authorize(context.actor, "review.submit", task.projectId);
    return this.#command(
      context,
      "review.submit",
      input,
      "review",
      (events) => {
        if (input.runId !== undefined && this.#requireRun(input.runId).taskId !== task.id) {
          throw new AgentPlatformError(
            "AGENT_INVALID_REFERENCE",
            "The run belongs to another task.",
          );
        }
        const review: Review = {
          id: this.#newId(),
          taskId: task.id,
          runId: input.runId ?? null,
          reviewerAgentSessionId: agent?.id ?? null,
          kind: input.kind,
          verdict: input.verdict,
          findings: input.findings,
          createdAt: this.#timestamp(),
        };
        this.#store.insertReview(review);
        events.push({
          type: "review.submitted",
          projectId: task.projectId,
          subjectId: review.id,
          correlationId: task.id,
          data: { kind: review.kind, verdict: review.verdict },
        });
        // A review that does not pass sends the task back to work (AP-D084), so the worker's next
        // move to review is a real change that wakes the orchestrator for the next review.
        if (review.verdict !== "pass") {
          this.#moveTask(task.id, { from: ["review"], to: "running", by: "review" }, events);
        }
        return review.id;
      },
      (id) => this.#requireReview(id, task.id),
    );
  }

  /**
   * INV-09 / A11: integration needs the latest correctness and intent reviews to pass and no open
   * handoff blocking the task. Passing tests alone never opens the gate.
   */
  mergeGate(actor: Actor, taskId: string): { readonly open: boolean; readonly reasons: string[] } {
    const task = this.#requireTask(taskId);
    this.#authorize(actor, "state.read", task.projectId);
    const reviews = this.#store.listReviews(task.id);
    const reasons: string[] = [];
    for (const kind of ["correctness", "intent"] as const) {
      const latest = reviews.filter((review) => review.kind === kind).at(-1);
      if (latest === undefined) reasons.push(`missing-${kind}-review`);
      else if (latest.verdict !== "pass") reasons.push(`${kind}-review-${latest.verdict}`);
    }
    const blocking = this.#store
      .listOpenHandoffs(task.projectId)
      .filter((handoff) => handoff.payload.blockingTaskIds.includes(task.id));
    for (const handoff of blocking) reasons.push(`open-handoff-${handoff.kind}`);
    return { open: reasons.length === 0, reasons };
  }

  // Workspace and merge (AP-D004 L5/L6, AP-D016) -------------------------------------------------

  /** Checked before Naru creates a worktree for a task; the worktree belongs to its project. */
  authorizeWorktree(actor: Actor, taskId: string): AgentTask {
    const task = this.#requireTask(taskId);
    this.#authorize(actor, "workspace.worktree", task.projectId);
    return task;
  }

  /** The worktree Naru already made for this task and branch (a retried create returns it). */
  findTaskWorktree(taskId: string, branch: string): AgentWorktree | null {
    return this.#store.findTaskWorktree(taskId, branch);
  }

  /**
   * Records a worktree Naru created and connected for a task. Its branch becomes the task's branch
   * artifact, which a later merge integrates.
   */
  recordWorktree(
    context: CommandContext,
    input: { readonly taskId: string; readonly worktreeProjectId: string; readonly branch: string },
  ): AgentWorktree {
    const task = this.authorizeWorktree(context.actor, input.taskId);
    return this.#command(
      context,
      "workspace.worktree",
      input,
      "worktree",
      (events) => {
        this.#requireProject(input.worktreeProjectId);
        const now = this.#timestamp();
        this.#store.insertWorktree({
          projectId: input.worktreeProjectId,
          parentProjectId: task.projectId,
          taskId: task.id,
          branch: input.branch,
          createdByAgentSessionId:
            context.actor.kind === "agent" ? context.actor.agentSessionId : null,
          createdAt: now,
        });
        const artifact: Artifact = {
          id: this.#newId(),
          taskId: task.id,
          runId: null,
          kind: "branch",
          reference: input.branch,
          summary: "Naru worktree",
          exitCode: null,
          createdAt: now,
        };
        this.#store.insertArtifact(artifact);
        events.push({
          type: "artifact.published",
          projectId: task.projectId,
          subjectId: artifact.id,
          correlationId: task.id,
          data: { kind: artifact.kind, exitCode: null },
        });
        return input.worktreeProjectId;
      },
      (id) => this.#requireWorktree(id),
    );
  }

  /**
   * What a merge may integrate: the task's latest branch artifact, and only while the merge gate
   * is open (both reviews pass, no open handoff blocks the task).
   */
  authorizeMerge(
    actor: Actor,
    taskId: string,
  ): { readonly task: AgentTask; readonly branch: string } {
    const task = this.#requireTask(taskId);
    this.#authorize(actor, "task.merge", task.projectId);
    const gate = this.mergeGate(actor, task.id);
    if (!gate.open) {
      throw new AgentPlatformError(
        "AGENT_INVALID_STATE",
        `The merge gate is closed: ${gate.reasons.join(", ")}.`,
      );
    }
    const branch = this.#store
      .listArtifacts(task.id)
      .filter((artifact) => artifact.kind === "branch")
      .at(-1)?.reference;
    if (branch === undefined) {
      throw new AgentPlatformError(
        "AGENT_INVALID_STATE",
        "The task has no branch artifact to merge.",
      );
    }
    return { task, branch };
  }

  /** Records the commit a merge produced as the task's artifact. */
  recordMerge(
    context: CommandContext,
    input: { readonly taskId: string; readonly commit: string; readonly summary: string },
  ): Artifact {
    const task = this.#requireTask(input.taskId);
    this.#authorize(context.actor, "task.merge", task.projectId);
    return this.#command(
      context,
      "task.merge",
      input,
      "artifact",
      (events) => {
        const artifact: Artifact = {
          id: this.#newId(),
          taskId: task.id,
          runId: null,
          kind: "commit",
          reference: input.commit,
          summary: input.summary,
          exitCode: null,
          createdAt: this.#timestamp(),
        };
        this.#store.insertArtifact(artifact);
        events.push({
          type: "artifact.published",
          projectId: task.projectId,
          subjectId: artifact.id,
          correlationId: task.id,
          data: { kind: artifact.kind, exitCode: null },
        });
        // Integrated work is done (AP-D084): the job counts it finished without another step.
        this.#moveTask(
          task.id,
          {
            from: ["pending", "ready", "running", "blocked", "review", "failed"],
            to: "done",
            by: "merge",
          },
          events,
        );
        return artifact.id;
      },
      (id) => this.#requireArtifact(id, task.id),
    );
  }

  /** An orchestrator may stop a working agent's turn in its project unless a person holds it. */
  authorizeInterrupt(actor: Actor, agentSessionId: string): AgentSession {
    const target = this.#requireAgentSession(agentSessionId);
    this.#authorize(actor, "agent.interrupt", target.projectId);
    if (target.role === "main-orchestrator" || target.role === "project-orchestrator") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Orchestrators are not interrupted.");
    }
    this.#assertNotHeld(actor, target.id);
    return target;
  }

  /** An agent may open a view Pane (files, docs) for the person in its own scope. */
  authorizePaneOpen(actor: Actor, projectId: string): void {
    this.#requireProject(projectId);
    this.#authorize(actor, "pane.open", projectId);
  }

  getTaskDetail(actor: Actor, taskId: string): AgentTaskDetail {
    const task = this.#requireTask(taskId);
    this.#authorize(actor, "state.read", task.projectId);
    return {
      task,
      runs: this.#store.listRuns(task.id),
      reviews: this.#store.listReviews(task.id),
      artifacts: this.#store.listArtifacts(task.id),
      mergeGate: this.mergeGate(actor, task.id),
    };
  }

  publishArtifact(
    context: CommandContext,
    input: {
      readonly taskId: string;
      readonly runId?: string;
      readonly kind: Artifact["kind"];
      readonly reference: string;
      readonly summary?: string;
      readonly exitCode?: number;
    },
  ): Artifact {
    const task = this.#requireTask(input.taskId);
    this.#authorize(context.actor, "artifact.publish", task.projectId);
    return this.#command(
      context,
      "artifact.publish",
      input,
      "artifact",
      (events) => {
        if (input.runId !== undefined && this.#requireRun(input.runId).taskId !== task.id) {
          throw new AgentPlatformError(
            "AGENT_INVALID_REFERENCE",
            "The run belongs to another task.",
          );
        }
        const artifact: Artifact = {
          id: this.#newId(),
          taskId: task.id,
          runId: input.runId ?? null,
          kind: input.kind,
          reference: input.reference,
          summary: input.summary ?? null,
          exitCode: input.exitCode ?? null,
          createdAt: this.#timestamp(),
        };
        this.#store.insertArtifact(artifact);
        events.push({
          type: "artifact.published",
          projectId: task.projectId,
          subjectId: artifact.id,
          correlationId: task.id,
          data: { kind: artifact.kind, exitCode: artifact.exitCode },
        });
        return artifact.id;
      },
      (id) => this.#requireArtifact(id, task.id),
    );
  }

  // Events ---------------------------------------------------------------------------------------

  /**
   * Whether an event is addressed to this agent: work delegated to it (an instruction to it, its
   * task, its project for a project orchestrator, global for the main orchestrator), a change to its
   * task, a review of it, its handoff answered, its hold or its process handed back (AP-D037).
   */
  eventConcernsAgent(event: AgentEvent, agentSessionId: string): boolean {
    const assignedTo = (taskId: string | null) =>
      taskId !== null && this.#store.getTask(taskId)?.assigneeAgentSessionId === agentSessionId;
    switch (event.type) {
      case "instruction.created": {
        const scope = this.#store.getInstruction(event.subjectId)?.scope;
        if (scope?.kind === "agent") return scope.agentSessionId === agentSessionId;
        if (scope?.kind === "task") return assignedTo(scope.taskId);
        // A project's instructions go to its orchestrator, global ones to the main orchestrator.
        if (scope?.kind === "project") {
          return this.leadProjectOrchestrator(scope.projectId)?.id === agentSessionId;
        }
        const agent = this.#store.getAgentSession(agentSessionId);
        return scope?.kind === "global" && agent?.role === "main-orchestrator";
      }
      case "task.created":
        return assignedTo(event.subjectId);
      case "task.updated":
        // A merged, finished task needs nothing more from its worker (AP-D084).
        return assignedTo(event.subjectId) && event.data.status !== "done";
      case "review.submitted":
        return assignedTo(event.correlationId);
      case "handoff.resolved":
      case "handoff.cancelled": {
        const requester = this.#store.getHandoff(event.subjectId)?.requestedBy;
        return requester?.kind === "agent" && requester.agentSessionId === agentSessionId;
      }
      case "agent_session.hold_released":
        return event.subjectId === agentSessionId;
      case "shared_process.hold_released":
        return this.#store.getSharedProcess(event.subjectId)?.agentSessionId === agentSessionId;
      // Its own process failed or was lost to a restart, e.g. the terminal a person was to type a
      // password into (AP-D074): the agent prepares it again.
      case "shared_process.updated":
        return (
          (event.data.status === "failed" || event.data.status === "unknown") &&
          this.#store.getSharedProcess(event.subjectId)?.agentSessionId === agentSessionId
        );
      default:
        return false;
    }
  }

  readEvents(
    actor: Actor,
    options: {
      readonly afterSeq: number;
      readonly projectId?: string;
      readonly limit?: number;
      readonly latest?: boolean;
    },
  ): AgentEvent[] {
    // A project agent that names no project reads its own; only global actors read everything.
    const scope = options.projectId ?? this.#actorProject(actor);
    const agent = this.#authorize(actor, "state.read", scope);
    const projectId = scope ?? agent?.projectId ?? undefined;
    return this.#store.readEvents({
      afterSeq: options.afterSeq,
      ...(projectId === undefined ? {} : { projectId }),
      limit: Math.min(options.limit ?? 100, NARU_AGENT_LIMITS.eventReadLimit),
      latest: options.latest === true,
    });
  }

  getCursor(consumerId: string): number {
    return this.#store.getCursor(consumerId);
  }

  advanceCursor(consumerId: string, seq: number): void {
    this.#store.advanceCursor(consumerId, seq);
  }

  // Internals ------------------------------------------------------------------------------------

  /** True when this actor already ran a command under the key (a retried request). */
  commandRecorded(actor: Actor, idempotencyKey: string): boolean {
    const actorKey = actor.kind === "agent" ? `agent:${actor.agentSessionId}` : actor.kind;
    return this.#store.findCommand(actorKey, idempotencyKey) !== null;
  }

  #command<T>(
    context: CommandContext,
    name: string,
    payload: unknown,
    resultType: string,
    work: (events: EventDraft[]) => string,
    read: (id: string) => T,
  ): T {
    const actorKey =
      context.actor.kind === "agent" ? `agent:${context.actor.agentSessionId}` : context.actor.kind;
    const fingerprint = createHash("sha256")
      .update(name)
      .update("\0")
      .update(JSON.stringify(payload))
      .digest("hex");
    const appended: AgentEvent[] = [];
    const resultId = this.#store.transaction(() => {
      const existing = this.#store.findCommand(actorKey, context.idempotencyKey);
      if (existing !== null) {
        if (existing.fingerprint !== fingerprint || existing.resultType !== resultType) {
          throw new AgentPlatformError(
            "AGENT_IDEMPOTENCY_CONFLICT",
            "The idempotency key was already used for a different command.",
          );
        }
        return existing.resultId;
      }
      const drafts: EventDraft[] = [];
      const id = work(drafts);
      const createdAt = this.#timestamp();
      for (const draft of drafts) {
        appended.push(
          this.#store.appendEvent({
            id: this.#newId(),
            type: draft.type,
            projectId: draft.projectId,
            actor: context.actor,
            subjectId: draft.subjectId,
            correlationId: draft.correlationId ?? null,
            data: draft.data ?? {},
            createdAt,
          }),
        );
      }
      this.#store.recordCommand({
        actorKey,
        idempotencyKey: context.idempotencyKey,
        fingerprint,
        resultType,
        resultId: id,
        createdAt,
      });
      return id;
    });
    this.#emit(appended);
    return read(resultId);
  }

  #emit(events: readonly AgentEvent[]): void {
    for (const event of events) {
      for (const listener of this.#listeners) {
        try {
          listener(event);
        } catch {
          // A failing subscriber must not undo a committed command; it can re-read by cursor.
        }
      }
    }
  }

  #instruction(
    input: Omit<Instruction, "id" | "forgottenAt" | "createdAt"> & { verbatim: string },
  ): Instruction {
    if (input.verbatim.trim().length === 0) {
      throw new AgentPlatformError("AGENT_INVALID_REFERENCE", "An instruction needs text.");
    }
    const instruction: Instruction = {
      ...input,
      id: this.#newId(),
      forgottenAt: null,
      createdAt: this.#timestamp(),
    };
    this.#store.insertInstruction(instruction);
    return instruction;
  }

  /** Returns the acting agent session (null for humans and the system). */
  #authorize(
    actor: Actor,
    command: AgentCommandName,
    projectId: string | null,
  ): AgentSession | null {
    if (actor.kind !== "agent") return null;
    const agent = this.#requireAgentSession(actor.agentSessionId);
    if (agent.status === "stopped" || agent.status === "failed") {
      throw new AgentPlatformError("AGENT_SCOPE_DENIED", "The agent session is no longer active.");
    }
    if (!AGENT_ROLE_COMMANDS[agent.role].includes(command)) {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", `Role ${agent.role} cannot ${command}.`);
    }
    // The main orchestrator is global; every other role is confined to its own project.
    if (agent.role !== "main-orchestrator" && !this.#inAgentProject(agent, projectId)) {
      throw new AgentPlatformError(
        "AGENT_SCOPE_DENIED",
        "The target is outside the agent's project.",
      );
    }
    if (
      agent.role === "main-orchestrator" &&
      command !== "state.read" &&
      command !== "instruction.delegate" &&
      command !== "agent_session.register" &&
      command !== "agent.spawn" &&
      command !== "handoff.request" &&
      command !== "handoff.cancel" &&
      command !== "handoff.update" &&
      command !== "job.report"
    ) {
      throw new AgentPlatformError(
        "AGENT_ROLE_DENIED",
        "The main orchestrator works through projects.",
      );
    }
    return agent;
  }

  /** The agent's project and the worktrees Naru made for it (AP-D016). */
  #inAgentProject(agent: AgentSession, projectId: string | null): boolean {
    if (projectId === agent.projectId) return true;
    return (
      projectId !== null &&
      agent.projectId !== null &&
      this.#store.getWorktree(projectId)?.parentProjectId === agent.projectId
    );
  }

  /**
   * Naru moves a task itself when its own record settles it (AP-D084): a review that does not pass,
   * a merge. Only from the given states; anything else is left as the agents set it.
   */
  #moveTask(
    taskId: string,
    move: {
      readonly from: readonly AgentTaskStatus[];
      readonly to: AgentTaskStatus;
      readonly by: "review" | "merge";
    },
    events: EventDraft[],
  ): void {
    const task = this.#requireTask(taskId);
    if (!move.from.includes(task.status)) return;
    const next: AgentTask = {
      ...task,
      status: move.to,
      revision: task.revision + 1,
      updatedAt: this.#timestamp(),
    };
    if (!this.#store.updateTask(next, task.revision)) {
      throw new AgentPlatformError("AGENT_REVISION_STALE", "The task changed; try again.");
    }
    events.push({
      type: "task.updated",
      projectId: next.projectId,
      subjectId: next.id,
      data: {
        status: next.status,
        previousStatus: task.status,
        revision: next.revision,
        by: move.by,
      },
    });
  }

  #authorizeTaskUpdate(
    actor: Actor,
    task: AgentTask,
    ownStatusOnly: boolean,
    status: AgentTaskStatus | undefined,
  ): AgentSession | null {
    if (actor.kind !== "agent") return null;
    const agent = this.#requireAgentSession(actor.agentSessionId);
    if (AGENT_ROLE_COMMANDS[agent.role].includes("task.update")) {
      return this.#authorize(actor, "task.update", task.projectId);
    }
    this.#authorize(actor, "task.update_own_status", task.projectId);
    const allowed: readonly string[] = WORKER_TASK_STATUSES;
    if (
      !ownStatusOnly ||
      task.assigneeAgentSessionId !== agent.id ||
      status === undefined ||
      !allowed.includes(status)
    ) {
      throw new AgentPlatformError(
        "AGENT_ROLE_DENIED",
        "A worker may only move its own task to running, blocked or review.",
      );
    }
    return agent;
  }

  #authorizeRunActor(actor: Actor, command: AgentCommandName, task: AgentTask, run: Run): void {
    const agent = this.#authorize(actor, command, task.projectId);
    if (agent === null || agent.role === "project-orchestrator") return;
    if (run.agentSessionId !== agent.id) {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only the run's own agent may report it.");
    }
  }

  #requireAssignable(actor: Actor, agentSessionId: string, projectId: string): void {
    this.#requireAgentSessionInProject(agentSessionId, projectId);
    this.#assertNotHeld(actor, agentSessionId);
  }

  #assertNotHeld(actor: Actor, agentSessionId: string): void {
    if (actor.kind !== "agent") return;
    if (this.#requireAgentSession(agentSessionId).humanHoldSince !== null) {
      throw new AgentPlatformError(
        "AGENT_HELD_BY_HUMAN",
        "A human is working with this agent; wait for the hold release event.",
      );
    }
  }

  #actorProject(actor: Actor): string | null {
    return actor.kind === "agent"
      ? this.#requireAgentSession(actor.agentSessionId).projectId
      : null;
  }

  #nativeRecipient(name: string): AgentSession {
    const prefix = /^naru-([0-9a-f]{12})$/u.exec(name)?.[1];
    const matches = prefix === undefined ? [] : this.#store.findAgentSessionsByIdPrefix(prefix);
    const recipient = matches.find((session) => nativeSessionName(session.id) === name);
    if (recipient === undefined || matches.length !== 1 || recipient.runtime !== "claude") {
      throw new AgentPlatformError("AGENT_NOT_FOUND", "Not a Naru-managed session.");
    }
    if (recipient.status === "stopped" || recipient.status === "failed") {
      throw new AgentPlatformError("AGENT_INVALID_STATE", "The recipient session has ended.");
    }
    return recipient;
  }

  /** INV-01: the sender's current task, else the latest user instruction in force for it. */
  #originFor(sender: AgentSession): string {
    const task = this.#store.findCurrentTaskForAgent(sender.id);
    if (task !== null) return task.originInstructionId;
    const latest = this.#store
      .listApplicableHumanInstructions({
        projectId: sender.projectId,
        taskId: null,
        agentSessionId: sender.id,
      })
      .at(-1);
    if (latest === undefined) {
      throw new AgentPlatformError(
        "AGENT_INVALID_REFERENCE",
        "No user instruction is in force for this agent; a message needs one to cite.",
      );
    }
    return latest.id;
  }

  #requireSharedProcess(id: string): SharedProcess {
    return this.#store.getSharedProcess(id) ?? throwNotFound("shared process");
  }

  #assertProcessWritable(process: SharedProcess): void {
    if (process.humanHoldSince !== null) {
      throw new AgentPlatformError(
        "AGENT_HELD_BY_HUMAN",
        "A person is using this process; wait for shared_process.hold_released.",
      );
    }
    if (process.status !== "running" && process.status !== "starting") {
      throw new AgentPlatformError("AGENT_INVALID_STATE", "The process is not running.");
    }
  }

  #requireSystem(actor: Actor): void {
    if (actor.kind !== "system") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only Naru's runtime reports this.");
    }
  }

  #requireSystemOrHuman(actor: Actor): void {
    if (actor.kind === "agent") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Agents cannot list this.");
    }
  }

  #requireHuman(actor: Actor): void {
    if (actor.kind !== "human") {
      throw new AgentPlatformError("AGENT_ROLE_DENIED", "Only the user may do this.");
    }
  }

  #assertScope(scope: InstructionScope): void {
    switch (scope.kind) {
      case "global":
        return;
      case "project":
        this.#requireProject(scope.projectId);
        return;
      case "task":
        this.#requireTaskInProject(scope.taskId, scope.projectId);
        return;
      case "agent": {
        const session = this.#requireAgentSession(scope.agentSessionId);
        if (session.retiredAt) throw retiredAgent();
        if (session.projectId !== scope.projectId) {
          throw new AgentPlatformError("AGENT_INVALID_REFERENCE", "Agent scope project mismatch.");
        }
        return;
      }
    }
  }

  #requireSupersedable(instructionId: string): void {
    const previous = this.#requireInstruction(instructionId);
    if (previous.author.kind !== "human") {
      throw new AgentPlatformError("AGENT_INVALID_REFERENCE", "Only human instructions supersede.");
    }
  }

  #requireOriginForProject(instructionId: string, projectId: string): void {
    const instruction = this.#requireInstruction(instructionId);
    const instructionProject = scopeProjectId(instruction.scope);
    if (instructionProject !== null && instructionProject !== projectId) {
      throw new AgentPlatformError(
        "AGENT_INVALID_REFERENCE",
        "The origin instruction belongs to another project.",
      );
    }
  }

  #requireProject(projectId: string): void {
    if (!this.#store.projectExists(projectId)) throw notFound("project");
  }

  #requireInstruction(id: string): Instruction {
    return this.#store.getInstruction(id) ?? throwNotFound("instruction");
  }

  #requireIntentContract(id: string): IntentContract {
    return this.#store.getIntentContract(id) ?? throwNotFound("intent contract");
  }

  #requirePlan(id: string): Plan {
    return this.#store.getPlan(id) ?? throwNotFound("plan");
  }

  #requirePlanInProject(id: string, projectId: string): void {
    if (this.#requirePlan(id).projectId !== projectId) throw notFound("plan");
  }

  #requireTask(id: string): AgentTask {
    return this.#store.getTask(id) ?? throwNotFound("task");
  }

  #requireTaskInProject(id: string, projectId: string): void {
    if (this.#requireTask(id).projectId !== projectId) throw notFound("task");
  }

  #requireRun(id: string): Run {
    return this.#store.getRun(id) ?? throwNotFound("run");
  }

  #requireAgentSession(id: string): AgentSession {
    return this.#store.getAgentSession(id) ?? throwNotFound("agent session");
  }

  #requireAgentSessionInProject(id: string, projectId: string): void {
    if (this.#requireAgentSession(id).projectId !== projectId) throw notFound("agent session");
  }

  #requireHandoff(id: string): Handoff {
    return this.#store.getHandoff(id) ?? throwNotFound("handoff");
  }

  #requireReview(id: string, taskId: string): Review {
    return (
      this.#store.listReviews(taskId).find((review) => review.id === id) ?? throwNotFound("review")
    );
  }

  #requireWorktree(projectId: string): AgentWorktree {
    return this.#store.getWorktree(projectId) ?? throwNotFound("worktree");
  }

  #requireArtifact(id: string, taskId: string): Artifact {
    return (
      this.#store.listArtifacts(taskId).find((artifact) => artifact.id === id) ??
      throwNotFound("artifact")
    );
  }

  #timestamp(): string {
    return this.#now().toISOString();
  }
}

const CAPABILITY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Instructions one conversation view reads: the newest, enough for a long-running agent. */
const CONVERSATION_INSTRUCTIONS = 200;
/** The person's words outside an open job's work that an agent still reads (AP-D044). */
const RECENT_WORDS = 20;
/** Characters of paths one outside change keeps (AP-D071); the rest is only counted. */
const OUTSIDE_CHANGE_PATH_CHARACTERS = 200;

interface InstructionTarget {
  readonly projectId: string | null;
  readonly taskId?: string;
  readonly agentSessionId?: string;
}

/** The `--name` Naru gives a managed Claude session; recipients are resolved from it (AP-D015). */
export function nativeSessionName(agentSessionId: string): string {
  return `naru-${agentSessionId.replaceAll("-", "").slice(0, 12)}`;
}

function nativeBodyDigest(text: string): string {
  return createHash("sha256").update(text.replace(/\s+/gu, " ").trim()).digest("hex");
}

/** `<cross-session-message from="uds:…/<pid>.sock" …>body</cross-session-message>` (V06, V06b). */
export function parseCrossSessionPrompt(
  prompt: string,
): { readonly pid: number | null; readonly name: string | null; readonly body: string } | null {
  const match = /^<cross-session-message\s+([^>]*)>([\s\S]*)<\/cross-session-message>\s*$/u.exec(
    prompt.trim(),
  );
  if (match === null) return null;
  const attributes = match[1]!;
  const pid = /\bfrom="uds:[^"]*?(\d+)\.sock"/u.exec(attributes)?.[1];
  const name = /\bfrom-name="([^"]*)"/u.exec(attributes)?.[1];
  return {
    pid: pid === undefined ? null : Number(pid),
    name: name ?? null,
    body: match[2]!.trim(),
  };
}

function capabilityDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function instructionCreated(instruction: Instruction): EventDraft {
  return {
    type: "instruction.created",
    projectId: scopeProjectId(instruction.scope),
    subjectId: instruction.id,
    correlationId: instruction.originUserInstructionId,
    data: {
      scope: instruction.scope.kind,
      author: instruction.author.kind,
      channel: instruction.channel,
      supersedes: instruction.supersedesId,
    },
  };
}

function scopeProjectId(scope: InstructionScope): string | null {
  return scope.kind === "global" ? null : scope.projectId;
}

function isFinished(status: Run["status"]): boolean {
  return status === "succeeded" || status === "failed" || status === "cancelled";
}

const ROLE_ORDER: readonly AgentRole[] = [
  "main-orchestrator",
  "project-orchestrator",
  "worker",
  "reviewer",
  "specialist",
];

/** Lower rank = higher authority; workers, reviewers and specialists are peers below orchestrators. */
function roleRank(role: AgentRole): number {
  return Math.min(ROLE_ORDER.indexOf(role), 2);
}

function notFound(what: string): AgentPlatformError {
  return new AgentPlatformError("AGENT_NOT_FOUND", `The ${what} was not found.`);
}

function throwNotFound(what: string): never {
  throw notFound(what);
}

/** Task states with work still to do; a job completes only without them (AP-D036). */
const HUMAN_ACTOR: Actor = { kind: "human" };

const OPEN_TASK_STATUSES: ReadonlySet<AgentTask["status"]> = new Set([
  "pending",
  "ready",
  "running",
  "blocked",
  "review",
]);

/** States in which an agent or process no longer runs, so the person may clean it up (AP-D033). */
const RETIRABLE_AGENT_STATUSES: ReadonlySet<AgentSession["status"]> = new Set([
  "stopped",
  "failed",
  "unknown",
]);
const RETIRABLE_PROCESS_STATUSES: ReadonlySet<SharedProcess["status"]> = new Set([
  "exited",
  "failed",
  "stopped",
  "unknown",
]);

function retiredAgent(): AgentPlatformError {
  return new AgentPlatformError("AGENT_INVALID_STATE", "This agent was cleaned up.");
}

/** What completing a job would clean up (AP-D036). */
/** A job's Panes in one project, for its job workspace (AP-D049). */
export interface JobWorkspaceMembers {
  readonly goalId: string;
  /** The goal's first line, as a workspace name. */
  readonly name: string;
  readonly agentPaneIds: readonly string[];
  readonly processPaneIds: readonly string[];
}

const JOB_WORKSPACE_NAME_LIMIT = 60;

/** The first non-empty line of a goal, within the workspace name limit. */
export function jobWorkspaceName(verbatim: string): string {
  const line =
    verbatim
      .split(/\r?\n/u)
      .map((part) => part.trim().replace(/\s+/gu, " "))
      .find((part) => part !== "") ?? "";
  if (line === "") return "맡긴 일";
  const characters = Array.from(line);
  if (line.length <= JOB_WORKSPACE_NAME_LIMIT) return line;
  let name = "";
  for (const character of characters) {
    if (name.length + character.length > JOB_WORKSPACE_NAME_LIMIT - 1) break;
    name += character;
  }
  return `${name.trimEnd()}…`;
}

export interface JobCompletionPlan {
  readonly goal: Instruction;
  readonly openTasks: number;
  readonly agents: readonly {
    readonly agent: AgentSession;
    /** Why it stays: a person holds it, or open work outside this job needs it. */
    readonly keep: "held" | "other-work" | null;
  }[];
  readonly worktrees: readonly {
    readonly worktree: AgentWorktree;
    readonly task: AgentTask;
    /** The merge commit, when the task was merged. */
    readonly mergeCommit: string | null;
  }[];
}

/** A decision the person made on what an agent asked; its chat shows it as their words (AP-D035). */
export type AgentDecision =
  | {
      readonly kind: "handoff";
      readonly id: string;
      readonly question: string;
      readonly decision: string;
      readonly chosenOption: string | null;
      readonly at: string;
    }
  | {
      readonly kind: "contract";
      readonly id: string;
      readonly version: number;
      readonly at: string;
    };

/** One goal the person handed over and the work it became (AP-D034). */
export interface AgentJob {
  readonly goal: Instruction;
  readonly projectIds: readonly string[];
  /** When an orchestrator first passed it on. */
  readonly delegatedAt: string | null;
  /** What the person asked in later rounds, after reopening it (AP-D036) or its result (AP-D052). */
  readonly followUps: readonly Instruction[];
  /** The person's other words in its conversation, which start no round (AP-D069). */
  readonly replies: readonly Instruction[];
  readonly round: number;
  /** When the person completed it; null while open (AP-D036). */
  readonly completedAt: string | null;
  /** The agents its completion cleaned up; reopening resumes them. */
  readonly cleanedUpAgentSessionIds: readonly string[];
  /** The orchestrator's result report for this round; null until it reports (AP-D052). */
  readonly report: JobReport | null;
  /** When Naru or the person asked for this round's report; null if nobody asked. */
  readonly reportRequestedAt: string | null;
  readonly tasks: readonly {
    readonly task: AgentTask;
    /** The latest verdict of each review kind. */
    readonly reviews: Partial<
      Record<Review["kind"], { readonly verdict: Review["verdict"]; readonly at: string }>
    >;
    readonly latestRun: Run | null;
  }[];
}

/** One decision a result report asks the person (AP-D052). */
export interface JobDecisionInput {
  readonly question: string;
  readonly context?: string;
  readonly options: readonly { readonly label: string; readonly description: string }[];
  /** The label of the option the orchestrator recommends. */
  readonly recommended: string;
}

/** Where to check, as the reporting agent gives it; Naru adds a process's address. */
export type JobReportCheckInput =
  | {
      readonly kind: "process";
      readonly processId: string;
      readonly path?: string;
      /** Where the person opens it (AP-D053); the internal network unless the project needs else. */
      readonly openOn?: "lan" | "localhost" | "tailscale";
      readonly note?: string;
    }
  | { readonly kind: "url"; readonly url: string; readonly note?: string }
  | { readonly kind: "command"; readonly command: string; readonly note?: string }
  | { readonly kind: "file"; readonly path: string; readonly note?: string };

/** The check as recorded: the agent's choice with the address Naru made and who can open it. */
function reportCheck(
  check: JobReportCheckInput,
  checked: { readonly url: string | null; readonly reach: JobReportReach | null },
): unknown {
  const note = check.note === undefined ? {} : { note: check.note };
  switch (check.kind) {
    case "process":
      return {
        kind: "process",
        processId: check.processId,
        ...(check.path === undefined ? {} : { path: check.path }),
        url: checked.url,
        reach: checked.reach,
        ...note,
      };
    case "url":
      return { kind: "url", url: check.url, reach: checked.reach, ...note };
    case "command":
      return { kind: "command", command: check.command, ...note };
    case "file":
      return { kind: "file", path: check.path, ...note };
  }
}

export interface JobReportInput {
  readonly goalId: string;
  readonly summary: string;
  readonly check: JobReportCheckInput;
  readonly testFlow: readonly JobTestStep[];
  readonly changed: readonly string[];
  readonly verified: readonly string[];
  readonly notes: readonly string[];
  readonly decisions: readonly JobDecisionInput[];
}

/** Everything a job left, for the result screen (AP-D052). */
/** A job as its conversation (AP-D069). */
export interface JobConversation {
  readonly job: AgentJob;
  /** The person's words in the job, oldest first: the goal, later rounds and replies. */
  readonly words: readonly Instruction[];
  /** What the job's agents said to the person, oldest first. */
  readonly messages: readonly JobMessage[];
  /**
   * The job's questions and checks, open or answered, oldest first (AP-D050); they show in the
   * conversation where they were asked, with their buttons (AP-D056).
   */
  readonly handoffs: readonly Handoff[];
  /** The orchestrator's result reports, one per round, oldest first (AP-D052). */
  readonly reports: readonly JobReport[];
  /** Changes to its projects outside its agents' turns (AP-D071), oldest first. */
  readonly outsideChanges: readonly AgentEvent[];
  /** Whom each of the person's words reached and who read it. */
  readonly receipts: readonly InstructionReceipt[];
  /** When the person's answers to its requests reached the requesting agents (AP-D074). */
  readonly handoffReceipts: readonly HandoffReceipt[];
  /** What its orchestrator asked other projects, verbatim, oldest first (AP-D077). */
  readonly requests: readonly Instruction[];
  /** Who the person's words go to now: the project's orchestrator. */
  readonly recipientAgentSessionIds: readonly string[];
  /** Other projects' orchestrators that joined the job; the person names them to reach them. */
  readonly joinedAgentSessionIds: readonly string[];
  /**
   * The agents its work went to (AP-D085): its tasks' assignees, the agents started for them,
   * those given work in it by name and those that reviewed it.
   */
  readonly memberAgentSessionIds: readonly string[];
  /** The agents named above, including cleaned-up ones, for their names. */
  readonly agents: readonly AgentSession[];
}

export interface JobRecord {
  readonly job: AgentJob;
  readonly delegations: readonly Instruction[];
  readonly plans: readonly Plan[];
  readonly tasks: readonly AgentTaskDetail[];
  readonly handoffs: readonly Handoff[];
  readonly reports: readonly JobReport[];
}

export interface JobAwaitingReport {
  readonly goalId: string;
  readonly round: number;
  readonly projectIds: readonly string[];
  /** When its last task last changed. */
  readonly settledAt: string;
}
