import type { AgentSession } from "@naru/contracts/naru-agent/v1";
import {
  NARU_AGENT_CAPABILITY_ENV,
  NARU_AGENT_SOCKET_ENV,
} from "../../agent-platform/agent-socket.js";
import { nativeSessionName, type AgentPlatformCore } from "../../agent-platform/core.js";
import type { NaruRepository, PaneContext } from "../../database.js";
import { AppError } from "../../errors.js";
import type {
  AntigravityAgentPaneLaunchResolver,
  PaneLaunchCommand,
} from "../../launch-profiles.js";
import type { NaruSessionFacade } from "../../session-facade.js";
import type { AntigravityRunnerPlan } from "../channel-protocol.js";
import type { NodeCommand } from "../claude/agent-panes.js";
import { managedAgentIdentity, orchestrationGuidance } from "../orchestration-skill.js";
import type { RunnerEnvironment, RunnerLauncher } from "../supervisor.js";

const SYSTEM = { kind: "system" } as const;

export interface AntigravityAgentLaunchConfig {
  readonly node: NodeCommand;
  readonly entries: { readonly runner: string; readonly mcp: string };
  readonly agentSocketPath: string;
  /** The `agy` Naru runs for its agents, as the person's Antigravity Pane resolves it (D026). */
  readonly antigravityExecutable: () => string;
}

/**
 * Hosts Naru-managed Antigravity agents in Panes (AP-D094): the Pane's Host PTY runs the Node
 * runner, which drives `agy acp`. Only workers, specialists and reviewers run here; orchestrators
 * stay Claude or Codex. Every plan mints a fresh agent capability and revokes the previous ones.
 */
export class AntigravityAgentPanes implements AntigravityAgentPaneLaunchResolver, RunnerLauncher {
  readonly #config: AntigravityAgentLaunchConfig;
  readonly #core: AgentPlatformCore;
  readonly #repository: NaruRepository;
  readonly #sessions: () => NaruSessionFacade;
  readonly #runnerEnvironment: (agentSessionId: string) => RunnerEnvironment;

  constructor(options: {
    readonly config: AntigravityAgentLaunchConfig;
    readonly core: AgentPlatformCore;
    readonly repository: NaruRepository;
    readonly sessions: () => NaruSessionFacade;
    readonly runnerEnvironment: (agentSessionId: string) => RunnerEnvironment;
  }) {
    this.#config = options.config;
    this.#core = options.core;
    this.#repository = options.repository;
    this.#sessions = options.sessions;
    this.#runnerEnvironment = options.runnerEnvironment;
  }

  async launch(
    agentSessionId: string,
    options: { readonly hostProjectId?: string } = {},
  ): Promise<void> {
    const agent = this.#core.getAgentSession(SYSTEM, agentSessionId);
    if (agent.runtime !== "antigravity") {
      throw new AppError("AGENT_INVALID_STATE", 409, "Antigravity 에이전트가 아닙니다.");
    }
    requireAntigravityRole(agent);
    const pane = this.#repository.createAgentPane(
      agentSessionId,
      `Antigravity ${agent.role} · ${nativeSessionName(agent.id)}`,
      options.hostProjectId,
    );
    await this.#sessions().start(pane.id);
  }

  /** Ends the Pane's Host session (waiting for it to exit) but keeps the Pane and its binding. */
  async stop(agentSessionId: string): Promise<void> {
    const paneId = this.#core.getAgentSession(SYSTEM, agentSessionId).paneId;
    if (paneId === null || this.#repository.getPaneContext(paneId) === undefined) return;
    await this.#sessions().remove(paneId);
  }

  preflight(context: PaneContext): void {
    requireAntigravityRole(this.#agentFor(context));
  }

  resolve(
    context: PaneContext,
    base: { readonly environment: Record<string, string> },
  ): PaneLaunchCommand {
    const agent = this.#agentFor(context);
    requireAntigravityRole(agent);
    const launcherEnvironment = { ...this.#runnerEnvironment(agent.id) };
    return {
      file: this.#config.node.file,
      args: [...this.#config.node.args, this.#config.entries.runner],
      environment: { ...base.environment, ...launcherEnvironment },
      launcherEnvironment,
    };
  }

  /** The runner's plan; asked for by a fresh runner when it first reaches Naru. */
  plan(agent: AgentSession): AntigravityRunnerPlan {
    requireAntigravityRole(agent);
    const context = this.#paneContext(agent);
    this.#core.revokeAgentCapabilities(SYSTEM, agent.id);
    const capability = this.#core.issueAgentCapability(SYSTEM, agent.id);
    return {
      runtime: "antigravity",
      executable: this.#config.antigravityExecutable(),
      cwd: context.projectPath,
      resumeRef: agent.runtimeSessionRef,
      // The person's choice (AP-D094): a room shows no approval prompts, so agy decides itself.
      mode: "auto",
      mcpServers: [
        {
          name: "naru",
          command: this.#config.node.file,
          args: [...this.#config.node.args, this.#config.entries.mcp],
          env: [
            { name: NARU_AGENT_SOCKET_ENV, value: this.#config.agentSocketPath },
            { name: NARU_AGENT_CAPABILITY_ENV, value: capability },
          ],
        },
      ],
      instructions: orchestrationGuidance(
        agent.role,
        managedAgentIdentity(agent, nativeSessionName(agent.id)),
      ),
    };
  }

  #agentFor(context: PaneContext): AgentSession {
    const agent = this.#repository.agentPlatform.findAgentSessionByPane(context.pane.id);
    if (agent === null || agent.runtime !== "antigravity") {
      throw new AppError("AGENT_NOT_FOUND", 404, "Pane에 연결된 Antigravity 에이전트가 없습니다.");
    }
    return agent;
  }

  #paneContext(agent: AgentSession): PaneContext {
    const context =
      agent.paneId === null ? undefined : this.#repository.getPaneContext(agent.paneId);
    if (context === undefined) {
      throw new AppError("AGENT_INVALID_STATE", 409, "에이전트 Pane이 없습니다.");
    }
    return context;
  }
}

/** An orchestrator is Claude or Codex (AP-D094); its read-only form is not defined for agy. */
function requireAntigravityRole(agent: AgentSession): void {
  if (agent.role === "project-orchestrator" || agent.role === "main-orchestrator") {
    throw new AppError(
      "AGENT_RUNTIME_UNAVAILABLE",
      409,
      "Antigravity는 작업자·리뷰어로만 띄웁니다. 총괄은 Claude나 Codex로 띄워 주세요.",
    );
  }
}
