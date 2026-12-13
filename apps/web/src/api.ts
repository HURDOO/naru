import {
  ApiErrorSchema,
  NARU_SURFACE_CONNECTION_HEADER,
  NARU_SURFACE_GENERATION_HEADER,
  type ErrorCode,
  type CreatePaneRequest,
  type CreateWorkspaceViewPaneRequest,
  type CreateWorkspaceViewRequest,
  type DocumentCatalog,
  type DocumentContent,
  type FileDraft,
  type Pane,
  type PaneViewState,
  type Passkey,
  type NaruPushSubscription,
  type OpenPreviewResponse,
  type Project,
  type ProjectDirectoryListing,
  type ProjectFileContent,
  type ProjectGroup,
  type PushConfiguration,
  type SaveWorkspaceRequest,
  type SaveWorkspaceViewRequest,
  type SaveFileDraftRequest,
  type SaveProjectFileRequest,
  type SessionResponse,
  type TerminalRestoreProtocol,
  type Workspace,
} from "@naru/contracts";
import type { AgentHistoryWindow } from "@naru/contracts/naru-agent/v1/history";
import type {
  MergeRequest,
  RoomBranch,
  BranchPair,
  ProjectBranches,
  ProjectPlaceView,
  RoomChangesView,
  RoomDocument,
  RoomView,
  StopResult,
  Talk,
} from "@naru/contracts/naru-agent/v1/room";
import type { OpenPreviewResult } from "@naru/contracts/previews/v1";
import {
  GatewayPreviewTicketResponseV1Schema,
  WORKSTATION_GATEWAY_PREVIEW_ENTER_PATH,
  WORKSTATION_GATEWAY_PREVIEW_TICKETS_PATH,
} from "@naru/contracts/workstation-gateway/preview/v1";
import {
  GatewayBrowserFailureResponseV1Schema,
  WORKSTATION_GATEWAY_CSRF_HEADER,
} from "@naru/contracts/workstation-gateway/v1";
import type {
  StartAuthenticationOpts,
  StartRegistrationOpts,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import type {
  AgentApprovalDecision,
  AgentEvent,
  AgentOverview,
  AgentRuntimeState,
  AgentSession,
  AgentTask,
  AgentTaskDetail,
  Handoff,
  HandoffReceipt,
  Instruction,
  InstructionReceipt,
  InstructionScope,
  IntentContract,
  JobMessage,
  WorkPreview,
  WorkDraft,
  PaneHandover,
  PaneConversation,
  PaneMessage,
  JobReport,
  Plan,
  ProjectStall,
  Review,
  Run,
  SharedProcess,
} from "@naru/contracts/naru-agent/v1";
import { currentAppPath } from "./app-base-path";
import { isCurrentPwaOriginConsistent } from "./pwa";

type AuthenticationOptions = StartAuthenticationOpts["optionsJSON"];
type RegistrationOptions = StartRegistrationOpts["optionsJSON"];
type AuthenticationResponse = Awaited<ReturnType<typeof startAuthentication>>;
type RegistrationResponse = Awaited<ReturnType<typeof startRegistration>>;

/** One project as the agent screen shows it (`GET /api/agent/projects/:id`). */
export interface AgentProjectView {
  readonly intentContract: IntentContract | null;
  /** A newer proposal the user has not approved yet. */
  readonly pendingIntentContract: IntentContract | null;
  readonly activePlan: Plan | null;
  readonly tasks: AgentTask[];
  readonly openHandoffs: Handoff[];
  readonly agents: AgentSession[];
  readonly instructions: Instruction[];
  readonly processes: SharedProcess[];
  /** What managed agents wait for the person to allow (AP-D017). */
  readonly pendingApprovals: AgentPendingApproval[];
}

export interface AgentPendingApproval {
  readonly agentSessionId: string;
  readonly requestId: string;
  readonly kind: string;
  readonly summary?: string;
  /** The runtime can allow this kind of call for the rest of the session (AP-D023). */
  readonly sessionAllow?: boolean;
}

/** One project on the control room board: the project view without instruction text. */
export interface AgentBoardProject extends Omit<AgentProjectView, "instructions"> {
  readonly projectId: string;
  /** Agents whose turn runs now and what they do (AP-D034); absent from older servers. */
  readonly working?: AgentWorking[];
  /** Open work that stands still after Naru woke the orchestrator (AP-D034). */
  readonly stall?: ProjectStall | null;
}

/** An agent's running turn and the tool call it makes now, live from the runtime (AP-D026). */
export interface AgentWorking {
  readonly agentSessionId: string;
  readonly turnStartedAt: string | null;
  readonly activity: {
    readonly tool: string;
    readonly target: string | null;
    readonly since: string;
  } | null;
}

/** One goal the person handed over and the tasks it became (`GET /api/agent/jobs`, AP-D034). */
export interface AgentJob {
  readonly goal: Instruction;
  readonly projectIds: readonly string[];
  readonly delegatedAt: string | null;
  readonly tasks: readonly AgentJobTask[];
  /** What the person asked in later rounds (AP-D036); absent from older servers. */
  readonly followUps?: readonly Instruction[];
  /** The person's other words in its conversation, no new round (AP-D069); absent before. */
  readonly replies?: readonly Instruction[];
  readonly round?: number;
  /** When the person completed it; null while open, absent from older servers. */
  readonly completedAt?: string | null;
  /** The agents its completion cleaned up; reopening resumes them. */
  readonly cleanedUpAgentSessionIds?: readonly string[];
  /** The orchestrator's result report for this round (AP-D052); absent from older servers. */
  readonly report?: JobReport | null;
  /** When Naru or the person asked for this round's report. */
  readonly reportRequestedAt?: string | null;
}

/** A job as its conversation (`GET /api/agent/jobs/:id/conversation`, AP-D069). */
export interface JobConversation {
  readonly job: AgentJob;
  /** The person's words in the job, oldest first: the goal, later rounds and replies. */
  readonly words: readonly Instruction[];
  /** What the job's agents said to the person, oldest first. */
  readonly messages: readonly JobMessage[];
  /** The job's questions and checks, open or answered (AP-D050); absent before AP-T27 step 2. */
  readonly handoffs?: readonly Handoff[];
  /** The orchestrator's result reports, one per round (AP-D052). */
  readonly reports?: readonly JobReport[];
  /** Changes to its projects outside its agents' turns (AP-D071); absent before AP-T28. */
  readonly outsideChanges?: readonly AgentEvent[];
  /** Whom each of the person's words reached and who read it, as Naru saw it. */
  readonly receipts: readonly InstructionReceipt[];
  /** Whether the person's answers reached the agents that asked (AP-D074); absent before AP-T30. */
  readonly handoffReceipts?: readonly HandoffReceipt[];
  /** What its orchestrator asked other projects, verbatim (AP-D077); absent before AP-T28. */
  readonly requests?: readonly Instruction[];
  /** Other projects' orchestrators that joined the job; naming one reaches it (AP-D077). */
  readonly joinedAgentSessionIds?: readonly string[];
  /**
   * The agents its work went to (AP-D085): assignees, agents started for its tasks, those given
   * work in it by name and its reviewers. Absent before.
   */
  readonly memberAgentSessionIds?: readonly string[];
  /** Who the person's words go to now: the project's orchestrator. */
  readonly recipientAgentSessionIds: readonly string[];
  /** The agents named above, including cleaned-up ones. */
  readonly agents: readonly AgentSession[];
}

/** A request's drafts (AP-D079): what it asked about, what is current, and its alternatives. */
export interface HandoffDrafts {
  readonly round?: number;
  readonly asked: WorkDraft | null;
  /** Newer than `asked` when the work place moved on since. */
  readonly current: WorkDraft | null;
  readonly options: readonly { readonly label: string; readonly draft: WorkDraft }[];
}

/** A handover waiting over the person's Pane, with whom it goes to as they read it (AP-D075). */
export interface PaneHandoverView extends PaneHandover {
  /** The project, or the agent's `project-word`. */
  readonly to: string;
}

/**
 * A work place's preview (`GET /api/agent/previews`, AP-D073): one address per work place that
 * stays through new versions and restarts, the commit it serves and whether it answers.
 */
export interface WorkPreviewView extends WorkPreview {
  readonly autoRestart?: { readonly at: string; readonly samePort: boolean };
  /** The work place's name: the project, or the worktree Naru made for a task. */
  readonly name: string;
  readonly state: "running" | "starting" | "not-answering" | "ended" | "failing" | "off";
  /** The terminal it runs in, where an ended preview's last output stays. */
  readonly paneId: string | null;
  readonly exitCode: number | null;
  /** On the internal network; null when this computer has no such address. */
  readonly url: string | null;
  readonly tailnetUrl: string | null;
  /** HEAD of the work place now; differs from `commit` when the preview is behind. */
  readonly currentCommit: string | null;
}

/** Everything a job left, for the result screen (`GET /api/agent/jobs/:id/record`, AP-D052). */
export interface JobRecord {
  readonly job: AgentJob;
  readonly delegations: readonly Instruction[];
  readonly plans: readonly Plan[];
  readonly tasks: readonly AgentTaskDetail[];
  readonly handoffs: readonly Handoff[];
  readonly reports: readonly JobReport[];
}

/** Why an agent of a job stays when the job completes (AP-D036). */
export type JobAgentKeep = "held" | "other-work" | "working" | "person";

/** What completing a job would clean up (`GET /api/agent/jobs/:id/completion`). */
export interface JobCompletionPreview {
  readonly openTasks: number;
  readonly agents: readonly { readonly agent: AgentSession; readonly keep: JobAgentKeep | null }[];
  readonly worktrees: readonly {
    readonly branch: string;
    readonly taskId: string;
    readonly merged: boolean;
  }[];
}

export interface JobCompletionResult {
  readonly retired: readonly AgentSession[];
  readonly kept: readonly { readonly agent: AgentSession; readonly keep: JobAgentKeep }[];
  readonly worktrees: readonly {
    readonly branch: string;
    readonly removed: boolean;
    readonly branchDeleted: boolean;
    readonly reason: "changes" | "unmerged" | "in-use" | "missing" | "failed" | null;
  }[];
  readonly panesKept: number;
}

export interface AgentJobTask {
  readonly task: AgentTask;
  readonly reviews: Partial<
    Record<Review["kind"], { readonly verdict: Review["verdict"]; readonly at: string }>
  >;
  readonly latestRun: Run | null;
}

/** Every project with agent work in one read (`GET /api/agent/board`, AP-D022). */
export interface AgentBoard {
  readonly projects: AgentBoardProject[];
  readonly globalAgents: AgentSession[];
  /** Open handoffs of every project and the global ones. */
  readonly openHandoffs: Handoff[];
  readonly globalPendingApprovals: AgentPendingApproval[];
  /** Names the person gave agents' Panes, by Pane id (AP-D029); absent from older servers. */
  readonly paneNames?: Readonly<Record<string, string>>;
  /** Cleaned-up agents, to name them in old records (AP-D033); absent from older servers. */
  readonly retiredAgents?: AgentSession[];
  readonly globalWorking?: AgentWorking[];
}

/** Who asked an agent what, verbatim, and the user instructions those requests serve. */
export interface AgentInstructions {
  readonly instructions: Instruction[];
  readonly origins: Instruction[];
  /** The person's answers to what the agent asked (AP-D035); absent from older servers. */
  readonly decisions?: AgentDecision[];
}

/** A decision the person made on an agent's question or intent contract (AP-D035). */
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

function key(): string {
  return globalThis.crypto.randomUUID();
}

export class ApiFailure extends Error {
  constructor(
    message: string,
    readonly code: ErrorCode | "NETWORK_UNAVAILABLE",
    readonly status: number,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = "ApiFailure";
  }
}

export class NaruApi {
  #csrfToken: string | undefined;
  #gatewayCsrfRefresh: Promise<void> | undefined;
  #authMode: SessionResponse["authMode"] | undefined;
  #projectRoots: readonly string[] = [];
  #terminalRestoreProtocol: TerminalRestoreProtocol | undefined;
  #browserPreview = false;
  #controlSurface: { readonly connectionId: string; readonly generation: number } | undefined;
  readonly #authenticationRequiredListeners = new Set<() => void>();

  onAuthenticationRequired(listener: () => void): () => void {
    this.#authenticationRequiredListeners.add(listener);
    return () => this.#authenticationRequiredListeners.delete(listener);
  }

  setSession(session: SessionResponse): void {
    this.#authMode = session.authMode;
    this.#csrfToken = session.authMode === "app-managed" ? session.csrfToken : undefined;
    this.#projectRoots = [...session.projectRoots];
    this.#terminalRestoreProtocol = session.capabilities?.terminalRestore;
    this.#browserPreview = session.capabilities?.browserPreview === true;
  }

  clearSession(): void {
    this.#csrfToken = undefined;
    this.#projectRoots = [];
    this.#terminalRestoreProtocol = undefined;
    this.#browserPreview = false;
    this.#controlSurface = undefined;
  }

  setControlSurface(
    surface: { readonly connectionId: string; readonly generation: number } | undefined,
  ): void {
    this.#controlSurface = surface;
  }

  terminalRestoreProtocol(): TerminalRestoreProtocol | undefined {
    return this.#terminalRestoreProtocol;
  }

  authMode(): SessionResponse["authMode"] | undefined {
    return this.#authMode;
  }

  projectRoots(): readonly string[] {
    return this.#projectRoots;
  }

  async session(): Promise<SessionResponse> {
    const session = await this.#request<SessionResponse>("/api/session");
    this.setSession(session);
    if (session.authMode === "gateway-managed") await this.#refreshGatewayCsrf();
    return session;
  }

  /**
   * Every `GET /_gateway/session` rotates the one CSRF token of the browser's Gateway session, so
   * opening any Gateway app in another tab leaves this tab's token stale. Concurrent callers share
   * one read; a second read would rotate the token the first one just handed out.
   */
  #refreshGatewayCsrf(): Promise<void> {
    this.#gatewayCsrfRefresh ??= (async () => {
      const gatewaySession = await this.#request<{
        csrfToken: unknown;
        session?: { browserOrigin?: unknown };
      }>("/_gateway/session");
      const gatewayOrigin = gatewaySession.session?.browserOrigin;
      if (
        typeof gatewaySession.csrfToken !== "string" ||
        gatewaySession.csrfToken.length === 0 ||
        typeof gatewayOrigin !== "string"
      ) {
        throw new ApiFailure("Gateway 세션을 확인하지 못했습니다.", "INTERNAL_ERROR", 502);
      }
      if (!isCurrentPwaOriginConsistent(gatewayOrigin)) {
        throw new ApiFailure(
          "Gateway와 현재 Naru PWA Origin 설정이 일치하지 않습니다.",
          "INTERNAL_ERROR",
          502,
        );
      }
      this.#csrfToken = gatewaySession.csrfToken;
    })().finally(() => {
      this.#gatewayCsrfRefresh = undefined;
    });
    return this.#gatewayCsrfRefresh;
  }

  async login(password: string): Promise<SessionResponse> {
    const session = await this.#request<SessionResponse>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    });
    this.setSession(session);
    return session;
  }

  passkeyAuthenticationOptions(): Promise<{
    ceremonyId: string;
    options: AuthenticationOptions;
  }> {
    return this.#request("/api/auth/passkey/options", { method: "POST" });
  }

  async loginWithPasskey(
    ceremonyId: string,
    response: AuthenticationResponse,
  ): Promise<SessionResponse> {
    const session = await this.#request<SessionResponse>("/api/auth/passkey/verify", {
      method: "POST",
      body: JSON.stringify({ ceremonyId, response }),
    });
    this.setSession(session);
    return session;
  }

  async logout(): Promise<void> {
    if (this.#authMode === "gateway-managed") {
      await this.#request<void>(
        "/_gateway/logout",
        { method: "POST", body: JSON.stringify({}) },
        true,
      );
    } else {
      await this.#request<void>("/api/auth/logout", { method: "POST" }, true);
    }
    this.clearSession();
  }

  passkeys(): Promise<Passkey[]> {
    return this.#request<Passkey[]>("/api/passkeys");
  }

  passkeyRegistrationOptions(): Promise<{
    ceremonyId: string;
    options: RegistrationOptions;
  }> {
    return this.#request("/api/passkeys/registration/options", { method: "POST" }, true);
  }

  registerPasskey(
    ceremonyId: string,
    name: string,
    response: RegistrationResponse,
  ): Promise<Passkey> {
    return this.#request<Passkey>(
      "/api/passkeys/registration/verify",
      { method: "POST", body: JSON.stringify({ ceremonyId, name, response }) },
      true,
    );
  }

  renamePasskey(id: string, name: string): Promise<Passkey> {
    return this.#request<Passkey>(
      `/api/passkeys/${id}`,
      { method: "PATCH", body: JSON.stringify({ name }) },
      true,
    );
  }

  deletePasskey(id: string): Promise<void> {
    return this.#request<void>(`/api/passkeys/${id}`, { method: "DELETE" }, true);
  }

  pushConfiguration(): Promise<PushConfiguration> {
    return this.#request<PushConfiguration>("/api/push/config");
  }

  updatePushConfiguration(inactivityDelayMinutes: number): Promise<PushConfiguration> {
    return this.#request<PushConfiguration>(
      "/api/push/config",
      { method: "PATCH", body: JSON.stringify({ inactivityDelayMinutes }) },
      true,
    );
  }

  pushSubscriptions(): Promise<NaruPushSubscription[]> {
    return this.#request<NaruPushSubscription[]>("/api/push/subscriptions");
  }

  registerPushSubscription(input: {
    name: string;
    endpoint: string;
    expirationTime: number | null;
    keys: { p256dh: string; auth: string };
  }): Promise<NaruPushSubscription> {
    return this.#request<NaruPushSubscription>(
      "/api/push/subscriptions",
      { method: "POST", body: JSON.stringify(input) },
      true,
    );
  }

  renamePushSubscription(id: string, name: string): Promise<NaruPushSubscription> {
    return this.#request<NaruPushSubscription>(
      `/api/push/subscriptions/${id}`,
      { method: "PATCH", body: JSON.stringify({ name }) },
      true,
    );
  }

  deletePushSubscription(id: string): Promise<void> {
    return this.#request<void>(`/api/push/subscriptions/${id}`, { method: "DELETE" }, true);
  }

  projects(): Promise<Project[]> {
    return this.#request<Project[]>("/api/projects");
  }

  projectGroups(): Promise<ProjectGroup[]> {
    return this.#request<ProjectGroup[]>("/api/project-groups");
  }

  refreshProjectGroups(): Promise<ProjectGroup[]> {
    return this.#request<ProjectGroup[]>("/api/project-groups/refresh", { method: "POST" }, true);
  }

  renameProjectGroup(groupId: string, name: string): Promise<ProjectGroup[]> {
    return this.#request<ProjectGroup[]>(
      `/api/project-groups/${groupId}`,
      { method: "PATCH", body: JSON.stringify({ name }) },
      true,
    );
  }

  connectProjectTarget(groupId: string, path: string): Promise<Project> {
    return this.#request<Project>(
      `/api/project-groups/${groupId}/targets`,
      { method: "POST", body: JSON.stringify({ path }) },
      true,
      true,
    );
  }

  createProject(path: string, name?: string): Promise<Project> {
    return this.#request<Project>(
      "/api/projects",
      {
        method: "POST",
        body: JSON.stringify({ path, ...(name ? { name } : {}) }),
      },
      true,
      true,
    );
  }

  renameProject(projectId: string, name: string): Promise<Project> {
    return this.#request<Project>(
      `/api/projects/${projectId}`,
      { method: "PATCH", body: JSON.stringify({ name }) },
      true,
    );
  }

  deleteProject(projectId: string): Promise<void> {
    return this.#request<void>(`/api/projects/${projectId}`, { method: "DELETE" }, true, true);
  }

  workspace(projectId: string): Promise<Workspace> {
    return this.#request<Workspace>(`/api/projects/${projectId}/workspace`);
  }

  createPane(projectId: string, input: CreatePaneRequest): Promise<Workspace> {
    return this.#request<Workspace>(
      `/api/projects/${projectId}/panes`,
      { method: "POST", body: JSON.stringify(input) },
      true,
      true,
    );
  }

  docs(projectId: string): Promise<DocumentCatalog> {
    return this.#request<DocumentCatalog>(`/api/projects/${projectId}/docs`);
  }

  tasks(projectId: string): Promise<DocumentCatalog> {
    return this.#request<DocumentCatalog>(`/api/projects/${projectId}/tasks`);
  }

  document(projectId: string, path: string): Promise<DocumentContent> {
    const query = new URLSearchParams({ path });
    return this.#request<DocumentContent>(`/api/projects/${projectId}/document?${query}`);
  }

  files(projectId: string, path = ""): Promise<ProjectDirectoryListing> {
    const query = new URLSearchParams({ path });
    return this.#request<ProjectDirectoryListing>(`/api/projects/${projectId}/files?${query}`);
  }

  file(projectId: string, path: string, allowSensitive = false): Promise<ProjectFileContent> {
    const query = new URLSearchParams({ path, allowSensitive: String(allowSensitive) });
    return this.#request<ProjectFileContent>(`/api/projects/${projectId}/file?${query}`);
  }

  saveFile(projectId: string, input: SaveProjectFileRequest): Promise<ProjectFileContent> {
    return this.#request<ProjectFileContent>(
      `/api/projects/${projectId}/file`,
      { method: "PUT", body: JSON.stringify(input) },
      true,
    );
  }

  fileDraft(paneId: string): Promise<FileDraft | undefined> {
    return this.#request<FileDraft | undefined>(`/api/panes/${paneId}/file-draft`);
  }

  saveFileDraft(paneId: string, input: SaveFileDraftRequest): Promise<FileDraft> {
    return this.#request<FileDraft>(
      `/api/panes/${paneId}/file-draft`,
      { method: "PUT", body: JSON.stringify(input) },
      true,
    );
  }

  deleteFileDraft(paneId: string): Promise<void> {
    return this.#request<void>(`/api/panes/${paneId}/file-draft`, { method: "DELETE" }, true);
  }

  /** Workspaces the person arranges (AP-D031); each answers with the whole project workspace. */
  createWorkspaceView(projectId: string, input: CreateWorkspaceViewRequest): Promise<Workspace> {
    return this.#request<Workspace>(
      `/api/projects/${projectId}/views`,
      { method: "POST", body: JSON.stringify(input) },
      true,
      true,
    );
  }

  saveWorkspaceView(
    projectId: string,
    viewId: string,
    input: SaveWorkspaceViewRequest,
  ): Promise<Workspace> {
    return this.#request<Workspace>(
      `/api/projects/${projectId}/views/${viewId}`,
      { method: "PUT", body: JSON.stringify(input) },
      true,
      true,
    );
  }

  deleteWorkspaceView(projectId: string, viewId: string, version: number): Promise<Workspace> {
    return this.#request<Workspace>(
      `/api/projects/${projectId}/views/${viewId}`,
      { method: "DELETE", body: JSON.stringify({ version }) },
      true,
      true,
    );
  }

  createWorkspaceViewPane(
    projectId: string,
    viewId: string,
    input: CreateWorkspaceViewPaneRequest,
  ): Promise<Workspace> {
    return this.#request<Workspace>(
      `/api/projects/${projectId}/views/${viewId}/panes`,
      { method: "POST", body: JSON.stringify(input) },
      true,
      true,
    );
  }

  /** The person's own name for a Pane (AP-D029); null returns to Naru's name. */
  renamePane(paneId: string, customTitle: string | null): Promise<Pane> {
    return this.#request<Pane>(
      `/api/panes/${paneId}`,
      { method: "PATCH", body: JSON.stringify({ customTitle }) },
      true,
      true,
    );
  }

  saveWorkspace(projectId: string, input: SaveWorkspaceRequest): Promise<Workspace> {
    return this.#request<Workspace>(
      `/api/projects/${projectId}/workspace`,
      { method: "PUT", body: JSON.stringify(input) },
      true,
      true,
    );
  }

  restartPane(paneId: string): Promise<Pane> {
    return this.#request<Pane>(`/api/panes/${paneId}/restart`, { method: "POST" }, true, true);
  }

  startNewCodex(paneId: string): Promise<Pane> {
    return this.#request<Pane>(`/api/panes/${paneId}/new-codex`, { method: "POST" }, true, true);
  }

  startNewClaude(paneId: string): Promise<Pane> {
    return this.#request<Pane>(`/api/panes/${paneId}/new-claude`, { method: "POST" }, true, true);
  }

  startNewAntigravity(paneId: string): Promise<Pane> {
    return this.#request<Pane>(
      `/api/panes/${paneId}/new-antigravity`,
      { method: "POST" },
      true,
      true,
    );
  }

  /** Whether this Naru can show a server on its computer inside the page (AP-D054). */
  browserPreviewAvailable(): boolean {
    return this.#browserPreview;
  }

  /**
   * Leases a preview slot for an address; calling it again for the same address renews it. It
   * also says when the server refuses every frame (AP-D085).
   */
  openPreview(url: string): Promise<OpenPreviewResult> {
    return this.#request<OpenPreviewResult>(
      "/api/previews",
      { method: "POST", body: JSON.stringify({ url }) },
      true,
    );
  }

  /**
   * The address a frame loads to enter a preview. It holds a one-time Gateway ticket, so every
   * load of the frame needs a new one (PI-D021).
   */
  async previewEntryUrl(preview: OpenPreviewResponse): Promise<string> {
    const issued = GatewayPreviewTicketResponseV1Schema.safeParse(
      await this.#request<unknown>(
        WORKSTATION_GATEWAY_PREVIEW_TICKETS_PATH,
        {
          method: "POST",
          body: JSON.stringify({ origin: preview.origin, binding: preview.binding }),
        },
        true,
      ),
    );
    if (!issued.success) {
      throw new ApiFailure("미리보기 입장권을 받지 못했습니다.", "INTERNAL_ERROR", 502);
    }
    const entry = new URL(WORKSTATION_GATEWAY_PREVIEW_ENTER_PATH, preview.origin);
    entry.searchParams.set("ticket", issued.data.ticket);
    entry.searchParams.set("to", preview.path);
    return entry.href;
  }

  updatePaneViewState(paneId: string, input: Partial<PaneViewState>): Promise<Pane> {
    return this.#request<Pane>(
      `/api/panes/${paneId}/view-state`,
      { method: "PATCH", body: JSON.stringify(input) },
      true,
    );
  }

  acknowledgePaneActivity(paneId: string, eventId: string): Promise<Pane> {
    return this.#request<Pane>(
      `/api/panes/${paneId}/activity/acknowledge`,
      { method: "POST", body: JSON.stringify({ eventId }) },
      true,
    );
  }

  // Agent Platform (naru-agent/v1). Reads need a session; changes need CSRF and the device lease.

  agentOverview(): Promise<AgentOverview> {
    return this.#request<AgentOverview>("/api/agent/overview");
  }

  agentProject(projectId: string): Promise<AgentProjectView> {
    return this.#request<AgentProjectView>(`/api/agent/projects/${projectId}`);
  }

  agentBoard(): Promise<AgentBoard> {
    return this.#request<AgentBoard>("/api/agent/board");
  }

  /** The person's goals and the tasks they became (AP-D034). */
  async agentJobs(): Promise<AgentJob[]> {
    return (await this.#request<{ jobs: AgentJob[] }>("/api/agent/jobs")).jobs;
  }

  jobCompletion(goalId: string): Promise<JobCompletionPreview> {
    return this.#request<JobCompletionPreview>(`/api/agent/jobs/${goalId}/completion`);
  }

  /** The person completes a job; the agents in `keep` stay (AP-D036). */
  completeJob(goalId: string, keep: readonly string[]): Promise<JobCompletionResult> {
    return this.#agentWrite(`/api/agent/jobs/${goalId}/complete`, {
      keepAgentSessionIds: keep,
      idempotencyKey: key(),
    });
  }

  jobRecord(goalId: string): Promise<JobRecord> {
    return this.#request<JobRecord>(`/api/agent/jobs/${goalId}/record`);
  }

  /** The person asks for changes to an open job after reading its result (AP-D052). */
  followUpJob(goalId: string, verbatim: string): Promise<Instruction> {
    return this.#agentWrite(`/api/agent/jobs/${goalId}/follow-up`, {
      verbatim,
      idempotencyKey: key(),
    });
  }

  jobConversation(goalId: string): Promise<JobConversation> {
    return this.#request<JobConversation>(`/api/agent/jobs/${goalId}/conversation`);
  }

  /**
   * The person writes in an open job's conversation; no new round starts (AP-D069). `to` names
   * the project whose 총괄 gets it: the job's own or another it asked (AP-D085).
   */
  replyInJob(goalId: string, verbatim: string, to?: string): Promise<Instruction> {
    return this.#agentWrite(`/api/agent/jobs/${goalId}/reply`, {
      verbatim,
      ...(to === undefined ? {} : { to }),
      idempotencyKey: key(),
    });
  }

  /** The person asks the job's orchestrators for its result report again (AP-D052). */
  /** What the agents in the person's own Panes proposed to hand over, waiting (AP-D075). */
  handovers(): Promise<{ handovers: PaneHandoverView[] }> {
    return this.#request(`/api/agent/handovers`);
  }

  /** The person sends a handover as written or edited: it becomes their own words. */
  sendHandover(handoverId: string, text: string): Promise<unknown> {
    return this.#agentWrite(`/api/agent/handovers/${handoverId}/send`, {
      text,
      idempotencyKey: key(),
    });
  }

  /** The person drops a handover; nothing of it is recorded. */
  dropHandover(handoverId: string): Promise<unknown> {
    return this.#agentWrite(`/api/agent/handovers/${handoverId}/drop`, {
      idempotencyKey: key(),
    });
  }

  /** The conversations the person opened in Panes, named, for the conversation map (AP-D080). */
  paneConversations(): Promise<{ panes: PaneConversation[] }> {
    return this.#request(`/api/agent/conversations`);
  }

  /** The person writes or clears a managed agent's one-line role. */
  setAgentRoleLine(agentSessionId: string, roleLine: string | null): Promise<AgentSession> {
    return this.#request(
      `/api/agent/sessions/${agentSessionId}/role-line`,
      { method: "PUT", body: JSON.stringify({ roleLine }) },
      true,
      true,
    );
  }

  /** The person writes or clears the one-line role of a conversation they opened. */
  setPaneRoleLine(paneId: string, roleLine: string | null): Promise<{ panes: PaneConversation[] }> {
    return this.#request(
      `/api/agent/conversations/${paneId}/role-line`,
      { method: "PUT", body: JSON.stringify({ roleLine }) },
      true,
      true,
    );
  }

  /** What was said to the person's own conversations, waiting over their Panes. */
  paneMessages(): Promise<{ messages: PaneMessage[] }> {
    return this.#request(`/api/agent/pane-messages`);
  }

  /** After the browser pasted a message into its Pane's input (no Enter). */
  putPaneMessage(messageId: string): Promise<PaneMessage> {
    return this.#agentWrite(`/api/agent/pane-messages/${messageId}/put`, {
      idempotencyKey: key(),
    });
  }

  dropPaneMessage(messageId: string): Promise<PaneMessage> {
    return this.#agentWrite(`/api/agent/pane-messages/${messageId}/drop`, {
      idempotencyKey: key(),
    });
  }

  /** A work place's drafts, oldest first (AP-D078). */
  drafts(workProjectId: string): Promise<{ drafts: WorkDraft[] }> {
    return this.#request(`/api/agent/drafts?workProjectId=${encodeURIComponent(workProjectId)}`);
  }

  /** Where a draft's picture is served, for an image. */
  draftPictureUrl(draftId: string): string {
    return currentAppPath(`/api/agent/drafts/${draftId}/picture`);
  }

  /** The person stars a draft or takes the star away. */
  starDraft(draftId: string, starred: boolean): Promise<WorkDraft> {
    return this.#agentWrite(`/api/agent/drafts/${draftId}/star`, {
      starred,
      idempotencyKey: key(),
    });
  }

  /** Every work place's preview (AP-D073). */
  previews(): Promise<{ previews: WorkPreviewView[] }> {
    return this.#request(`/api/agent/previews`);
  }

  /** The person starts a work place's preview again with its own command. */
  restartPreview(workProjectId: string): Promise<WorkPreviewView> {
    return this.#agentWrite(`/api/agent/previews/${workProjectId}/restart`, {
      idempotencyKey: key(),
    });
  }

  /** The person turns a preview off; Naru does not start it again until someone starts it. */
  stopPreview(workProjectId: string): Promise<WorkPreviewView> {
    return this.#agentWrite(`/api/agent/previews/${workProjectId}/stop`, {
      idempotencyKey: key(),
    });
  }

  requestJobReport(goalId: string): Promise<AgentJob> {
    return this.#agentWrite(`/api/agent/jobs/${goalId}/report-request`, { idempotencyKey: key() });
  }

  /** The person reopens a completed job with what to do next; its sessions resume. */
  reopenJob(
    goalId: string,
    verbatim: string,
  ): Promise<{ instruction: Instruction; resumed: AgentSession[]; failed: AgentSession[] }> {
    return this.#agentWrite(`/api/agent/jobs/${goalId}/reopen`, {
      verbatim,
      idempotencyKey: key(),
    });
  }

  /** "오케스트레이터에게 확인시키기": wakes the project's orchestrator to look again (AP-D034). */
  nudgeProject(projectId: string): Promise<unknown> {
    return this.#agentWrite(`/api/agent/projects/${projectId}/nudge`, { idempotencyKey: key() });
  }

  agentInstructions(agentSessionId: string): Promise<AgentInstructions> {
    return this.#request<AgentInstructions>(`/api/agent/agents/${agentSessionId}/instructions`);
  }

  agentTask(taskId: string): Promise<AgentTaskDetail> {
    return this.#request<AgentTaskDetail>(`/api/agent/tasks/${taskId}`);
  }

  /**
   * Events after `after`, of one project or (null) of all; `latest` reads the newest page instead of
   * the oldest (first load).
   */
  agentEvents(
    projectId: string | null,
    after: number,
    options: { readonly limit?: number; readonly latest?: boolean } = {},
  ): Promise<AgentEvent[]> {
    const query = new URLSearchParams({ after: String(after) });
    if (projectId !== null) query.set("projectId", projectId);
    if (options.limit !== undefined) query.set("limit", String(options.limit));
    if (options.latest === true) query.set("latest", "1");
    return this.#request<AgentEvent[]>(`/api/agent/events?${query.toString()}`);
  }

  agentRuntime(agentSessionId: string): Promise<AgentRuntimeState> {
    return this.#request<AgentRuntimeState>(`/api/agent/agents/${agentSessionId}/runtime`);
  }

  /**
   * A page of an agent's conversation (AP-D045): the newest, the one before a page read newest
   * first, or forward from a page's cursor (null: the start).
   */
  agentHistory(
    agentSessionId: string,
    read:
      { readonly latest: true } | { readonly before: string } | { readonly cursor: string | null },
  ): Promise<AgentHistoryWindow> {
    const query = new URLSearchParams();
    if ("latest" in read) query.set("latest", "1");
    else if ("before" in read) query.set("before", read.before);
    else if (read.cursor !== null) query.set("cursor", read.cursor);
    const search = query.toString();
    return this.#request<AgentHistoryWindow>(
      `/api/agent/agents/${agentSessionId}/history${search === "" ? "" : `?${search}`}`,
    );
  }

  createInstruction(scope: InstructionScope, verbatim: string): Promise<Instruction> {
    return this.#agentWrite("/api/agent/instructions", { scope, verbatim, idempotencyKey: key() });
  }

  approveIntentContract(intentContractId: string): Promise<IntentContract> {
    return this.#agentWrite(`/api/agent/intent-contracts/${intentContractId}/approve`, {
      idempotencyKey: key(),
    });
  }

  createManagedAgent(
    input:
      | {
          projectId: string;
          role: "project-orchestrator" | "worker" | "reviewer" | "specialist";
          runtime: "claude" | "codex";
        }
      | { role: "main-orchestrator"; hostProjectId: string; runtime: "claude" | "codex" },
  ): Promise<AgentSession> {
    return this.#agentWrite("/api/agent/agents", { ...input, idempotencyKey: key() });
  }

  launchAgent(agentSessionId: string): Promise<AgentRuntimeState> {
    return this.#agentWrite(`/api/agent/agents/${agentSessionId}/launch`, {});
  }

  stopAgent(agentSessionId: string): Promise<AgentRuntimeState> {
    return this.#agentWrite(`/api/agent/agents/${agentSessionId}/stop`, {});
  }

  /**
   * "직접 개입" (hold) in Chat or the TUI, or hand the agent back. `interrupt` stops a running turn
   * instead of waiting for it to end.
   */
  setAgentHold(
    agentSessionId: string,
    held: boolean,
    surface: "chat" | "tui" = "chat",
    interrupt = false,
  ): Promise<AgentSession> {
    return this.#agentWrite(`/api/agent/agents/${agentSessionId}/hold`, {
      held,
      ...(held ? { surface, ...(interrupt ? { interrupt } : {}) } : {}),
      idempotencyKey: key(),
    });
  }

  sendAgentTurn(agentSessionId: string, text: string, generation: number): Promise<unknown> {
    return this.#agentWrite(`/api/agent/agents/${agentSessionId}/turns`, {
      text,
      generation,
      idempotencyKey: key(),
    });
  }

  interruptAgent(agentSessionId: string, generation: number): Promise<AgentRuntimeState> {
    return this.#agentWrite(`/api/agent/agents/${agentSessionId}/interrupt`, { generation });
  }

  /** The person answers an approval whoever writes the conversation (AP-D017). */
  respondAgentApproval(
    agentSessionId: string,
    requestId: string,
    decision: AgentApprovalDecision,
  ): Promise<AgentRuntimeState> {
    return this.#agentWrite(
      `/api/agent/agents/${agentSessionId}/approvals/${encodeURIComponent(requestId)}`,
      { decision },
    );
  }

  /**
   * `seenDraftId`: the draft the person looked at (AP-D079); when the request moved on since,
   * Naru refuses the answer so they look again.
   */
  resolveHandoff(
    handoff: Handoff,
    decision: string,
    chosenOption: string | null,
    seenDraftId?: string | null,
  ): Promise<Handoff> {
    return this.#agentWrite<Handoff>(`/api/agent/handoffs/${handoff.id}/resolve`, {
      seenRound: handoff.round ?? 1,
      decision,
      ...(chosenOption === null ? {} : { chosenOption }),
      ...(seenDraftId === undefined || seenDraftId === null ? {} : { seenDraftId }),
      idempotencyKey: key(),
    }).catch((failure: unknown) => {
      if (failure instanceof ApiFailure && failure.code === "AGENT_REVISION_STALE") {
        throw new ApiFailure(
          "질문이나 시안이 바뀌어 답을 보내지 않았어요. 바뀐 내용을 확인하고 다시 답해 주세요.",
          failure.code,
          failure.status,
          failure.requestId,
        );
      }
      throw failure;
    });
  }

  /** What a request asks the person to look at: its draft, the current one, its alternatives. */
  handoffDrafts(handoffId: string): Promise<HandoffDrafts> {
    return this.#request(`/api/agent/handoffs/${handoffId}/drafts`);
  }

  /** Cleans up agents and processes that no longer run (AP-D033); their Panes are removed. */
  cleanupAgents(
    agentSessionIds: readonly string[],
    processIds: readonly string[],
  ): Promise<{ agents: AgentSession[]; processes: SharedProcess[]; panesKept: number }> {
    return this.#agentWrite("/api/agent/cleanup", {
      agentSessionIds,
      processIds,
      idempotencyKey: key(),
    });
  }

  setProcessHold(processId: string, held: boolean): Promise<SharedProcess> {
    return this.#agentWrite(`/api/agent/processes/${processId}/hold`, {
      held,
      idempotencyKey: key(),
    });
  }

  stopProcess(processId: string): Promise<SharedProcess> {
    return this.#agentWrite(`/api/agent/processes/${processId}/stop`, {});
  }

  // Rooms (AP-D087~D092) ------------------------------------------------------------------------

  /** Open rooms and those completed in the last day, each with its last words. */
  rooms(): Promise<{ rooms: RoomView[] }> {
    return this.#request(`/api/agent/rooms`);
  }

  conversationFrom(
    id: string,
    scope: { roomId: string } | { projectId: string },
  ): Promise<{ talk: readonly Talk[] }> {
    const query = new URLSearchParams(scope);
    return this.#request(`/api/agent/talk/${encodeURIComponent(id)}/next?${query.toString()}`);
  }

  room(roomId: string): Promise<RoomView> {
    return this.#request(`/api/agent/rooms/${roomId}`);
  }

  /**
   * The person opens a room: their words and the project's worker (AP-D087), on the coding agent
   * they pick or else the project's own (AP-D094).
   */
  openRoom(
    projectId: string,
    verbatim: string,
    fromTalkId?: string,
    runtime?: "claude" | "codex" | "antigravity",
  ): Promise<RoomView> {
    return this.#agentWrite(`/api/agent/rooms`, {
      projectId,
      verbatim,
      ...(fromTalkId === undefined ? {} : { fromTalkId }),
      ...(runtime === undefined ? {} : { runtime }),
      idempotencyKey: key(),
    });
  }

  /** Words in a room for whom the person chose (AP-D088). */
  sayInRoom(roomId: string, to: readonly string[], text: string): Promise<Talk> {
    return this.#agentWrite(`/api/agent/rooms/${roomId}/say`, {
      to,
      text,
      idempotencyKey: key(),
    });
  }

  projectPlace(projectId: string): Promise<ProjectPlaceView> {
    return this.#request(`/api/agent/projects/${projectId}/place`);
  }

  setProjectGuidance(
    projectId: string,
    text: string | null,
    expectedRevision: number,
  ): Promise<NonNullable<ProjectPlaceView["guidance"]>> {
    return this.#agentWrite(`/api/agent/projects/${projectId}/guidance`, {
      text,
      expectedRevision,
      idempotencyKey: key(),
    });
  }

  /** The person asks a project's orchestrator about now (AP-D087). */
  sayInPlace(projectId: string, text: string): Promise<Talk> {
    return this.#agentWrite(`/api/agent/projects/${projectId}/say`, {
      text,
      idempotencyKey: key(),
    });
  }

  stopRoom(roomId: string): Promise<StopResult> {
    return this.#agentWrite(`/api/agent/rooms/${roomId}/stop`, { idempotencyKey: key() });
  }

  stopProject(projectId: string): Promise<StopResult> {
    return this.#agentWrite(`/api/agent/projects/${projectId}/stop`, { idempotencyKey: key() });
  }

  roomBranches(): Promise<{ branches: readonly RoomBranch[] }> {
    return this.#request("/api/agent/room-worktrees");
  }
  compareBranches(projectId: string): Promise<ProjectBranches> {
    return this.#request(`/api/agent/projects/${projectId}/branches`);
  }
  branchAction(
    action: "prepare" | "merge",
    workProjectId: string,
    pair: BranchPair,
    requestId: string | null,
    roomCompletedAt: string | null,
  ): Promise<unknown> {
    return this.#agentWrite(`/api/agent/room-worktrees/${workProjectId}/${action}`, {
      pair,
      requestId,
      idempotencyKey: key(),
      ...(roomCompletedAt ? { roomCompletedAt } : {}),
    });
  }
  answerMerge(requestId: string, as: "person" | "lead", approve: boolean): Promise<MergeRequest> {
    return this.#agentWrite(`/api/agent/merge-requests/${requestId}/answer`, {
      as,
      approve,
      idempotencyKey: key(),
    });
  }

  answerWorkerLimit(roomId: string, allow: boolean): Promise<unknown> {
    return this.#agentWrite(`/api/agent/rooms/${roomId}/worker-limit`, {
      allow,
      idempotencyKey: key(),
    });
  }

  roomChanges(roomId: string): Promise<RoomChangesView> {
    return this.#request(`/api/agent/rooms/${roomId}/changes`);
  }

  roomDiff(
    roomId: string,
    taskId: string,
    path: string,
    workProjectId: string,
  ): Promise<{ diff: string }> {
    const query = new URLSearchParams({ taskId, path, workProjectId });
    return this.#request(`/api/agent/rooms/${roomId}/diff?${query.toString()}`);
  }

  roomDocument(
    roomId: string,
    documentId: string,
  ): Promise<{ document: RoomDocument; text: string }> {
    return this.#request(`/api/agent/rooms/${roomId}/documents/${documentId}`);
  }

  #agentWrite<T>(path: string, body: unknown): Promise<T> {
    return this.#request<T>(path, { method: "POST", body: JSON.stringify(body) }, true, true);
  }

  deletePane(paneId: string, workspaceVersion: number): Promise<Workspace> {
    return this.#request<Workspace>(
      `/api/panes/${paneId}`,
      { method: "DELETE", body: JSON.stringify({ workspaceVersion }) },
      true,
      true,
    );
  }

  async #request<T>(
    path: string,
    init: RequestInit = {},
    csrf = false,
    controlSurface = false,
    csrfRetried = false,
  ): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");
    if (init.body !== undefined) headers.set("Content-Type", "application/json");
    const sentCsrf = csrf ? this.#csrfToken : undefined;
    if (csrf) {
      if (!sentCsrf) throw new ApiFailure("로그인이 필요합니다.", "AUTH_REQUIRED", 401);
      headers.set(
        this.#authMode === "gateway-managed" ? WORKSTATION_GATEWAY_CSRF_HEADER : "x-csrf-token",
        sentCsrf,
      );
    }
    if (controlSurface) {
      if (this.#controlSurface === undefined) {
        throw new ApiFailure("현재 화면의 제어권이 필요합니다.", "LEASE_REQUIRED", 409);
      }
      headers.set(NARU_SURFACE_CONNECTION_HEADER, this.#controlSurface.connectionId);
      headers.set(NARU_SURFACE_GENERATION_HEADER, String(this.#controlSurface.generation));
    }

    let response: Response;
    try {
      const requestPath =
        path === "/_gateway" || path.startsWith("/_gateway/") ? path : currentAppPath(path);
      response = await fetch(requestPath, { ...init, headers, credentials: "same-origin" });
    } catch {
      throw new ApiFailure(
        "Naru 서버에 연결할 수 없습니다. 네트워크와 서버 상태를 확인해 주세요.",
        "NETWORK_UNAVAILABLE",
        0,
      );
    }
    if (!response.ok) {
      const errorBody = await readJson(response);
      const parsed = ApiErrorSchema.safeParse(errorBody);
      if (parsed.success) {
        const failure = new ApiFailure(
          parsed.data.message,
          parsed.data.code,
          response.status,
          parsed.data.requestId,
        );
        if (response.status === 401 && parsed.data.code === "AUTH_REQUIRED") {
          this.#notifyAuthenticationRequired();
        }
        throw failure;
      }
      if (
        csrf &&
        !csrfRetried &&
        response.status === 403 &&
        this.#authMode === "gateway-managed" &&
        gatewayFailureCode(errorBody) === "CSRF_DENIED"
      ) {
        // Another tab opened a Gateway app and rotated the session's CSRF token. The Gateway
        // refused this request before forwarding it, so one retry cannot repeat a write.
        if (this.#csrfToken === sentCsrf) await this.#refreshGatewayCsrf();
        return this.#request<T>(path, init, csrf, controlSurface, true);
      }
      const gatewayAuthentication = gatewayAuthenticationRequired(errorBody);
      if (response.status === 401 && gatewayAuthentication !== null) {
        this.#authMode = "gateway-managed";
        this.#notifyAuthenticationRequired();
        throw new ApiFailure(
          "로그인이 필요합니다.",
          "AUTH_REQUIRED",
          response.status,
          gatewayAuthentication.requestId,
        );
      }
      if (response.status === 401) this.#notifyAuthenticationRequired();
      throw new ApiFailure("요청을 처리하지 못했습니다.", "INTERNAL_ERROR", response.status);
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  #notifyAuthenticationRequired(): void {
    this.clearSession();
    for (const listener of this.#authenticationRequiredListeners) listener();
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function gatewayAuthenticationRequired(value: unknown): { readonly requestId: string } | null {
  const parsed = GatewayBrowserFailureResponseV1Schema.safeParse(value);
  return parsed.success && parsed.data.error.code === "AUTHENTICATION_REQUIRED"
    ? { requestId: parsed.data.requestId }
    : null;
}

function gatewayFailureCode(value: unknown): string | null {
  const parsed = GatewayBrowserFailureResponseV1Schema.safeParse(value);
  return parsed.success ? parsed.data.error.code : null;
}
