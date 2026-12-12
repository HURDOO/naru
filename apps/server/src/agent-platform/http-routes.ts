import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  AgentApprovalResponseRequestSchema,
  AgentEventsQuerySchema,
  AgentInterruptRequestSchema,
  AgentTurnRequestSchema,
  ApproveIntentContractRequestSchema,
  CleanupAgentsRequestSchema,
  CompleteJobRequestSchema,
  CreateHumanInstructionRequestSchema,
  FollowUpJobRequestSchema,
  CreateManagedAgentRequestSchema,
  IdempotentRequestSchema,
  ReopenJobRequestSchema,
  ResolveHandoffRequestSchema,
  SetAgentHoldRequestSchema,
  SetProcessHoldRequestSchema,
  SendHandoverRequestSchema,
  SetRoleLineRequestSchema,
  type Actor,
  type AgentApprovalDecision,
  type AgentRuntimeState,
  type AgentSession,
  type Handoff,
  type SharedProcess,
  type WorkDraft,
} from "@naru/contracts/naru-agent/v1";
import {
  AgentHistoryReadSchema,
  AgentHistoryWindowSchema,
  type AgentHistoryWindow,
} from "@naru/contracts/naru-agent/v1/history";
import { JobReplyToRequestSchema } from "@naru/contracts/naru-agent/v1/reply";
import type { HistoryRead } from "../agent-runtime/history-window.js";
import type { JobLifecycle } from "../agent-runtime/jobs.js";
import { SupervisorError } from "../agent-runtime/supervisor.js";
import type { WriterKind } from "../agent-runtime/writer-gate.js";
import { AgentPlatformError, type AgentPlatformCore } from "./core.js";

const HUMAN: Actor = { kind: "human" };
const IdParamsSchema = z.strictObject({ id: z.string().uuid() });
const ProjectQuerySchema = z.strictObject({ projectId: z.string().uuid().optional() });
const ApprovalParamsSchema = z.strictObject({
  id: z.string().uuid(),
  requestId: z.string().min(1).max(200),
});
const EmptyBodySchema = z.strictObject({}).optional();

/** The managed agent runtime (ManagedAgentSupervisor) as the browser routes use it. */
export interface AgentRuntimeControl {
  launch(agentSessionId: string, options?: { readonly hostProjectId?: string }): Promise<void>;
  stop(agentSessionId: string): void;
  runtimeState(agentSessionId: string): AgentRuntimeState;
  assertWriter(
    agentSessionId: string,
    writer: WriterKind,
    generation: number,
    kind: "turn" | "interrupt" | "approval-response",
  ): void;
  sendTurn(agentSessionId: string, text: string, writer: WriterKind, generation: number): void;
  /** A person's Chat turn: a reply, held or not (AP-D048). */
  sendTurnAsPerson(agentSessionId: string, text: string, generation: number): void;
  interrupt(agentSessionId: string, writer: WriterKind, generation: number): void;
  /** A person stops the running turn from Chat, held or not (AP-D048). */
  interruptAsPerson(agentSessionId: string, generation: number): void;
  respondApproval(
    agentSessionId: string,
    requestId: string,
    decision: AgentApprovalDecision,
    writer: WriterKind,
    generation: number,
  ): void;
  /** The person answers whoever writes the conversation (AP-D017). */
  respondApprovalAsPerson(
    agentSessionId: string,
    requestId: string,
    decision: AgentApprovalDecision,
  ): void;
  readHistoryWindow(agentSessionId: string, read: HistoryRead): Promise<AgentHistoryWindow>;
  switchWriter(agentSessionId: string, to: WriterKind, interrupt: boolean): Promise<unknown>;
}

/** Shared processes (SharedProcessRuntime) as the browser routes use them. */
/** Where a draft's picture is (AP-D078); null when it has none. */
export interface WorkDraftPictures {
  picturePath(draft: WorkDraft): string | null;
}

const DraftsQuerySchema = z.strictObject({ workProjectId: z.string().uuid() });
const DraftStarRequestSchema = z.strictObject({
  starred: z.boolean(),
  idempotencyKey: z.string().uuid(),
});

/** Work places' previews (AP-D073), as the person's screens list and control them. */
export interface WorkPreviewControl {
  list(): Promise<unknown[]>;
  restart(workProjectId: string): Promise<unknown>;
  stop(workProjectId: string): Promise<unknown>;
  /** Ends a worktree's preview before completing its job removes the worktree. */
  endWorkPlace(workProjectId: string): Promise<void>;
}

export interface SharedProcessControl {
  setHold(
    context: { readonly actor: Actor; readonly idempotencyKey: string },
    processId: string,
    held: boolean,
    reason: "takeover" | "release",
  ): Promise<SharedProcess>;
  stop(actor: Actor, processId: string): Promise<SharedProcess>;
}

export interface AgentRouteGuards {
  /** Gateway or app session; required for every read. */
  readonly requireSession: (request: FastifyRequest) => void;
  /** Origin and CSRF checks for mutations. */
  readonly requireUnsafeRequest: (request: FastifyRequest) => void;
  /** The human device lease (AP-D005 first layer); agents never pass through these routes. */
  readonly requireSurfaceController: (request: FastifyRequest) => void;
}

/** Browser routes for the user (human actor). Agents use the MCP socket instead. */
export function registerAgentPlatformRoutes(
  app: FastifyInstance,
  core: AgentPlatformCore,
  guards: AgentRouteGuards,
  runtime?: AgentRuntimeControl,
  processes?: SharedProcessControl,
  noteHumanInput?: (target: { readonly agentSessionId: string }) => void,
  /** Names the person gave to agents' Panes (AP-D029), so every screen shows the same name. */
  customPaneTitles?: (paneIds: readonly string[]) => Readonly<Record<string, string>>,
  /** Removes a Pane whose agent or process was cleaned up, ending anything left in it. */
  removePane?: (paneId: string) => Promise<void>,
  /** Completing and reopening jobs (AP-D036). */
  jobs?: JobLifecycle,
  /** Work places' previews (AP-D073). */
  previews?: WorkPreviewControl,
  /** Work places' drafts' pictures (AP-D078). */
  drafts?: WorkDraftPictures,
): void {
  const mutate = (request: FastifyRequest): void => {
    guards.requireUnsafeRequest(request);
    guards.requireSurfaceController(request);
  };
  const requireJobs = (): JobLifecycle => {
    if (jobs === undefined) {
      throw new AgentPlatformError("AGENT_RUNTIME_UNAVAILABLE", "Jobs cannot be completed here.");
    }
    return jobs;
  };
  const requirePreviews = (): WorkPreviewControl => {
    if (previews === undefined) {
      throw new AgentPlatformError("AGENT_RUNTIME_UNAVAILABLE", "Previews do not run here.");
    }
    return previews;
  };
  const pendingApprovals = (agents: readonly AgentSession[]) =>
    runtime === undefined
      ? []
      : agents.filter(isManaged).flatMap((agent) => {
          try {
            return runtime
              .runtimeState(agent.id)
              .pendingApprovals.map((approval) => ({ agentSessionId: agent.id, ...approval }));
          } catch {
            return []; // not running: nothing can be waiting
          }
        });

  app.get("/api/agent/overview", (request) => {
    guards.requireSession(request);
    return core.getOverview(HUMAN);
  });

  /** Agents whose turn runs now and the tool call it makes, from the runtime (AP-D034). */
  const working = (agents: readonly AgentSession[]) =>
    runtime === undefined
      ? []
      : agents.filter(isManaged).flatMap((agent) => {
          try {
            const state = runtime.runtimeState(agent.id);
            return state.turnActive
              ? [
                  {
                    agentSessionId: agent.id,
                    turnStartedAt: state.turnStartedAt ?? null,
                    activity: state.activity ?? null,
                  },
                ]
              : [];
          } catch {
            return [];
          }
        });

  const projectBoard = (id: string) => {
    const agents = core.listAgentSessions(HUMAN, id);
    const stall = core.projectProgress(id).stall;
    return {
      ...core.getProjectState(HUMAN, id),
      pendingIntentContract: core.getPendingIntentContract(HUMAN, id),
      agents,
      // What managed agents wait for the person to allow, for the Inbox (AP-D017).
      pendingApprovals: pendingApprovals(agents),
      processes: core.listSharedProcesses(HUMAN, id),
      working: working(agents),
      // Shown to the person once Naru woke the orchestrator and it still did not move (AP-D034).
      stall: stall?.stage === "person" ? stall : null,
    };
  };

  app.get("/api/agent/projects/:id", (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    return {
      ...projectBoard(id),
      instructions: core.getApplicableInstructions(HUMAN, { projectId: id }),
    };
  });

  /**
   * Every project with agent work in one read, for the control room (AP-D022): what the project
   * view shows except the instruction text, plus the global agents and what waits for the person.
   */
  app.get("/api/agent/board", (request) => {
    guards.requireSession(request);
    const overview = core.getOverview(HUMAN);
    const projects = overview.projects.flatMap(({ projectId }) => {
      try {
        return [{ projectId, ...projectBoard(projectId) }];
      } catch (error) {
        // A project removed while this read ran has nothing left to show.
        if (error instanceof AgentPlatformError && error.code === "AGENT_NOT_FOUND") return [];
        throw error;
      }
    });
    const paneIds = [...projects.flatMap((project) => project.agents), ...overview.globalAgents]
      .map((agent) => agent.paneId)
      .filter((paneId): paneId is string => paneId !== null);
    return {
      projects,
      globalAgents: overview.globalAgents,
      openHandoffs: overview.openHandoffs,
      globalPendingApprovals: pendingApprovals(overview.globalAgents),
      globalWorking: working(overview.globalAgents),
      paneNames: customPaneTitles?.(paneIds) ?? {},
      // Cleaned-up agents still name the tasks and runs they did (AP-D033).
      retiredAgents: core.listRetiredAgentSessions(HUMAN),
    };
  });

  /**
   * "꺼진 에이전트 정리" (AP-D033): agents and processes that no longer run leave the lists, and
   * their Panes are removed. Records stay.
   */
  app.post("/api/agent/cleanup", async (request) => {
    mutate(request);
    const input = CleanupAgentsRequestSchema.parse(request.body);
    const cleaned = core.cleanup(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      { agentSessionIds: input.agentSessionIds, processIds: input.processIds },
    );
    let panesKept = 0;
    for (const paneId of [...cleaned.agents, ...cleaned.processes].map((item) => item.paneId)) {
      if (paneId === null || removePane === undefined) continue;
      try {
        await removePane(paneId);
      } catch {
        panesKept += 1; // the record is cleaned up; the person can still close the Pane
      }
    }
    return { ...cleaned, panesKept };
  });

  /** "오케스트레이터에게 확인시키기" (AP-D034): the person asks the orchestrator to look again. */
  app.post("/api/agent/projects/:id/nudge", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = IdempotentRequestSchema.parse(request.body);
    const current = core.projectProgress(id).stall;
    return core.recordStall(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      {
        projectId: id,
        stage: "orchestrator",
        cause: current?.cause ?? "no-activity",
        taskId: current?.taskId ?? null,
        minutes: current?.minutes ?? 0,
      },
    );
  });

  /** "맡긴 일" (AP-D034): the person's goals and the tasks they became. */
  app.get("/api/agent/jobs", (request) => {
    guards.requireSession(request);
    return { jobs: core.listJobs(HUMAN) };
  });

  /** What completing a job would clean up, for the person to check first (AP-D036). */
  app.get("/api/agent/jobs/:id/completion", (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    return requireJobs().preview(id);
  });

  /** The person completes a job: its workers and reviewers and merged worktrees are cleaned up. */
  app.post("/api/agent/jobs/:id/complete", async (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = CompleteJobRequestSchema.parse(request.body);
    return requireJobs().complete(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      id,
      input.keepAgentSessionIds,
    );
  });

  /** The person reopens a completed job with what to do next; its sessions resume. */
  app.post("/api/agent/jobs/:id/reopen", async (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = ReopenJobRequestSchema.parse(request.body);
    return requireJobs().reopen(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      id,
      input.verbatim,
    );
  });

  /** Everything a job left, for the person to read before completing it (AP-D052). */
  app.get("/api/agent/jobs/:id/record", (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    return core.getJobRecord(HUMAN, id);
  });

  /** The person asks for changes to an open job after reading its result (AP-D052). */
  app.post("/api/agent/jobs/:id/follow-up", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = FollowUpJobRequestSchema.parse(request.body);
    return core.followUpJob(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      { goalId: id, verbatim: input.verbatim },
    );
  });

  /** Every work place's preview with its address and whether it is behind (AP-D073). */
  app.get("/api/agent/previews", async (request) => {
    guards.requireSession(request);
    return { previews: previews === undefined ? [] : await previews.list() };
  });

  /** The person starts a preview again with its own command. */
  app.post("/api/agent/previews/:id/restart", async (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    IdempotentRequestSchema.parse(request.body);
    return requirePreviews().restart(id);
  });

  /** The person turns a preview off; Naru does not start it again until someone starts it. */
  app.post("/api/agent/previews/:id/stop", async (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    IdempotentRequestSchema.parse(request.body);
    return requirePreviews().stop(id);
  });

  /** What the agents in the person's own Panes proposed to hand over, waiting (AP-D075). */
  app.get("/api/agent/handovers", (request) => {
    guards.requireSession(request);
    const projects = new Map(
      core.listProjects(HUMAN).map((project) => [project.projectId, project.name]),
    );
    // Who it goes to, as the person reads it: the project, or the agent's `project-word`.
    const to = (handover: { projectId: string | null; agentSessionId: string | null }) => {
      const project = projects.get(handover.projectId ?? "") ?? "";
      if (handover.agentSessionId === null) return project;
      const word = core.getAgentSession(HUMAN, handover.agentSessionId).nameWord;
      return word ? `${project}-${word}` : project;
    };
    return {
      handovers: core
        .listPendingHandovers(HUMAN)
        .map((handover) => ({ ...handover, to: to(handover) })),
    };
  });

  /**
   * The person sends a handover from the bar over their Pane, as written or edited. A goal for a
   * project needs its orchestrator running, as the control room's 맡기기 does; words to an agent
   * that is down start it again.
   */
  app.post("/api/agent/handovers/:id/send", async (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = SendHandoverRequestSchema.parse(request.body);
    const runtimeKind = core.handoverRuntime(HUMAN, id);
    const sent = core.sendHandover(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      { handoverId: id, text: input.text },
    );
    const control = runtime;
    if (control !== undefined) {
      const { handover } = sent;
      let target =
        handover.kind === "ask"
          ? core.leadProjectOrchestrator(handover.projectId!)
          : core.getAgentSession(HUMAN, handover.agentSessionId!);
      if (handover.kind === "ask" && (target === null || target.retiredAt)) {
        target = core.registerAgentSession(
          { actor: HUMAN, idempotencyKey: randomUUID() },
          {
            projectId: handover.projectId,
            role: "project-orchestrator",
            runtime: runtimeKind,
            native: false,
            observation: "transcript",
            conversationWriter: "orchestrator",
          },
        );
      }
      if (
        target !== null &&
        !target.retiredAt &&
        (target.status === "stopped" ||
          target.status === "failed" ||
          target.status === "unknown" ||
          target.status === "starting")
      ) {
        const id = target.id;
        await runtimeCall(() => control.launch(id, {})).catch(() => undefined);
      }
    }
    return sent;
  });

  /** The person drops a handover; nothing of it becomes their words. */
  app.post("/api/agent/handovers/:id/drop", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    IdempotentRequestSchema.parse(request.body);
    return core.dropHandover(HUMAN, id);
  });

  /** The conversations the person opened in Panes, named, for the conversation map (AP-D080). */
  app.get("/api/agent/conversations", (request) => {
    guards.requireSession(request);
    return { panes: core.listPaneConversations(HUMAN) };
  });

  /** The person writes or clears an agent's one-line role. */
  app.put("/api/agent/sessions/:id/role-line", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const { roleLine } = SetRoleLineRequestSchema.parse(request.body);
    core.setRoleLine(HUMAN, { agentSessionId: id }, roleLine);
    return core.getAgentSession(HUMAN, id);
  });

  /** The person writes or clears the one-line role of a conversation they opened. */
  app.put("/api/agent/conversations/:id/role-line", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const { roleLine } = SetRoleLineRequestSchema.parse(request.body);
    core.setRoleLine(HUMAN, { paneId: id }, roleLine);
    return { panes: core.listPaneConversations(HUMAN) };
  });

  /** What was said to the person's own conversations, waiting over their Panes. */
  app.get("/api/agent/pane-messages", (request) => {
    guards.requireSession(request);
    return { messages: core.listPendingPaneMessages(HUMAN) };
  });

  /**
   * The person put a message in its Pane's input (the browser pasted it, without Enter), or
   * dropped it.
   */
  app.post("/api/agent/pane-messages/:id/put", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    IdempotentRequestSchema.parse(request.body);
    return core.decidePaneMessage(HUMAN, id, "put");
  });

  app.post("/api/agent/pane-messages/:id/drop", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    IdempotentRequestSchema.parse(request.body);
    return core.decidePaneMessage(HUMAN, id, "dropped");
  });

  /** What a request asks the person to look at: its draft, the current one, its alternatives. */
  app.get("/api/agent/handoffs/:id/drafts", (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    return core.handoffDrafts(HUMAN, id);
  });

  /** A work place's drafts, oldest first (AP-D078). */
  app.get("/api/agent/drafts", (request) => {
    guards.requireSession(request);
    const { workProjectId } = DraftsQuerySchema.parse(request.query);
    return { drafts: core.listDrafts(HUMAN, workProjectId) };
  });

  /** A draft's picture of its preview; owner-only on disk, private to the session here. */
  app.get("/api/agent/drafts/:id/picture", async (request, reply) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    const file = drafts?.picturePath(core.getDraft(HUMAN, id)) ?? null;
    const picture = file === null ? null : await readFile(file).catch(() => null);
    if (picture === null) throw new AgentPlatformError("AGENT_NOT_FOUND", "No picture.");
    return reply
      .type("image/jpeg")
      .header("cache-control", "private, max-age=31536000, immutable")
      .send(picture);
  });

  /** The person stars a draft, or takes the star away. */
  app.post("/api/agent/drafts/:id/star", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const { starred } = DraftStarRequestSchema.parse(request.body);
    return core.setDraftStar(HUMAN, { draftId: id, starred });
  });

  /** A job as its conversation: the person's words, its agents' messages and receipts (AP-D069). */
  app.get("/api/agent/jobs/:id/conversation", (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    return core.getJobConversation(HUMAN, id);
  });

  /** The person writes in an open job's conversation; no new round starts (AP-D069). */
  app.post("/api/agent/jobs/:id/reply", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = JobReplyToRequestSchema.parse(request.body);
    return core.replyInJob(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      { goalId: id, verbatim: input.verbatim, ...(input.to === undefined ? {} : { to: input.to }) },
    );
  });

  /** The person asks the job's orchestrators for its result report again (AP-D052). */
  app.post("/api/agent/jobs/:id/report-request", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = IdempotentRequestSchema.parse(request.body);
    return core.requestJobReport(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      { goalId: id },
    );
  });

  app.get("/api/agent/handoffs", (request) => {
    guards.requireSession(request);
    const { projectId } = ProjectQuerySchema.parse(request.query);
    return core.listOpenHandoffs(HUMAN, projectId ?? null);
  });

  app.get("/api/agent/events", (request) => {
    guards.requireSession(request);
    const query = AgentEventsQuerySchema.parse(request.query);
    return core.readEvents(HUMAN, {
      afterSeq: query.after,
      ...(query.projectId === undefined ? {} : { projectId: query.projectId }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.latest === undefined ? {} : { latest: true }),
    });
  });

  app.get("/api/agent/tasks/:id", (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    return core.getTaskDetail(HUMAN, id);
  });

  app.get("/api/agent/tasks/:id/merge-gate", (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    return core.mergeGate(HUMAN, id);
  });

  /** Who asked an agent what, verbatim, so its conversation shows the requests (AP-D022). */
  app.get("/api/agent/agents/:id/instructions", (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    return core.getAgentInstructions(HUMAN, id);
  });

  app.post("/api/agent/instructions", (request, reply) => {
    mutate(request);
    const input = CreateHumanInstructionRequestSchema.parse(request.body);
    const instruction = core.createHumanInstruction(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      {
        scope: input.scope,
        verbatim: input.verbatim,
        ...(input.supersedesId === undefined ? {} : { supersedesId: input.supersedesId }),
      },
    );
    return reply.code(201).send(instruction);
  });

  app.post("/api/agent/instructions/:id/forget", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const { idempotencyKey } = IdempotentRequestSchema.parse(request.body);
    return core.forgetInstruction({ actor: HUMAN, idempotencyKey }, { instructionId: id });
  });

  app.post("/api/agent/handoffs/:id/resolve", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = ResolveHandoffRequestSchema.parse(request.body);
    const replay = core.commandRecorded(HUMAN, input.idempotencyKey);
    const handoff = core.resolveHandoff(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      {
        handoffId: id,
        decision: input.decision,
        ...(input.chosenOption === undefined ? {} : { chosenOption: input.chosenOption }),
        // The version the person looked at (AP-D079): a newer one is answered again.
        ...(input.seenDraftId === undefined ? {} : { seenDraftId: input.seenDraftId }),
        ...(input.seenRound === undefined ? {} : { seenRound: input.seenRound }),
      },
    );
    if (!replay && runtime !== undefined) answerHeldRequester(core, runtime, handoff);
    return handoff;
  });

  app.post("/api/agent/handoffs/:id/cancel", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const { idempotencyKey } = IdempotentRequestSchema.parse(request.body);
    return core.cancelHandoff({ actor: HUMAN, idempotencyKey }, { handoffId: id });
  });

  app.post("/api/agent/intent-contracts/:id/approve", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = ApproveIntentContractRequestSchema.parse(request.body);
    return core.approveIntentContract(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      {
        intentContractId: id,
        ...(input.handoffId === undefined ? {} : { handoffId: input.handoffId }),
      },
    );
  });

  /**
   * "직접 개입" (AP-D005): the hold blocks orchestrator writes in Core first, then the conversation
   * writer moves to the person (Chat live, TUI by stop-resume). Release reverses the order so
   * orchestrators are woken only once they can write again.
   */
  app.post("/api/agent/agents/:id/hold", async (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = SetAgentHoldRequestSchema.parse(request.body);
    const context = { actor: HUMAN, idempotencyKey: input.idempotencyKey };
    const agent = core.getAgentSession(HUMAN, id);
    const managed = runtime !== undefined && isManaged(agent);
    if (input.held && input.surface === "tui" && agent.runtime === "antigravity") {
      // Antigravity runs only through its runner (AP-D094); take over in Chat instead.
      throw new AgentPlatformError("AGENT_RUNTIME_UNAVAILABLE", "This agent has no TUI form.");
    }
    if (input.held) {
      const held = core.setHumanHold(context, {
        agentSessionId: id,
        held: true,
        reason: "takeover",
      });
      if (!managed) return held;
      const to: WriterKind = input.surface === "tui" ? "tui" : "gui";
      await runtimeCall(() => runtime.switchWriter(id, to, input.interrupt ?? false));
      return core.getAgentSession(HUMAN, id);
    }
    if (managed) await runtimeCall(() => runtime.switchWriter(id, "orchestrator", false));
    return core.setHumanHold(context, { agentSessionId: id, held: false, reason: "release" });
  });

  if (processes !== undefined) {
    /** "직접 개입" in a shared process terminal (A09); return wakes the agent with an event. */
    app.post("/api/agent/processes/:id/hold", async (request) => {
      mutate(request);
      const { id } = IdParamsSchema.parse(request.params);
      const input = SetProcessHoldRequestSchema.parse(request.body);
      return processes.setHold(
        { actor: HUMAN, idempotencyKey: input.idempotencyKey },
        id,
        input.held,
        input.held ? "takeover" : "release",
      );
    });

    app.post("/api/agent/processes/:id/stop", async (request) => {
      mutate(request);
      const { id } = IdParamsSchema.parse(request.params);
      EmptyBodySchema.parse(request.body);
      return processes.stop(HUMAN, id);
    });
  }

  if (runtime === undefined) return;

  app.post("/api/agent/agents", async (request, reply) => {
    mutate(request);
    const input = CreateManagedAgentRequestSchema.parse(request.body);
    // The person chooses the project; each project's orchestrator takes its work (AP-D058).
    if (input.role === "main-orchestrator") {
      throw new AgentPlatformError(
        "AGENT_ROLE_DENIED",
        "Naru no longer starts a main orchestrator; give the work to a project's orchestrator.",
      );
    }
    const replay = core.commandRecorded(HUMAN, input.idempotencyKey);
    const agent = core.registerAgentSession(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      {
        projectId: input.projectId,
        role: input.role,
        runtime: input.runtime,
        native: false,
        observation: "transcript",
        conversationWriter: "orchestrator",
      },
    );
    if (!replay) await runtimeCall(() => runtime.launch(agent.id, {}));
    return reply.code(201).send(core.getAgentSession(HUMAN, agent.id));
  });

  app.post("/api/agent/agents/:id/launch", async (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    EmptyBodySchema.parse(request.body);
    const agent = core.getAgentSession(HUMAN, id);
    if (!naruRuntime(agent) || agent.native) {
      throw new AgentPlatformError("AGENT_RUNTIME_UNAVAILABLE", "This agent has no Naru runtime.");
    }
    await runtimeCall(() => runtime.launch(id));
    return runtimeCall(() => runtime.runtimeState(id));
  });

  app.post("/api/agent/agents/:id/stop", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    EmptyBodySchema.parse(request.body);
    core.getAgentSession(HUMAN, id);
    runtimeCall(() => runtime.stop(id));
    return runtimeCall(() => runtime.runtimeState(id));
  });

  app.get("/api/agent/agents/:id/runtime", (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    core.getAgentSession(HUMAN, id);
    return runtimeCall(() => runtime.runtimeState(id));
  });

  app.get("/api/agent/agents/:id/history", async (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    const query = AgentHistoryReadSchema.parse(request.query);
    core.getAgentSession(HUMAN, id);
    const page = await runtimeCall(() =>
      runtime.readHistoryWindow(
        id,
        query.latest !== undefined
          ? { kind: "latest" }
          : query.before !== undefined
            ? { kind: "before", cursor: query.before }
            : { kind: "forward", cursor: query.cursor ?? null },
      ),
    );
    return AgentHistoryWindowSchema.parse(page);
  });

  /**
   * A person writing to an agent's conversation: a reply that does not take it over (AP-D048),
   * recorded verbatim as their instruction. `generation` fences a stale tab only while they hold it.
   */
  app.post("/api/agent/agents/:id/turns", (request, reply) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = AgentTurnRequestSchema.parse(request.body);
    const agent = core.getAgentSession(HUMAN, id);
    if (core.commandRecorded(HUMAN, input.idempotencyKey)) {
      return reply.code(202).send(runtimeCall(() => runtime.runtimeState(id)));
    }
    const { writer, generation } = runtimeCall(() => runtime.runtimeState(id));
    runtimeCall(() =>
      runtime.assertWriter(
        id,
        writer === "gui" ? "gui" : "orchestrator",
        writer === "gui" ? input.generation : generation,
        "turn",
      ),
    );
    core.createHumanInstruction(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      {
        scope: { kind: "agent", projectId: agent.projectId, agentSessionId: id },
        verbatim: input.text,
      },
    );
    runtimeCall(() =>
      runtime.sendTurnAsPerson(id, input.text + openQuestionNote(core, agent), input.generation),
    );
    noteHumanInput?.({ agentSessionId: id });
    return reply.code(202).send(runtimeCall(() => runtime.runtimeState(id)));
  });

  app.post("/api/agent/agents/:id/interrupt", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const { generation } = AgentInterruptRequestSchema.parse(request.body);
    core.getAgentSession(HUMAN, id);
    runtimeCall(() => runtime.interruptAsPerson(id, generation));
    return runtimeCall(() => runtime.runtimeState(id));
  });

  app.post("/api/agent/agents/:id/approvals/:requestId", (request) => {
    mutate(request);
    const { id, requestId } = ApprovalParamsSchema.parse(request.params);
    const input = AgentApprovalResponseRequestSchema.parse(request.body);
    core.getAgentSession(HUMAN, id);
    runtimeCall(() => runtime.respondApprovalAsPerson(id, requestId, input.decision));
    return runtimeCall(() => runtime.runtimeState(id));
  });
}

/**
 * A held agent is not woken (AP-D005), so the person's answer to its question goes to it as their
 * own turn (AP-D048). Agents nobody holds hear it as the `handoff.resolved` wakeup. Best effort: if
 * the turn cannot start, the answer still waits in the event for the hold's end.
 */
function answerHeldRequester(
  core: AgentPlatformCore,
  runtime: AgentRuntimeControl,
  handoff: Handoff,
): void {
  if (handoff.requestedBy.kind !== "agent" || handoff.resolution === null) return;
  const agentSessionId = handoff.requestedBy.agentSessionId;
  try {
    const agent = core.getAgentSession(HUMAN, agentSessionId);
    if (agent.humanHoldSince === null || !isManaged(agent)) return;
    const state = runtime.runtimeState(agentSessionId);
    if (state.writer !== "gui") return;
    runtime.sendTurnAsPerson(agentSessionId, handoffAnswerText(handoff), state.generation);
  } catch {
    // Not connected or no longer the person's: the event is delivered when the hold ends.
  }
}

/** The person's answer as the turn text; their own words are already recorded on the handoff. */
export function handoffAnswerText(handoff: Handoff): string {
  const resolution = handoff.resolution!;
  return [
    `[Naru] The person answered your question ${handoff.id} (${handoff.kind}).`,
    ...(resolution.chosenOption === null ? [] : [`Chosen option: ${resolution.chosenOption}`]),
    ...(resolution.seenRound ? ["Round checked: " + resolution.seenRound] : []),
    ...(resolution.chosenDraftId
      ? ["Continue from chosen draft: " + resolution.chosenDraftId]
      : []),
    `Answer: ${resolution.decision}`,
    "Continue from your resumeCondition; get_handoff_status has the details.",
  ].join("\n");
}

/** Launched by Naru in a Pane; other sessions only carry the Core hold. */
function isManaged(agent: AgentSession): boolean {
  return naruRuntime(agent) && !agent.native && agent.paneId !== null;
}

/** Runtimes Naru runs itself (AP-D011, AP-D094); OpenCode is observed only. */
function naruRuntime(agent: AgentSession): boolean {
  return agent.runtime === "claude" || agent.runtime === "codex" || agent.runtime === "antigravity";
}

/** Runtime refusals become the agent error contract the browser already understands. */
export function runtimeCall<T>(call: () => T): T {
  try {
    const result = call();
    if (result instanceof Promise) {
      return result.catch((error: unknown) => {
        throw translateRuntimeError(error);
      }) as T;
    }
    return result;
  } catch (error) {
    throw translateRuntimeError(error);
  }
}

function translateRuntimeError(error: unknown): unknown {
  if (!(error instanceof SupervisorError)) return error;
  switch (error.code) {
    case "WRITER_REQUIRED":
      return new AgentPlatformError(
        "AGENT_WRITER_REQUIRED",
        "Another writer owns this conversation.",
      );
    case "APPROVAL_UNKNOWN":
      return new AgentPlatformError("AGENT_INVALID_STATE", "The approval is no longer pending.");
    case "RUNTIME_NOT_CONNECTED":
    case "HISTORY_TIMEOUT":
    case "HISTORY_REFUSED":
      return new AgentPlatformError(
        "AGENT_RUNTIME_UNAVAILABLE",
        "The agent runtime is unavailable.",
      );
  }
}

/** Marks Naru's note on a person's chat turn; the chat view strips it again. */
export const OPEN_QUESTION_NOTE = "[Naru] Your question to the person is still open";

/**
 * The person may answer an agent's open question in its chat instead of in Naru. The turn then
 * reminds the agent of the question so it can judge and withdraw it itself (`cancel_handoff`), or
 * after feedback on a check, fix it and send the next round (`update_handoff`, AP-D050);
 * the person's words are recorded verbatim without this note.
 */
function openQuestionNote(core: AgentPlatformCore, agent: AgentSession): string {
  const open = core
    .listOpenHandoffs(HUMAN, agent.projectId)
    .filter(
      (handoff) =>
        handoff.requestedBy.kind === "agent" && handoff.requestedBy.agentSessionId === agent.id,
    );
  if (open.length === 0) return "";
  const lines = open.map((handoff) => {
    const reason = handoff.payload.reason.replaceAll(/\s+/gu, " ");
    return `- handoff ${handoff.id} (${handoff.kind}): ${reason.length > 200 ? `${reason.slice(0, 199)}…` : reason}`;
  });
  return [
    "",
    "",
    `${OPEN_QUESTION_NOTE}:`,
    ...lines,
    "If the message above answers it, act on that answer and withdraw the question with cancel_handoff.",
    "If it is feedback on something you asked them to check, fix it and update that request with update_handoff instead; they close it.",
  ].join("\n");
}
