import { z } from "zod";
import {
  NARU_AGENT_LIMITS,
  type AgentSession,
  type AgentTask,
  type Handoff,
  type HandoffReceipt,
  type Instruction,
  type ProjectStall,
  type Review,
} from "./index.js";

/**
 * Rooms (AP-D087~D092): a job the person opened with a button, where they talk to the workers
 * directly and the project orchestrator watches. This module stays apart from the v1 index for the
 * reason `reply.ts` does: code the Host runs imports the index, and its bundled form must not
 * change, or an upgrade restarts the Host (AP-D085).
 */

/** Naru's first, conservative numbers (AP-D091); adjusted from what stopped and why. */
export const ROOM_LIMITS = {
  /** Words between agents after the person's last word before Naru refuses more. */
  exchanges: 12,
  /** Workers and specialists a room calls on its own; reviewers do not count. */
  workers: 3,
  titleCharacters: 80,
  /** Room words an agent's wakeup carries verbatim. */
  wakeCharacters: 4_000,
} as const;

/** Who words are for: the person, everyone in the room, or agents by id. */
export const TALK_PERSON = "person";
export const TALK_ALL = "all";

export const TalkKindSchema = z.enum([
  /** Ordinary words. */
  "say",
  /** The project orchestrator stepping into a room it watches. */
  "watch",
  /** Someone joined the room. */
  "joined",
  /** What Naru noted: a stop, a limit, a merge. */
  "note",
]);
export type TalkKind = z.infer<typeof TalkKindSchema>;

/** One line of a room or of a project place, verbatim (AP-D088). */
export interface Talk {
  readonly id: string;
  readonly projectId: string;
  /** The room (its goal instruction); null for the project place, the person and its orchestrator. */
  readonly roomId: string | null;
  /** Null for the person and for Naru's notes. */
  readonly authorAgentSessionId: string | null;
  /** `person`, `all`, or agent ids. */
  readonly to: readonly string[];
  readonly kind: TalkKind;
  readonly text: string;
  /** For an orchestrator's suggestion: the person's words a new room may start with. */
  readonly opensFrom: string | null;
  readonly createdAt: string;
  /**
   * The person's words, in the person's views only: when each agent they are for took them in. A
   * busy agent takes them with its next turn (AP-D011), so until then they wait (`deliveredAt`
   * null). Absent for agents' words and for words from before v38 (AP-D095).
   */
  readonly receipts?: readonly TalkReceipt[];
}

export interface TalkReceipt {
  readonly agentSessionId: string;
  readonly deliveredAt: string | null;
}

export const RoomStageSchema = z.enum(["talk", "doc", "build"]);
export type RoomStage = z.infer<typeof RoomStageSchema>;

/** A document a worker shared with its room, a path inside a work place (AP-D088). */
export interface RoomDocument {
  readonly id: string;
  readonly roomId: string;
  /** The project or worktree the path is in. */
  readonly workProjectId: string;
  readonly path: string;
  readonly title: string;
  readonly byAgentSessionId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Concurrent integration requests touching the same committed paths (AP-D090, AP-D108). */
export interface MergeOverlap {
  readonly requestId: string;
  readonly roomId: string;
  readonly files: number;
  readonly lead: "ok" | "wait" | null;
}

/** A pair the person saw in the project map. Both ends are immutable for one request. */
export const BranchPairSchema = z.strictObject({
  headCommit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u),
  targetBranch: z.string().min(1).max(1024),
  targetCommit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u),
});
export type BranchPair = z.infer<typeof BranchPairSchema>;

export const BranchActionSchema = z.strictObject({
  roomCompletedAt: z.string().datetime().optional(),
  pair: BranchPairSchema,
  requestId: z.string().uuid().nullable(),
  idempotencyKey: z.string().min(1).max(200),
});

/** Includes preserved worktrees even after their room leaves the stream. */
export interface RoomBranch {
  readonly projectId: string;
  readonly workProjectId: string;
  readonly branch: string;
  readonly taskId: string;
  readonly title: string;
  readonly roomId: string;
  readonly roomTitle: string;
  readonly completed: boolean;
  readonly status: AgentTask["status"];
  readonly current: boolean;
  readonly merged: boolean;
  readonly request: MergeRequest | null;
}

export interface BranchComparison {
  readonly workProjectId: string;
  readonly pair: BranchPair;
  readonly base: string;
  readonly ahead: number;
  readonly behind: number;
  readonly files: number;
  readonly dirty: boolean;
  /** Same paths changed on the target since the common base, not a conflict verdict. */
  readonly targetOverlap: number;
  /** Other worktree tips already in this history but absent from the target. */
  readonly includes: readonly string[];
  readonly shared: readonly { readonly workProjectId: string; readonly files: number }[];
}

export interface ProjectBranches {
  readonly target: { readonly branch: string; readonly commit: string; readonly dirty: boolean };
  /** Missing comparisons mean a detached, moved, removed or otherwise unreadable checkout. */
  readonly comparisons: readonly BranchComparison[];
}

export interface MergeRequest {
  /** Set together on requests initiated in the worktree map (AP-D108). */
  readonly workProjectId?: string;
  readonly targetBranch?: string;
  readonly targetCommit?: string;
  readonly mergeCommit?: string;
  /** Present only when the person chose a preserved branch after closing the room. */
  readonly roomCompletedAt?: string;
  /** Computed for this view from outstanding requests in other rooms of this project. */
  readonly overlaps?: readonly MergeOverlap[];
  readonly id: string;
  readonly taskId: string;
  readonly roomId: string;
  readonly requestedBy: string;
  readonly headCommit: string;
  readonly intentVersion?: string;
  readonly note: string;
  readonly person: "approved" | "declined" | null;
  readonly personAt: string | null;
  readonly lead: "ok" | "wait" | null;
  /** The orchestrator's id, or `person` when the person answered in its place. */
  readonly leadBy: string | null;
  readonly leadNote: string | null;
  readonly leadAt: string | null;
  readonly status: "open" | "merged" | "closed";
  readonly createdAt: string;
  readonly closedAt: string | null;
}

export interface RoomMember {
  readonly agentSessionId: string;
  /** The agent that called it in; null when Naru started it for the person. */
  readonly calledBy: string | null;
  readonly joinedAt: string;
}

/** A worker asked for one more worker than the room allows (AP-D091). */
export interface RoomLimitAsk {
  readonly by: string;
  readonly why: string;
  readonly at: string;
}

export interface Room {
  /** The goal instruction's id: the job this room is. */
  readonly id: string;
  readonly projectId: string;
  /** A short name its worker gave it, else null (the goal's first line is shown). */
  readonly title: string | null;
  /** The stage its worker said it is in; null leaves it to Naru's record (AP-D087). */
  readonly stage: RoomStage | null;
  readonly workerLimit: number;
  readonly limitAsk: RoomLimitAsk | null;
  readonly stoppedAt: string | null;
  readonly createdAt: string;
}

/** Human-maintained guidance in one project. A null replacement explicitly withdraws it. */
export interface ProjectGuidance {
  readonly revision: number;
  readonly text: string | null;
  readonly createdAt: string;
}

/** A nudge and its outcome, reconstructed from the persisted event and actual work. */
export interface RoomRecovery extends ProjectStall {
  readonly id: string;
  readonly scope: string;
  readonly agentSessionId: string | null;
  readonly recipient: "worker" | "lead";
  readonly lastNoteAt: string;
  readonly progressedAt: string | null;
}

/** A room with what its screen and its cards need (`GET /api/agent/rooms/:id`). */
export interface RoomView {
  readonly room: Room;
  readonly goal: Instruction;
  readonly completedAt: string | null;
  readonly stage: RoomStage;
  readonly members: readonly RoomMember[];
  /** The room's agents (members, its tasks' agents and reviewers), cleaned-up ones too. */
  readonly agents: readonly AgentSession[];
  /** The orchestrators that watch it: its project's and every member project's lead. */
  readonly watcherAgentSessionIds: readonly string[];
  /** Oldest first; the list endpoint carries only the last ones. */
  readonly talk: readonly Talk[];
  /** Whether older words were left out of `talk`. */
  readonly earlier: boolean;
  readonly tasks: readonly {
    readonly task: AgentTask;
    readonly lastProgressAt?: string;
    /** The worker's most recent test report. Never infer a successful exit from its prose. */
    readonly latestTest?: {
      readonly summary: string;
      readonly exitCode: number | null;
      readonly createdAt: string;
    };
    readonly reviews?: readonly Review[];
    readonly mergeReasons?: readonly string[];
    /** The worktree project its work is in, when it has one. */
    readonly workProjectId: string | null;
  }[];
  readonly documents: readonly RoomDocument[];
  readonly mergeRequests: readonly MergeRequest[];
  readonly handoffs: readonly Handoff[];
  readonly handoffReceipts?: readonly HandoffReceipt[];
  readonly recoveries?: readonly RoomRecovery[];
  /** Words between agents since the person's last word (AP-D091). */
  readonly exchanges: number;
}

/** One project's place (`GET /api/agent/projects/:id/place`): talk with its orchestrator. */
export interface ProjectPlaceView {
  readonly projectId: string;
  readonly lead: AgentSession | null;
  readonly guidance?: ProjectGuidance | null;
  /** The person and the orchestrator, oldest first. */
  readonly talk: readonly Talk[];
  /** Rooms of the project and rooms its agents joined, newest first. */
  readonly rooms: readonly {
    readonly id: string;
    readonly projectId: string;
    readonly title: string;
    readonly completedAt: string | null;
    readonly stoppedAt: string | null;
  }[];
  readonly documents: readonly RoomDocument[];
  /** The orchestrator's words in rooms, newest first. */
  readonly interventions: readonly Talk[];
}

/** What a room's work places changed against their base (`GET /api/agent/rooms/:id/changes`). */
export interface RoomChangesView {
  readonly places: readonly {
    readonly taskId: string;
    readonly workProjectId: string;
    readonly name: string;
    readonly branch: string | null;
    readonly base: string | null;
    readonly files: readonly {
      readonly path: string;
      readonly added: number | null;
      readonly removed: number | null;
    }[];
    readonly error: string | null;
  }[];
}

const Key = z.string().min(1).max(200);
const Text = z.string().trim().min(1).max(NARU_AGENT_LIMITS.instructionCharacters);
const Recipient = z.string().trim().min(1).max(80);

export const CreateRoomRequestSchema = z.strictObject({
  projectId: z.string().uuid(),
  verbatim: Text,
  /** The room's first worker; an Antigravity room's lead stays Claude (AP-D094). */
  runtime: z.enum(["claude", "codex", "antigravity"]).optional(),
  /** The person's words in the project place an orchestrator suggested opening a room with. */
  fromTalkId: z.string().uuid().optional(),
  idempotencyKey: Key,
});
export type CreateRoomRequest = z.infer<typeof CreateRoomRequestSchema>;

export const RoomSayRequestSchema = z.strictObject({
  to: z.array(Recipient).min(1).max(12),
  text: Text,
  idempotencyKey: Key,
});
export type RoomSayRequest = z.infer<typeof RoomSayRequestSchema>;

export const ProjectGuidanceRequestSchema = z.strictObject({
  text: z.string().trim().min(1).max(1200).nullable(),
  expectedRevision: z.number().int().nonnegative(),
  idempotencyKey: Key,
});

export const PlaceSayRequestSchema = z.strictObject({ text: Text, idempotencyKey: Key });
export type PlaceSayRequest = z.infer<typeof PlaceSayRequestSchema>;

export const MergeDecisionRequestSchema = z.strictObject({
  /** `person`: the person's own approval; `lead`: the person answering for the orchestrator. */
  as: z.enum(["person", "lead"]),
  approve: z.boolean(),
  idempotencyKey: Key,
});
export type MergeDecisionRequest = z.infer<typeof MergeDecisionRequestSchema>;

export const WorkerLimitRequestSchema = z.strictObject({
  allow: z.boolean(),
  idempotencyKey: Key,
});
export type WorkerLimitRequest = z.infer<typeof WorkerLimitRequestSchema>;

export const StopRequestSchema = z.strictObject({ idempotencyKey: Key });
export type StopRequest = z.infer<typeof StopRequestSchema>;

/** What a stop reached: the agents and processes it stopped. */
export interface StopResult {
  readonly agentSessionIds: readonly string[];
  readonly processIds: readonly string[];
}
