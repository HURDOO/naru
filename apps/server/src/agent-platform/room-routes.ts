import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Actor, AgentSession } from "@naru/contracts/naru-agent/v1";
import {
  BranchActionSchema,
  CreateRoomRequestSchema,
  MergeDecisionRequestSchema,
  PlaceSayRequestSchema,
  ProjectGuidanceRequestSchema,
  RoomSayRequestSchema,
  StopRequestSchema,
  TALK_ALL,
  WorkerLimitRequestSchema,
  type RoomChangesView,
  type StopResult,
} from "@naru/contracts/naru-agent/v1/room";
import type { AgentWorkspace } from "../agent-runtime/workspace.js";
import type { CommandContext } from "./core.js";
import { AgentPlatformError, type AgentPlatformCore } from "./core.js";
import { runtimeCall, type AgentRouteGuards } from "./http-routes.js";

const HUMAN: Actor = { kind: "human" };
const SYSTEM: Actor = { kind: "system" };
const IdParamsSchema = z.strictObject({ id: z.string().uuid() });
const TalkScopeSchema = z.union([
  z.strictObject({ roomId: z.string().uuid() }),
  z.strictObject({ projectId: z.string().uuid() }),
]);
const DocumentParamsSchema = z.strictObject({
  id: z.string().uuid(),
  documentId: z.string().uuid(),
});
const DiffQuerySchema = z.strictObject({
  workProjectId: z.string().uuid().optional(),
  taskId: z.string().uuid(),
  path: z.string().min(1).max(1_024),
});

/** How long a launch may stay `starting` before the person's words start it again. */
export const STUCK_START_MS = 60_000;

/**
 * Whether a managed agent is down, so the person's words start it again: stopped, failed or
 * unknown, or still `starting` a minute after its launch (a launch the OS refused, 2026-12-11).
 */
export function agentDown(agent: AgentSession, now: number): boolean {
  if (agent.retiredAt || agent.native) return false;
  if (agent.runtime !== "claude" && agent.runtime !== "codex" && agent.runtime !== "antigravity") {
    return false;
  }
  if (agent.status === "stopped" || agent.status === "failed" || agent.status === "unknown") {
    return true;
  }
  return agent.status === "starting" && now - Date.parse(agent.updatedAt) > STUCK_START_MS;
}

/** The managed runtime as rooms use it (ManagedAgentSupervisor). */
export interface RoomRuntime {
  launch(agentSessionId: string): Promise<void>;
  stop(agentSessionId: string): void;
  callIntoRoom(
    context: CommandContext,
    input: Parameters<AgentPlatformCore["callRoomAgent"]>[1],
  ): Promise<AgentSession>;
}

/** Shared processes as a stop reaches them. */
export interface RoomProcesses {
  stop(actor: Actor, processId: string): Promise<unknown>;
}

/** A room's work places' git and files (AgentWorkspace). */
export interface RoomWorkspace extends Pick<
  AgentWorkspace,
  "compareBranches" | "prepareBranch" | "mergeBranch"
> {
  roomChanges(
    places: ReturnType<AgentPlatformCore["roomWorkPlaces"]>,
  ): Promise<RoomChangesView["places"]>;
  roomFileDiff(
    place: ReturnType<AgentPlatformCore["roomWorkPlaces"]>[number],
    path: string,
  ): Promise<string>;
  readRoomDocument(workProjectId: string, path: string): Promise<string>;
}

/**
 * The person's routes for rooms (AP-D087~D092): open one with a worker, talk in it and in a
 * project's place, answer merge asks and the worker limit, stop a room or a project, and read a
 * room's documents and changes.
 */
export function registerRoomRoutes(
  app: FastifyInstance,
  core: AgentPlatformCore,
  guards: AgentRouteGuards,
  options: {
    readonly runtime?: RoomRuntime;
    readonly processes?: RoomProcesses;
    readonly workspace?: RoomWorkspace;
  },
): void {
  const { runtime, processes, workspace } = options;
  const mutate = (request: Parameters<AgentRouteGuards["requireUnsafeRequest"]>[0]): void => {
    guards.requireUnsafeRequest(request);
    guards.requireSurfaceController(request);
  };
  const requireRuntime = (): RoomRuntime => {
    if (runtime === undefined) {
      throw new AgentPlatformError("AGENT_RUNTIME_UNAVAILABLE", "Agents do not run here.");
    }
    return runtime;
  };
  const requireWorkspace = (): RoomWorkspace => {
    if (workspace === undefined) {
      throw new AgentPlatformError("AGENT_RUNTIME_UNAVAILABLE", "Work places are not read here.");
    }
    return workspace;
  };
  const down = (agent: AgentSession) => agentDown(agent, Date.now());

  /**
   * The project's orchestrator watches every room (AP-D087): Naru starts one if the project has
   * none and brings it back if it is down.
   */
  const ensureLead = async (
    projectId: string,
    runtimeKind: "claude" | "codex",
    key: string,
  ): Promise<AgentSession> => {
    const control = requireRuntime();
    let lead = core.leadProjectOrchestrator(projectId);
    if (lead === null || lead.retiredAt) {
      lead = core.registerAgentSession(
        { actor: SYSTEM, idempotencyKey: `room-lead:${key}` },
        {
          projectId,
          role: "project-orchestrator",
          runtime: runtimeKind,
          native: false,
          observation: "transcript",
          conversationWriter: "orchestrator",
        },
      );
      await runtimeCall(() => control.launch(lead!.id)).catch(() => undefined);
    } else if (down(lead)) {
      await runtimeCall(() => control.launch(lead!.id)).catch(() => undefined);
    }
    return core.getAgentSession(SYSTEM, lead.id);
  };

  const stopAll = async (result: StopResult): Promise<StopResult> => {
    for (const id of result.agentSessionIds) {
      try {
        runtime?.stop(id);
      } catch {
        // Not running here: nothing to stop.
      }
    }
    for (const id of result.processIds) {
      await processes?.stop(HUMAN, id).catch(() => undefined);
    }
    return result;
  };

  app.get("/api/agent/rooms", (request) => {
    guards.requireSession(request);
    return { rooms: core.listRoomViews(HUMAN) };
  });

  app.get("/api/agent/talk/:id/next", (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    return { talk: core.conversationFrom(HUMAN, id, TalkScopeSchema.parse(request.query)) };
  });

  app.get("/api/agent/rooms/:id", (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    return core.getRoomView(HUMAN, id, 400);
  });

  /** The person opens a room with a button (AP-D087): their words and the project's worker. */
  app.post("/api/agent/rooms", async (request, reply) => {
    mutate(request);
    const input = CreateRoomRequestSchema.parse(request.body);
    const control = requireRuntime();
    const current = core.leadProjectOrchestrator(input.projectId);
    const leadKind =
      current?.runtime === "codex" || current?.runtime === "claude" ? current.runtime : "claude";
    // An orchestrator is Claude or Codex (AP-D094): an Antigravity room keeps a Claude lead.
    const runtimeKind = input.runtime ?? leadKind;
    await ensureLead(
      input.projectId,
      runtimeKind === "antigravity" ? leadKind : runtimeKind,
      input.idempotencyKey,
    );
    const room = core.openRoom(
      { actor: HUMAN, idempotencyKey: `${input.idempotencyKey}:open` },
      {
        projectId: input.projectId,
        verbatim: input.verbatim,
        ...(input.fromTalkId === undefined ? {} : { fromTalkId: input.fromTalkId }),
      },
    );
    await runtimeCall(() =>
      control.callIntoRoom(
        { actor: HUMAN, idempotencyKey: `${input.idempotencyKey}:worker` },
        { roomId: room.id, projectId: input.projectId, role: "worker", runtime: runtimeKind },
      ),
    );
    reply.code(201);
    return core.getRoomView(HUMAN, room.id, 400);
  });

  /** The person speaks in a room; whom they speak to starts again if it is down (AP-D088). */
  app.post("/api/agent/rooms/:id/say", async (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = RoomSayRequestSchema.parse(request.body);
    const talk = core.say(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      { roomId: id, to: input.to, text: input.text },
    );
    if (runtime !== undefined) {
      const view = core.getRoomView(HUMAN, id, 1);
      const targets = talk.to.includes(TALK_ALL)
        ? view.members.map((member) => member.agentSessionId)
        : talk.to;
      for (const agent of view.agents) {
        if (targets.includes(agent.id) && down(agent)) {
          await runtimeCall(() => runtime.launch(agent.id)).catch(() => undefined);
        }
      }
    }
    return talk;
  });

  app.get("/api/agent/projects/:id/place", (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    return core.getProjectPlace(HUMAN, id);
  });

  app.post("/api/agent/projects/:id/guidance", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const { idempotencyKey, ...input } = ProjectGuidanceRequestSchema.parse(request.body);
    return core.setProjectGuidance({ actor: HUMAN, idempotencyKey }, { projectId: id, ...input });
  });

  /** The person asks a project's orchestrator about now (AP-D087); it wakes at once. */
  app.post("/api/agent/projects/:id/say", async (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = PlaceSayRequestSchema.parse(request.body);
    const current = core.leadProjectOrchestrator(id);
    await ensureLead(id, current?.runtime === "codex" ? "codex" : "claude", input.idempotencyKey);
    return core.say(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      { roomId: null, projectId: id, to: ["lead"], text: input.text },
    );
  });

  app.post("/api/agent/rooms/:id/stop", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = StopRequestSchema.parse(request.body);
    return stopAll(
      core.stopRoom({ actor: HUMAN, idempotencyKey: input.idempotencyKey }, { roomId: id }),
    );
  });

  app.post("/api/agent/projects/:id/stop", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = StopRequestSchema.parse(request.body);
    return stopAll(
      core.stopProject({ actor: HUMAN, idempotencyKey: input.idempotencyKey }, { projectId: id }),
    );
  });

  app.get("/api/agent/room-worktrees", (request) => {
    guards.requireSession(request);
    return { branches: core.roomBranches(HUMAN) };
  });

  app.get("/api/agent/projects/:id/branches", async (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    const sources = core.roomBranches(HUMAN).filter((source) => source.projectId === id);
    if (!sources.length)
      throw new AgentPlatformError("AGENT_NOT_FOUND", "이 프로젝트에 방의 워크트리가 없어요.");
    return requireWorkspace().compareBranches(id, sources);
  });

  for (const action of ["prepare", "merge"] as const) {
    app.post("/api/agent/room-worktrees/:id/" + action, async (request) => {
      mutate(request);
      const { id } = IdParamsSchema.parse(request.params);
      const { idempotencyKey, ...fields } = BranchActionSchema.parse(request.body);
      const workspace = requireWorkspace();
      const context = { actor: HUMAN, idempotencyKey };
      const input = { workProjectId: id, ...fields };
      const control = () => guards.requireSurfaceController(request);
      return action === "prepare"
        ? workspace.prepareBranch(context, input, control)
        : workspace.mergeBranch(context, input, control);
    });
  }

  /** The person can leave work separate or stand in for a missing lead. */
  app.post("/api/agent/merge-requests/:id/answer", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = MergeDecisionRequestSchema.parse(request.body);
    if (input.as === "person" && input.approve) {
      throw new AgentPlatformError(
        "AGENT_INVALID_STATE",
        "워크트리에서 변경과 대상을 확인하고 합쳐 주세요.",
      );
    }
    return core.answerMerge(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      { requestId: id, as: input.as, approve: input.approve },
    );
  });

  app.post("/api/agent/rooms/:id/worker-limit", (request) => {
    mutate(request);
    const { id } = IdParamsSchema.parse(request.params);
    const input = WorkerLimitRequestSchema.parse(request.body);
    return core.answerWorkerLimit(
      { actor: HUMAN, idempotencyKey: input.idempotencyKey },
      { roomId: id, allow: input.allow },
    );
  });

  app.get("/api/agent/rooms/:id/changes", async (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    core.getRoomView(HUMAN, id, 0);
    return { places: await requireWorkspace().roomChanges(core.roomWorkPlaces(id)) };
  });

  app.get("/api/agent/rooms/:id/diff", async (request) => {
    guards.requireSession(request);
    const { id } = IdParamsSchema.parse(request.params);
    const query = DiffQuerySchema.parse(request.query);
    const place = core
      .roomWorkPlaces(id)
      .find(
        (each) =>
          each.taskId === query.taskId &&
          (!query.workProjectId || each.workProjectId === query.workProjectId),
      );
    if (place === undefined) {
      throw new AgentPlatformError("AGENT_NOT_FOUND", "The task has no work place in this room.");
    }
    return { diff: await requireWorkspace().roomFileDiff(place, query.path) };
  });

  app.get("/api/agent/rooms/:id/documents/:documentId", async (request) => {
    guards.requireSession(request);
    const { id, documentId } = DocumentParamsSchema.parse(request.params);
    const document = core
      .getRoomView(HUMAN, id, 0)
      .documents.find((each) => each.id === documentId);
    if (document === undefined)
      throw new AgentPlatformError("AGENT_NOT_FOUND", "The document was not found.");
    return {
      document,
      text: await requireWorkspace().readRoomDocument(document.workProjectId, document.path),
    };
  });
}
