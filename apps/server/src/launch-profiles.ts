import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  AntigravitySessionIdSchema,
  ClaudeSessionIdSchema,
  CodexSessionIdSchema,
  type CodexLaunchProfile,
} from "@naru/contracts";
import type { PaneContext } from "./database.js";
import { claudeActivityHookSettings } from "./claude-activity-events.js";
import { AppError } from "./errors.js";

const CODEX_CHECK_TTL_MS = 30_000;
const DOCTOR_TIMEOUT_MS = 15_000;
const DOCTOR_MAX_BUFFER = 2 * 1024 * 1024;
const NARU_PTY_HOSTED_ENVIRONMENT_KEY = "NARU_PTY_HOSTED";

interface CodexProfileDefinition {
  readonly id: CodexLaunchProfile;
  readonly model?: "gpt-5.6-luna";
  readonly reasoningEffort: "xhigh" | "medium";
  readonly serviceTier: "default";
}

const CODEX_PROFILES: Readonly<Record<CodexLaunchProfile, CodexProfileDefinition>> = {
  "codex-main": {
    id: "codex-main",
    reasoningEffort: "xhigh",
    serviceTier: "default",
  },
  "codex-quick": {
    id: "codex-quick",
    model: "gpt-5.6-luna",
    reasoningEffort: "medium",
    serviceTier: "default",
  },
};

/** Pane profile of a Naru-managed Claude agent (AP-T14). Not creatable through the Pane API. */
export const CLAUDE_AGENT_LAUNCH_PROFILE = "claude-agent";
/** Pane profile of a Naru-managed Codex agent (AP-T13). Not creatable through the Pane API. */
export const CODEX_AGENT_LAUNCH_PROFILE = "codex-agent";
/** Pane profile of a Naru-managed Antigravity agent (AP-D094). Not creatable through the Pane API. */
export const ANTIGRAVITY_AGENT_LAUNCH_PROFILE = "antigravity-agent";

export interface PaneLaunchCommand {
  readonly file: string;
  readonly args: string[];
  readonly environment: Record<string, string>;
  /**
   * Values the Host-side integration launcher must add to the process it starts (the Host's own
   * environment policy supplies the rest). Already included in `environment`.
   */
  readonly launcherEnvironment?: Readonly<Record<string, string>>;
}

/** A stdio MCP server Naru gives a Pane's agent: Naru's tools for the person's own Pane (AP-D075). */
export interface NaruMcpServer {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

export interface PaneLaunchResolver {
  /**
   * `launch`: the command is for a process starting now, so Naru may mint what it carries (the
   * Pane's Naru tools). Without it nothing is minted, e.g. for a check before a launch.
   */
  resolve(context: PaneContext, purpose?: "launch"): PaneLaunchCommand;
  /** Checks that a launch could succeed without issuing anything single-use. */
  preflight?(context: PaneContext): void;
}

/** Resolves `codex-agent` Panes; owned by the managed agent runtime (AP-T13). */
export interface CodexAgentPaneLaunchResolver {
  preflight(context: PaneContext): void;
  resolve(
    context: PaneContext,
    base: {
      readonly codexExecutable: string;
      readonly environment: Record<string, string>;
      readonly profileArgs: readonly string[];
    },
  ): PaneLaunchCommand;
}

/** Resolves `claude-agent` Panes; owned by the managed agent runtime. */
export interface AgentPaneLaunchResolver {
  preflight(context: PaneContext): void;
  resolve(
    context: PaneContext,
    base: { readonly claudeExecutable: string; readonly environment: Record<string, string> },
  ): PaneLaunchCommand;
}

/** Resolves `antigravity-agent` Panes: the Node runner that drives `agy acp` (AP-D094). */
export interface AntigravityAgentPaneLaunchResolver {
  preflight(context: PaneContext): void;
  resolve(
    context: PaneContext,
    base: { readonly environment: Record<string, string> },
  ): PaneLaunchCommand;
}

export interface CommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number | null;
  readonly error?: Error;
}

export type CommandRunner = (
  file: string,
  args: readonly string[],
  options: { cwd: string; env: Record<string, string> },
) => CommandResult;

export interface LaunchProfileRegistryOptions {
  readonly codexExecutable?: string;
  readonly claudeExecutable?: string;
  readonly antigravityExecutable?: string;
  readonly claudeActivityHookCommand?: string;
  readonly codexSessionHookCommand?: string;
  readonly environment?: NodeJS.ProcessEnv;
  readonly commandRunner?: CommandRunner;
  readonly now?: () => number;
  readonly agentPanes?: AgentPaneLaunchResolver;
  readonly codexAgentPanes?: CodexAgentPaneLaunchResolver;
  readonly antigravityAgentPanes?: AntigravityAgentPaneLaunchResolver;
  /**
   * Naru's tools for the person's own Claude and Codex Panes (AP-D075): the MCP server, with a
   * credential bound to the Pane, minted at each launch.
   */
  readonly personPaneTools?: (paneId: string) => NaruMcpServer | undefined;
}

export class LaunchProfileRegistry implements PaneLaunchResolver {
  readonly #codexExecutable: string | undefined;
  readonly #claudeExecutable: string | undefined;
  readonly #antigravityExecutable: string | undefined;
  readonly #claudeActivityHookCommand: string | undefined;
  readonly #codexSessionHookCommand: string | undefined;
  readonly #environment: NodeJS.ProcessEnv;
  readonly #commandRunner: CommandRunner;
  readonly #now: () => number;
  readonly #agentPanes: AgentPaneLaunchResolver | undefined;
  readonly #codexAgentPanes: CodexAgentPaneLaunchResolver | undefined;
  readonly #antigravityAgentPanes: AntigravityAgentPaneLaunchResolver | undefined;
  readonly #personPaneTools: ((paneId: string) => NaruMcpServer | undefined) | undefined;
  #codexCheckedAt = 0;

  constructor(options: LaunchProfileRegistryOptions = {}) {
    this.#codexExecutable = options.codexExecutable;
    this.#claudeExecutable = options.claudeExecutable;
    this.#antigravityExecutable = options.antigravityExecutable;
    this.#claudeActivityHookCommand = options.claudeActivityHookCommand;
    this.#codexSessionHookCommand = options.codexSessionHookCommand;
    this.#environment = options.environment ?? process.env;
    this.#commandRunner = options.commandRunner ?? runCommand;
    this.#now = options.now ?? Date.now;
    this.#agentPanes = options.agentPanes;
    this.#codexAgentPanes = options.codexAgentPanes;
    this.#antigravityAgentPanes = options.antigravityAgentPanes;
    this.#personPaneTools = options.personPaneTools;
  }

  preflight(context: PaneContext): void {
    if (
      context.pane.kind === "claude" &&
      context.pane.launchProfile === CLAUDE_AGENT_LAUNCH_PROFILE
    ) {
      this.#requireAgentPanes().preflight(context);
      this.#authenticatedClaude(context, childEnvironment(this.#environment));
      return;
    }
    if (
      context.pane.kind === "codex" &&
      context.pane.launchProfile === CODEX_AGENT_LAUNCH_PROFILE
    ) {
      this.#requireCodexAgentPanes().preflight(context);
      const executable = resolveCodexExecutable(this.#codexExecutable, this.#environment);
      this.#ensureCodexAvailable(
        executable,
        context.projectPath,
        childEnvironment(this.#environment),
      );
      return;
    }
    if (
      context.pane.kind === "antigravity" &&
      context.pane.launchProfile === ANTIGRAVITY_AGENT_LAUNCH_PROFILE
    ) {
      this.#requireAntigravityAgentPanes().preflight(context);
      this.antigravityExecutable();
      return;
    }
    this.resolve(context);
  }

  resolve(context: PaneContext, purpose?: "launch"): PaneLaunchCommand {
    const environment = childEnvironment(this.#environment);
    // Only a process starting now gets the Pane's Naru tools: their credential is minted here.
    const paneTools = (): NaruMcpServer | undefined =>
      purpose === "launch" ? this.#personPaneTools?.(context.pane.id) : undefined;
    if (context.pane.kind === "terminal") {
      if (context.pane.launchProfile !== "shell") {
        throw new AppError("REQUEST_INVALID", 409, "허용되지 않은 터미널 실행 프로필입니다.");
      }
      return { file: resolveShell(this.#environment), args: ["-l"], environment };
    }

    if (context.pane.kind === "claude") {
      if (context.pane.launchProfile === CLAUDE_AGENT_LAUNCH_PROFILE) {
        const agentPanes = this.#requireAgentPanes();
        const claudeExecutable = this.#authenticatedClaude(context, environment);
        return agentPanes.resolve(context, { claudeExecutable, environment });
      }
      if (context.pane.launchProfile !== "claude-code") {
        throw new AppError("REQUEST_INVALID", 409, "허용되지 않은 Claude Code 실행 프로필입니다.");
      }
      const executable = this.#authenticatedClaude(context, environment);
      const tools = paneTools();
      const args =
        this.#claudeActivityHookCommand === undefined && tools === undefined
          ? []
          : [
              "--settings",
              personClaudeSettings(this.#claudeActivityHookCommand, tools !== undefined),
            ];
      // Added to the person's own MCP servers, not in place of them (no --strict-mcp-config).
      if (tools !== undefined) {
        args.push(
          "--mcp-config",
          JSON.stringify({
            mcpServers: {
              naru: {
                type: "stdio",
                command: tools.command,
                args: [...tools.args],
                env: { ...tools.env },
              },
            },
          }),
        );
      }
      const sessionId = ClaudeSessionIdSchema.safeParse(context.pane.claudeSessionId);
      if (sessionId.success) args.push("--resume", sessionId.data);
      return { file: executable, args, environment };
    }

    if (context.pane.kind === "antigravity") {
      if (context.pane.launchProfile === ANTIGRAVITY_AGENT_LAUNCH_PROFILE) {
        // The agent's runner starts agy itself; the Pane only needs agy to exist (AP-D094).
        this.antigravityExecutable();
        return this.#requireAntigravityAgentPanes().resolve(context, { environment });
      }
      if (context.pane.launchProfile !== "antigravity") {
        throw new AppError("REQUEST_INVALID", 409, "허용되지 않은 Antigravity 실행 프로필입니다.");
      }
      // agy owns authentication and model selection; Naru only reopens the Pane's conversation.
      const executable = this.antigravityExecutable();
      const sessionId = AntigravitySessionIdSchema.safeParse(context.pane.antigravitySessionId);
      const args = sessionId.success ? ["--conversation", sessionId.data] : [];
      return { file: executable, args, environment };
    }

    if (context.pane.kind !== "codex") {
      throw new AppError("REQUEST_INVALID", 400, "읽기 전용 Pane은 프로세스를 실행하지 않습니다.");
    }
    if (context.pane.launchProfile === CODEX_AGENT_LAUNCH_PROFILE) {
      const codexAgentPanes = this.#requireCodexAgentPanes();
      const codexExecutable = resolveCodexExecutable(this.#codexExecutable, this.#environment);
      this.#ensureCodexAvailable(codexExecutable, context.projectPath, environment);
      return codexAgentPanes.resolve(context, {
        codexExecutable,
        environment,
        profileArgs: codexArguments(
          CODEX_PROFILES["codex-main"],
          null,
          this.#codexSessionHookCommand,
        ),
      });
    }

    const profile = codexProfile(context.pane.launchProfile);
    const executable = resolveCodexExecutable(this.#codexExecutable, this.#environment);
    this.#ensureCodexAvailable(executable, context.projectPath, environment);
    const tools = paneTools();
    return {
      file: executable,
      args: codexArguments(
        profile,
        context.pane.codexSessionResumable ? context.pane.codexSessionId : null,
        this.#codexSessionHookCommand,
        tools === undefined ? [] : codexMcpOverrides(tools),
      ),
      environment,
    };
  }

  #authenticatedClaude(context: PaneContext, environment: Record<string, string>): string {
    const executable = resolveClaudeExecutable(this.#claudeExecutable, this.#environment);
    const status = this.#commandRunner(executable, ["auth", "status"], {
      cwd: context.projectPath,
      env: environment,
    });
    if (status.error || status.status !== 0 || !isClaudeAuthenticated(status.stdout)) {
      throw new AppError(
        "CLAUDE_AUTH_REQUIRED",
        503,
        "Claude Code 인증이 필요합니다. Mac mini에서 claude auth login을 완료해 주세요.",
      );
    }
    return executable;
  }

  #requireCodexAgentPanes(): CodexAgentPaneLaunchResolver {
    if (this.#codexAgentPanes === undefined) {
      throw new AppError(
        "AGENT_RUNTIME_UNAVAILABLE",
        503,
        "관리형 Codex 에이전트 실행 환경이 설정되지 않았습니다.",
      );
    }
    return this.#codexAgentPanes;
  }

  #requireAgentPanes(): AgentPaneLaunchResolver {
    if (this.#agentPanes === undefined) {
      throw new AppError(
        "AGENT_RUNTIME_UNAVAILABLE",
        503,
        "관리형 Claude 에이전트 실행 환경이 설정되지 않았습니다.",
      );
    }
    return this.#agentPanes;
  }

  #requireAntigravityAgentPanes(): AntigravityAgentPaneLaunchResolver {
    if (this.#antigravityAgentPanes === undefined) {
      throw new AppError(
        "AGENT_RUNTIME_UNAVAILABLE",
        503,
        "관리형 Antigravity 에이전트 실행 환경이 설정되지 않았습니다.",
      );
    }
    return this.#antigravityAgentPanes;
  }

  /** The `agy` this instance runs, for the person's Panes and Naru's agents alike (D026). */
  antigravityExecutable(): string {
    return resolveAntigravityExecutable(this.#antigravityExecutable, this.#environment);
  }

  #ensureCodexAvailable(
    executable: string,
    cwd: string,
    environment: Record<string, string>,
  ): void {
    const now = this.#now();
    if (this.#codexCheckedAt > 0 && now - this.#codexCheckedAt < CODEX_CHECK_TTL_MS) return;

    const result = this.#commandRunner(executable, ["doctor", "--json"], {
      cwd,
      env: environment,
    });
    if (isMissingExecutableError(result.error)) throwCodexExecutableMissing();
    if (result.error) {
      throw new AppError(
        "CODEX_CONFIG_INVALID",
        503,
        "Codex 설정 상태를 확인하지 못했습니다. Mac mini에서 codex doctor를 실행해 주세요.",
      );
    }

    const report = parseDoctorReport(result.stdout);
    if (checkStatus(report, "installation") !== "ok") throwCodexExecutableMissing();
    if (checkStatus(report, "auth.credentials") !== "ok") {
      throw new AppError(
        "CODEX_AUTH_REQUIRED",
        503,
        "Codex 인증이 필요합니다. Mac mini에서 codex login을 완료해 주세요.",
      );
    }
    if (checkStatus(report, "config.load") !== "ok") {
      throw new AppError(
        "CODEX_CONFIG_INVALID",
        503,
        "Codex 설정을 읽지 못했습니다. Mac mini에서 codex doctor를 실행해 주세요.",
      );
    }
    this.#codexCheckedAt = now;
  }
}

function resolveClaudeExecutable(
  configured: string | undefined,
  environment: NodeJS.ProcessEnv,
): string {
  if (configured !== undefined && isAbsolute(configured) && isExecutableFile(configured))
    return configured;
  if (configured === undefined) {
    for (const directory of (environment.PATH ?? "").split(":")) {
      if (!directory) continue;
      const candidate = join(directory, "claude");
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  throw new AppError(
    "CLAUDE_EXECUTABLE_MISSING",
    503,
    "Claude Code CLI 설치 경로를 확인해 주세요.",
  );
}

function resolveAntigravityExecutable(
  configured: string | undefined,
  environment: NodeJS.ProcessEnv,
): string {
  if (configured !== undefined && isAbsolute(configured) && isExecutableFile(configured))
    return configured;
  if (configured === undefined) {
    for (const directory of (environment.PATH ?? "").split(":")) {
      if (!directory) continue;
      const candidate = join(directory, "agy");
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  throw new AppError(
    "ANTIGRAVITY_EXECUTABLE_MISSING",
    503,
    "Antigravity CLI(agy) 설치 경로를 확인해 주세요.",
  );
}

function isClaudeAuthenticated(output: string): boolean {
  try {
    const value: unknown = JSON.parse(output);
    return (
      typeof value === "object" && value !== null && "loggedIn" in value && value.loggedIn === true
    );
  } catch {
    return false;
  }
}

function codexProfile(profileId: string): CodexProfileDefinition {
  if (profileId === "codex-main" || profileId === "codex-quick") {
    return CODEX_PROFILES[profileId];
  }
  throw new AppError("CODEX_CONFIG_INVALID", 409, "허용된 Codex 실행 프로필을 찾을 수 없습니다.");
}

/** Claude flag settings for the person's own Pane: Naru's activity hooks, and its tools allowed. */
function personClaudeSettings(hookCommand: string | undefined, naruTools: boolean): string {
  const settings =
    hookCommand === undefined
      ? {}
      : (JSON.parse(claudeActivityHookSettings(hookCommand)) as Record<string, unknown>);
  // Calling them only proposes: the person sends what they hand over from the bar (AP-D075).
  return JSON.stringify(
    naruTools ? { ...settings, permissions: { allow: ["mcp__naru"] } } : settings,
  );
}

/** Codex `--config` overrides that add Naru's MCP server for the person's own Pane (AP-D075). */
function codexMcpOverrides(server: NaruMcpServer): string[] {
  const toml = (value: string): string => {
    if (value.length > 4_096 || /[\r\n\0]/.test(value)) {
      throw new AppError("CODEX_CONFIG_INVALID", 500, "Naru 도구 설정이 올바르지 않습니다.");
    }
    return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  };
  const env = Object.entries(server.env)
    .map(([name, value]) => {
      if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) {
        throw new AppError("CODEX_CONFIG_INVALID", 500, "Naru 도구 설정이 올바르지 않습니다.");
      }
      return `${name}=${toml(value)}`;
    })
    .join(",");
  return [
    `mcp_servers.naru.command=${toml(server.command)}`,
    `mcp_servers.naru.args=[${server.args.map(toml).join(",")}]`,
    `mcp_servers.naru.env={${env}}`,
  ];
}

function codexArguments(
  profile: CodexProfileDefinition,
  codexSessionId: string | null,
  sessionHookCommand: string | undefined,
  extraConfig: readonly string[] = [],
): string[] {
  const args: string[] = [
    "--config",
    `model_reasoning_effort="${profile.reasoningEffort}"`,
    "--config",
    `service_tier="${profile.serviceTier}"`,
    "--sandbox",
    "workspace-write",
    "--ask-for-approval",
    "on-request",
  ];
  if (profile.model !== undefined) args.unshift("--model", profile.model);
  if (sessionHookCommand !== undefined) {
    for (const override of codexHookOverrides(sessionHookCommand)) {
      args.push("--config", override);
    }
  }
  for (const override of extraConfig) args.push("--config", override);
  if (codexSessionId !== null) {
    const parsedSessionId = CodexSessionIdSchema.safeParse(codexSessionId);
    if (!parsedSessionId.success) {
      throw new AppError(
        "CODEX_CONFIG_INVALID",
        409,
        "저장된 Codex session ID가 올바르지 않습니다.",
      );
    }
    args.push("resume", parsedSessionId.data);
  }
  return args;
}

function codexHookOverrides(command: string): string[] {
  if (command.length === 0 || command.length > 1_024 || /[\r\n\0]/.test(command)) {
    throw new AppError("CODEX_CONFIG_INVALID", 500, "Codex session hook 설정이 올바르지 않습니다.");
  }
  const escapedCommand = command.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  const commandHook = `hooks=[{type="command",command="${escapedCommand}",timeout=3}]`;
  return [
    `hooks.SessionStart=[{matcher="^(startup|resume|clear)$",${commandHook}}]`,
    `hooks.UserPromptSubmit=[{${commandHook}}]`,
    `hooks.PermissionRequest=[{matcher=".*",${commandHook}}]`,
    `hooks.PostToolUse=[{matcher=".*",${commandHook}}]`,
    `hooks.Stop=[{${commandHook}}]`,
  ];
}

function resolveCodexExecutable(
  configured: string | undefined,
  environment: NodeJS.ProcessEnv,
): string {
  if (configured !== undefined) {
    if (!isAbsolute(configured) || !isExecutableFile(configured)) throwCodexExecutableMissing();
    return configured;
  }

  for (const directory of (environment.PATH ?? "").split(":")) {
    if (!directory) continue;
    const candidate = join(directory, "codex");
    if (isExecutableFile(candidate)) return candidate;
  }
  return throwCodexExecutableMissing();
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function throwCodexExecutableMissing(): never {
  throw new AppError(
    "CODEX_EXECUTABLE_MISSING",
    503,
    "Codex CLI를 찾을 수 없습니다. Mac mini의 설치 상태를 확인해 주세요.",
  );
}

function isMissingExecutableError(error: Error | undefined): boolean {
  return error !== undefined && "code" in error && error.code === "ENOENT";
}

function parseDoctorReport(stdout: string): unknown {
  try {
    return JSON.parse(stdout) as unknown;
  } catch {
    throw new AppError(
      "CODEX_CONFIG_INVALID",
      503,
      "Codex 진단 결과를 읽지 못했습니다. Codex CLI를 업데이트해 주세요.",
    );
  }
}

function checkStatus(report: unknown, checkId: string): string | undefined {
  if (!isRecord(report) || !isRecord(report.checks)) return undefined;
  const check = report.checks[checkId];
  if (!isRecord(check) || typeof check.status !== "string") return undefined;
  return check.status;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveShell(environment: NodeJS.ProcessEnv): string {
  const configured = environment.SHELL;
  return configured?.startsWith("/") ? configured : "/bin/zsh";
}

function childEnvironment(source: NodeJS.ProcessEnv): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && !key.startsWith("NARU_")) environment[key] = value;
  }
  environment.TERM = "xterm-256color";
  environment.COLORTERM = "truecolor";
  environment[NARU_PTY_HOSTED_ENVIRONMENT_KEY] = "1";
  delete environment.NO_COLOR;
  return environment;
}

function runCommand(
  file: string,
  args: readonly string[],
  options: { cwd: string; env: Record<string, string> },
): CommandResult {
  const result = spawnSync(file, args, {
    cwd: options.cwd,
    env: options.env,
    encoding: "utf8",
    timeout: DOCTOR_TIMEOUT_MS,
    maxBuffer: DOCTOR_MAX_BUFFER,
  });
  return {
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    status: result.status,
    ...(result.error === undefined ? {} : { error: result.error }),
  };
}
