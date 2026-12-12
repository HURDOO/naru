import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.js";
import { CODEX_SESSION_HOOK_COMMAND, CodexSessionHookServer } from "./codex-session-hook.js";
import { CLAUDE_ACTIVITY_HOOK_COMMAND } from "./claude-activity-hook-client.js";
import { loadConfig } from "./config.js";
import { NaruRepository } from "./database.js";
import { ProjectPathPolicy } from "./path-policy.js";
import { PtySupervisor } from "./pty.js";
import { LaunchProfileRegistry } from "./launch-profiles.js";
import { safeErrorFields } from "./observability.js";
import { loadSecureEnvironmentFile } from "./environment-file.js";
import { createGracefulShutdownHandler } from "./shutdown.js";
import { DurableHostSessionFacade } from "./durable-session-facade.js";
import { UdsDurableSessionLifecycleClient } from "./durable-session-host-client.js";
import { UdsDurableSessionStreamPort } from "./durable-session-stream-port.js";
import { NaruCodexIntegration } from "./integrations/codex/port.js";
import { NaruAntigravityIntegration, NaruClaudeIntegration } from "./integrations/claude/port.js";
import { CodexIntegrationServer } from "./integrations/codex/server.js";
import { AgentPlatformCore } from "./agent-platform/core.js";
import {
  AgentSocketServer,
  NARU_AGENT_CAPABILITY_ENV,
  NARU_AGENT_SOCKET_ENV,
  NARU_AGENT_TOOLSET_ENV,
} from "./agent-platform/agent-socket.js";
import { OrchestratorWakeups } from "./agent-platform/wakeups.js";
import { AntigravityAgentPanes } from "./agent-runtime/antigravity/agent-panes.js";
import { ClaudeAgentPanes } from "./agent-runtime/claude/agent-panes.js";
import { CodexAgentPanes } from "./agent-runtime/codex/agent-panes.js";
import { RuntimeLaunchers } from "./agent-runtime/agent-launchers.js";
import {
  RuntimeChannelServer,
  runtimeChannelSocketPath,
} from "./agent-runtime/runtime-channel-server.js";
import { ManagedAgentSupervisor } from "./agent-runtime/supervisor.js";
import { SharedProcessRuntime } from "./agent-runtime/shared-processes.js";
import { AGENT_GIT_TIMEOUT_MS, AgentWorkspace } from "./agent-runtime/workspace.js";
import { GitMetadataAdapter, SystemGitCommandRunner } from "./git-metadata.js";
import { ProjectCatalogService } from "./project-catalog.js";
import { ProjectDocumentReader } from "./project-documents.js";
import { ProjectFileService } from "./project-files.js";
import { HoldMonitor } from "./agent-runtime/hold-monitor.js";
import { JobReportMonitor } from "./agent-platform/job-reports.js";
import { OutsideChangeWatch } from "./agent-runtime/outside-changes.js";
import { WorkPreviews } from "./agent-runtime/previews.js";
import { ChromeDraftCamera, WorkDrafts } from "./agent-runtime/drafts.js";
import { StallMonitor } from "./agent-platform/stalls.js";
import { JobWorkspaceSync } from "./agent-runtime/job-workspaces.js";
import { answersHttp, privateIPv4, reachOf, tailnetIPv4 } from "./agent-runtime/lan-address.js";
import { LeaseManager } from "./lease.js";
import type { NaruSessionFacade } from "./session-facade.js";

const projectRoot = new URL("../../../", import.meta.url);
loadRootEnvironment(projectRoot);

const config = loadConfig(process.env, fileURLToPath(projectRoot));
const sessionRuntime = config.sessionRuntime ?? { owner: "legacy" as const };
const repository = NaruRepository.openDataDirectory(config.dataDir, {
  sessionOwner: sessionRuntime.owner,
  defaultAgentPaneKind: config.defaultAgentPaneKind ?? "codex",
});
const pathPolicy = await ProjectPathPolicy.create(config.projectRoots, {
  allowExactRoots: config.exactProjectRoots ?? [],
});
// Agent Platform is opt-in (NARU_AGENT_PLATFORM=1); without it nothing agent-related starts.
const agentPlatform = config.agentPlatform
  ? new AgentPlatformCore(repository.agentPlatform)
  : undefined;
const agentSocket =
  agentPlatform === undefined ? undefined : new AgentSocketServer(config.dataDir, agentPlatform);
let supervisor: NaruSessionFacade;
let managedAgents: ManagedAgentSupervisor | undefined;
// Managed Claude agents run in Host PTY Panes and need the user-installed SDK (AP-D012).
const agentPanes =
  agentPlatform !== undefined &&
  agentSocket !== undefined &&
  sessionRuntime.owner === "durable-host" &&
  config.claudeExecutable !== undefined &&
  config.claudeAgentSdkPath !== undefined
    ? new ClaudeAgentPanes({
        config: {
          claudeExecutable: config.claudeExecutable,
          sdkEntry: config.claudeAgentSdkPath,
          ...agentProcessEntries(config.environment === "production"),
          agentSocketPath: agentSocket.socketPath,
          activityHookCommand: CLAUDE_ACTIVITY_HOOK_COMMAND,
        },
        core: agentPlatform,
        repository,
        sessions: () => supervisor,
        runnerEnvironment: (agentSessionId) => {
          if (managedAgents === undefined) throw new Error("Managed agents are not running.");
          return managedAgents.runnerEnvironment(agentSessionId);
        },
      })
    : undefined;
// Managed Codex agents reuse the Codex Pane relay (AP-T13); the CLI is checked at launch.
const codexAgentPanes =
  agentPlatform !== undefined &&
  agentSocket !== undefined &&
  sessionRuntime.owner === "durable-host"
    ? new CodexAgentPanes({
        config: {
          node: agentProcessEntries(config.environment === "production").node,
          entries: { mcp: agentProcessEntries(config.environment === "production").entries.mcp },
          agentSocketPath: agentSocket.socketPath,
          ...(config.codexAgentModel === undefined ? {} : { model: config.codexAgentModel }),
          ...(config.codexAgentEffort === undefined ? {} : { effort: config.codexAgentEffort }),
        },
        core: agentPlatform,
        repository,
        sessions: () => supervisor,
        runnerEnvironment: (agentSessionId) => {
          if (managedAgents === undefined) throw new Error("Managed agents are not running.");
          return managedAgents.runnerEnvironment(agentSessionId);
        },
      })
    : undefined;
// Managed Antigravity workers (AP-D094) run under the Host's `antigravity` profile, which exists
// only where the instance names its agy (D026).
let resolveAntigravity: (() => string) | undefined;
const antigravityAgentPanes =
  agentPlatform !== undefined &&
  agentSocket !== undefined &&
  sessionRuntime.owner === "durable-host" &&
  config.antigravityExecutable !== undefined
    ? new AntigravityAgentPanes({
        config: {
          node: agentProcessEntries(config.environment === "production").node,
          entries: {
            runner: agentProcessEntries(config.environment === "production").antigravityRunner,
            mcp: agentProcessEntries(config.environment === "production").entries.mcp,
          },
          agentSocketPath: agentSocket.socketPath,
          antigravityExecutable: () => {
            if (resolveAntigravity === undefined) throw new Error("Pane launches are not ready.");
            return resolveAntigravity();
          },
        },
        core: agentPlatform,
        repository,
        sessions: () => supervisor,
        runnerEnvironment: (agentSessionId) => {
          if (managedAgents === undefined) throw new Error("Managed agents are not running.");
          return managedAgents.runnerEnvironment(agentSessionId);
        },
      })
    : undefined;
if (sessionRuntime.owner === "durable-host") {
  const launchProfiles = new LaunchProfileRegistry({
    ...(config.codexExecutable === undefined ? {} : { codexExecutable: config.codexExecutable }),
    ...(config.claudeExecutable === undefined ? {} : { claudeExecutable: config.claudeExecutable }),
    ...(config.antigravityExecutable === undefined
      ? {}
      : { antigravityExecutable: config.antigravityExecutable }),
    codexSessionHookCommand: CODEX_SESSION_HOOK_COMMAND,
    claudeActivityHookCommand: CLAUDE_ACTIVITY_HOOK_COMMAND,
    ...(agentPanes === undefined ? {} : { agentPanes }),
    ...(codexAgentPanes === undefined ? {} : { codexAgentPanes }),
    ...(antigravityAgentPanes === undefined ? {} : { antigravityAgentPanes }),
    // Naru's three tools in the person's own Claude and Codex Panes (AP-D075).
    ...(agentPlatform === undefined || agentSocket === undefined
      ? {}
      : {
          personPaneTools: (paneId: string) => {
            const { node, entries } = agentProcessEntries(config.environment === "production");
            return {
              command: node.file,
              args: [...node.args, entries.mcp],
              env: {
                [NARU_AGENT_SOCKET_ENV]: agentSocket.socketPath,
                [NARU_AGENT_CAPABILITY_ENV]: agentPlatform.issuePaneCapability(
                  { kind: "system" },
                  paneId,
                ),
                [NARU_AGENT_TOOLSET_ENV]: "pane",
              },
            };
          },
        }),
  });
  resolveAntigravity = () => launchProfiles.antigravityExecutable();
  const codexIntegration = new NaruCodexIntegration(repository, sessionRuntime, launchProfiles);
  const claudeIntegration =
    config.claudeExecutable === undefined
      ? undefined
      : new NaruClaudeIntegration(repository, sessionRuntime, launchProfiles);
  const antigravityIntegration =
    config.antigravityExecutable === undefined
      ? undefined
      : new NaruAntigravityIntegration(repository, sessionRuntime, launchProfiles);
  const codexIntegrationServer = new CodexIntegrationServer(config.dataDir, codexIntegration, {
    ...(config.codexIntegrationSocketPath === undefined
      ? {}
      : { socketPath: config.codexIntegrationSocketPath }),
    ...(claudeIntegration === undefined ? {} : { claudeIntegration }),
    ...(antigravityIntegration === undefined ? {} : { antigravityIntegration }),
  });
  await codexIntegrationServer.start();
  const durableSupervisor = new DurableHostSessionFacade(
    repository,
    sessionRuntime,
    new UdsDurableSessionLifecycleClient(sessionRuntime),
    new UdsDurableSessionStreamPort(sessionRuntime),
    Date.now,
    codexIntegration,
    codexIntegrationServer,
    claudeIntegration,
    antigravityIntegration,
  );
  try {
    await durableSupervisor.reconcile();
  } catch (error) {
    await durableSupervisor.shutdown();
    repository.close();
    throw error;
  }
  supervisor = durableSupervisor;
} else {
  const hookServer = new CodexSessionHookServer({
    dataDirectory: config.dataDir,
    runner:
      config.environment === "production"
        ? process.execPath
        : fileURLToPath(new URL("../../../node_modules/.bin/tsx", import.meta.url)),
    entrypoint:
      config.environment === "production"
        ? fileURLToPath(new URL("./codex-session-hook-cli.js", import.meta.url))
        : fileURLToPath(new URL("../src/codex-session-hook-cli.ts", import.meta.url)),
    claudeEntrypoint:
      config.environment === "production"
        ? fileURLToPath(new URL("./claude-activity-hook-cli.js", import.meta.url))
        : fileURLToPath(new URL("../src/claude-activity-hook-cli.ts", import.meta.url)),
    antigravityEntrypoint:
      config.environment === "production"
        ? fileURLToPath(new URL("./antigravity-hook-cli.js", import.meta.url))
        : fileURLToPath(new URL("../src/antigravity-hook-cli.ts", import.meta.url)),
  });
  await hookServer.start();
  const launchProfiles = new LaunchProfileRegistry({
    ...(config.codexExecutable === undefined ? {} : { codexExecutable: config.codexExecutable }),
    ...(config.claudeExecutable === undefined ? {} : { claudeExecutable: config.claudeExecutable }),
    ...(config.antigravityExecutable === undefined
      ? {}
      : { antigravityExecutable: config.antigravityExecutable }),
    codexSessionHookCommand: CODEX_SESSION_HOOK_COMMAND,
    claudeActivityHookCommand: CLAUDE_ACTIVITY_HOOK_COMMAND,
  });
  supervisor = new PtySupervisor(repository, undefined, launchProfiles, hookServer);
}
let runtimeChannel: RuntimeChannelServer | undefined;
let wakeups: OrchestratorWakeups | undefined;
if (agentPlatform !== undefined && (agentPanes !== undefined || codexAgentPanes !== undefined)) {
  const launchers = new RuntimeLaunchers(agentPlatform, {
    ...(agentPanes === undefined ? {} : { claude: agentPanes }),
    ...(codexAgentPanes === undefined ? {} : { codex: codexAgentPanes }),
    ...(antigravityAgentPanes === undefined ? {} : { antigravity: antigravityAgentPanes }),
  });
  managedAgents = new ManagedAgentSupervisor({
    core: agentPlatform,
    launcher: launchers,
    channelSocketPath: runtimeChannelSocketPath(config.dataDir),
    planFor: (agent) => launchers.plan(agent),
    attention: (agentSessionId, required) => {
      const paneId = agentPlatform.getAgentSession({ kind: "system" }, agentSessionId).paneId;
      if (paneId !== null) supervisor.showAgentAttention?.(paneId, required);
    },
    autoRelaunch: true,
  });
  runtimeChannel = new RuntimeChannelServer(config.dataDir, managedAgents);
  wakeups = new OrchestratorWakeups(agentPlatform, managedAgents);
  managedAgents.useWakeups(wakeups);
}
// Agents' shared processes (AP-D006) run in Host PTY Panes like managed agents.
const sharedProcesses =
  agentPlatform !== undefined && sessionRuntime.owner === "durable-host"
    ? new SharedProcessRuntime({ core: agentPlatform, repository, sessions: () => supervisor })
    : undefined;
await sharedProcesses?.restore();
// Worktrees, view Panes and merge (AP-D016) use the same catalog and path policy as the person.
const projectCatalog = new ProjectCatalogService(repository, new GitMetadataAdapter(pathPolicy));
const agentWorkspace =
  agentPlatform === undefined
    ? undefined
    : new AgentWorkspace({
        core: agentPlatform,
        repository,
        pathPolicy,
        git: new SystemGitCommandRunner(undefined, AGENT_GIT_TIMEOUT_MS),
        // A job's worktree gets no default Panes; its agents work there from their own (AP-D049).
        registerProject: (realPath, name) =>
          projectCatalog.register(realPath, name, { panes: false }),
        paneRunning: (paneId) => supervisor.isRunning(paneId),
        // Merge commits carry the person's git identity, as their own agent's merge would (AP-D019).
        personGitConfigFiles: [
          join(homedir(), ".gitconfig"),
          join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "git", "config"),
        ],
        checkViewPath: async (projectPath, kind, relativePath) => {
          if (kind === "docs") await new ProjectDocumentReader().read(projectPath, relativePath);
          else await new ProjectFileService().read(projectPath, relativePath, true);
        },
        // A room's documents and new files read under the person's file policy (AP-D088).
        readText: async (projectPath, relativePath) =>
          (await new ProjectFileService().read(projectPath, relativePath)).source,
      });
// Each work place's preview on its own fixed port (AP-D073).
const workPreviews =
  agentPlatform === undefined || sharedProcesses === undefined
    ? undefined
    : new WorkPreviews({
        core: agentPlatform,
        processes: sharedProcesses,
        project: (projectId) => {
          const project = repository.getProject(projectId);
          const root = project === undefined ? undefined : pathPolicy.approvedRootFor(project.path);
          return project === undefined || root === undefined
            ? undefined
            : { name: project.name, path: project.path, root };
        },
        git: new SystemGitCommandRunner(undefined, AGENT_GIT_TIMEOUT_MS),
        network: {
          privateAddress: () => privateIPv4(),
          tailnetAddress: () => tailnetIPv4(),
          answers: (url) => answersHttp(url, 1_500),
        },
      });
// Each work place's drafts at hidden refs, with a picture of its preview (AP-D078).
const workDrafts =
  agentPlatform === undefined || workPreviews === undefined
    ? undefined
    : new WorkDrafts({
        core: agentPlatform,
        git: new SystemGitCommandRunner(undefined, AGENT_GIT_TIMEOUT_MS),
        project: (projectId) => {
          const project = repository.getProject(projectId);
          const root = project === undefined ? undefined : pathPolicy.approvedRootFor(project.path);
          return project === undefined || root === undefined
            ? undefined
            : { path: project.path, root };
        },
        directory: join(config.dataDir, "drafts"),
        camera: new ChromeDraftCamera(config.draftBrowserExecutable),
      });
agentSocket?.useRuntime({
  ...(sharedProcesses === undefined ? {} : { processes: sharedProcesses }),
  ...(workPreviews === undefined ? {} : { previews: workPreviews }),
  ...(workDrafts === undefined ? {} : { drafts: workDrafts }),
  ...(managedAgents === undefined
    ? {}
    : {
        agents: {
          spawn: (context, input) => managedAgents.spawn(context, input),
          interrupt: (actor, agentSessionId) =>
            managedAgents.interruptByAgent(actor, agentSessionId),
          call: (context, input) => managedAgents.callIntoRoom(context, input),
        },
      }),
  ...(agentWorkspace === undefined ? {} : { workspace: agentWorkspace }),
  network: {
    privateAddress: () => privateIPv4(),
    tailnetAddress: () => tailnetIPv4(),
    reachOf,
    answers: (url) => answersHttp(url),
  },
});
const leaseManager = new LeaseManager();
const holdMonitor =
  agentPlatform === undefined || config.agentHoldTimeouts === undefined
    ? undefined
    : new HoldMonitor({
        store: repository.agentPlatform,
        humanConnected: () => leaseManager.hasController(),
        idleMs: config.agentHoldTimeouts.idleMs,
        disconnectMs: config.agentHoldTimeouts.disconnectMs,
        release: {
          agent: async (agentSessionId, reason) => {
            // Back to the orchestrator first, then lift the hold so a woken orchestrator can write.
            await managedAgents
              ?.switchWriter(agentSessionId, "orchestrator", false)
              .catch(() => undefined);
            agentPlatform.setHumanHold(
              { actor: { kind: "system" }, idempotencyKey: randomUUID() },
              { agentSessionId, held: false, reason },
            );
          },
          process: async (processId, reason) => {
            await sharedProcesses?.setHold(
              { actor: { kind: "system" }, idempotencyKey: randomUUID() },
              processId,
              false,
              reason,
            );
          },
        },
      });
holdMonitor?.start();
// Open work that stands still wakes its orchestrator, then reaches the person (AP-D034).
const stallMonitor =
  agentPlatform === undefined || managedAgents === undefined
    ? undefined
    : new StallMonitor({
        core: agentPlatform,
        minutes: config.agentStallMinutes ?? 10,
        working: (agentSessionId) => {
          try {
            return managedAgents.runtimeState(agentSessionId).turnActive;
          } catch {
            return false;
          }
        },
        awaitingApproval: (agentSessionId) => {
          try {
            return managedAgents.pendingApprovals(agentSessionId).length > 0;
          } catch {
            return false;
          }
        },
      });
stallMonitor?.start();
// A job whose work is done without a result report asks its orchestrator for one (AP-D052).
const jobReports =
  agentPlatform === undefined || managedAgents === undefined
    ? undefined
    : new JobReportMonitor({
        core: agentPlatform,
        working: (agentSessionId) => {
          try {
            return managedAgents.runtimeState(agentSessionId).turnActive;
          } catch {
            return false;
          }
        },
      });
jobReports?.start();
// A project that changes outside its agents' turns tells its orchestrator (AP-D071).
const outsideChanges =
  agentPlatform === undefined || managedAgents === undefined
    ? undefined
    : new OutsideChangeWatch({
        core: agentPlatform,
        git: new SystemGitCommandRunner(undefined, AGENT_GIT_TIMEOUT_MS),
        checkouts: () => {
          const projectIds = agentPlatform.listOpenJobProjectIds({ kind: "system" });
          const naruWorktrees = new Set(repository.agentPlatform.listWorktreeProjectIds());
          const targets = repository.listStoredProjectTargets();
          return projectIds.flatMap((projectId) => {
            const project = targets.find((target) => target.id === projectId);
            if (project === undefined) return [];
            // The project's checkout and the worktrees a person made of it; Naru's own are a job's.
            return targets
              .filter(
                (target) => target.groupId === project.groupId && !naruWorktrees.has(target.id),
              )
              .flatMap((target) => {
                const root = pathPolicy.approvedRootFor(target.path);
                return root === undefined
                  ? []
                  : [{ projectId, checkoutProjectId: target.id, path: target.path, root }];
              });
          });
        },
        agentWorking: (checkoutProjectId) => {
          const recent = Date.now() - 60_000;
          return agentPlatform
            .listAgentSessions({ kind: "system" }, checkoutProjectId)
            .filter((agent) => !agent.workProjectId)
            .some((agent) => {
              try {
                if (managedAgents.runtimeState(agent.id).turnActive) return true;
              } catch {
                // An agent without a runtime state now is judged by its last report.
              }
              return Date.parse(agent.updatedAt) > recent;
            });
        },
      });
outsideChanges?.start();
// A preview of a project with open jobs that ended starts again on its port (AP-D073).
workPreviews?.start();
// An agent's turn that changed a place with a preview stacks a draft (AP-D078).
workDrafts?.start();
// Each open job keeps a workspace of its agents and processes (AP-D049).
const jobWorkspaces =
  agentPlatform === undefined
    ? undefined
    : new JobWorkspaceSync({
        core: agentPlatform,
        repository,
        onError: (_projectId, error) =>
          app.log.warn(
            {
              timestamp: new Date().toISOString(),
              event: "job_workspace.sync_failed",
              ...safeErrorFields(error),
            },
            "job workspace sync failed",
          ),
      });
const closeAgents = async (): Promise<void> => {
  jobWorkspaces?.close();
  holdMonitor?.close();
  stallMonitor?.close();
  jobReports?.close();
  outsideChanges?.close();
  workPreviews?.close();
  workDrafts?.close();
  sharedProcesses?.close();
  wakeups?.close();
  managedAgents?.close();
  await runtimeChannel?.close();
  await agentSocket?.close();
};
let app: Awaited<ReturnType<typeof buildApp>>;
try {
  await agentSocket?.start();
  // Runners that outlived a Naru restart reconnect here (their Host PTYs keep running); those that
  // do not come back within the grace period are marked unknown with their runs (AP-T10).
  await runtimeChannel?.start();
  managedAgents?.reconcileAfterStart((paneId) => supervisor.isRunning(paneId));
  app = await buildApp(config, {
    repository,
    pathPolicy,
    supervisor,
    ...(agentPlatform === undefined ? {} : { agentPlatform }),
    ...(managedAgents === undefined
      ? {}
      : { agentRuntime: managedAgents, roomRuntime: managedAgents }),
    ...(agentWorkspace === undefined
      ? {}
      : { agentWorktrees: agentWorkspace, roomWorkspace: agentWorkspace }),
    ...(workPreviews === undefined ? {} : { workPreviews }),
    ...(workDrafts === undefined ? {} : { workDrafts }),
    ...(sharedProcesses === undefined
      ? {}
      : { sharedProcesses, paneControlPolicy: sharedProcesses }),
    ...(holdMonitor === undefined
      ? {}
      : { noteHumanInput: (target) => holdMonitor.noteHumanInput(target) }),
    leaseManager,
  });
} catch (error) {
  await closeAgents();
  await supervisor.shutdown();
  repository.close();
  throw error;
}
app.addHook("onClose", closeAgents);
jobWorkspaces?.start();
agentSocket?.useErrorSink((tool, error) =>
  app.log.warn(
    {
      timestamp: new Date().toISOString(),
      event: "agent.tool.failed",
      tool,
      ...safeErrorFields(error),
    },
    "agent tool failed",
  ),
);

const shutdown = createGracefulShutdownHandler(app);

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  app.log.error(
    {
      timestamp: new Date().toISOString(),
      event: "server.listen.failed",
      ...safeErrorFields(error),
    },
    "server listen failed",
  );
  await app.close();
  process.exitCode = 1;
}

/** Node command lines for the agent runner, bridge hook and MCP bins (built or from source). */
function agentProcessEntries(production: boolean) {
  const entry = (name: string): string =>
    fileURLToPath(
      production
        ? new URL(`./${name}.js`, import.meta.url)
        : new URL(`../src/${name}.ts`, import.meta.url),
    );
  return {
    node: {
      file: process.execPath,
      args: production
        ? []
        : ["--import", new URL("../../../node_modules/tsx/dist/loader.mjs", import.meta.url).href],
    },
    entries: {
      runner: entry("claude-agent-runner"),
      hook: entry("agent-hook-cli"),
      mcp: entry("agent-mcp-cli"),
    },
    antigravityRunner: entry("antigravity-agent-runner"),
  };
}

function loadRootEnvironment(root: URL): void {
  const externalEnvironmentFile = process.env.NARU_ENV_FILE;
  if (externalEnvironmentFile !== undefined) {
    loadSecureEnvironmentFile(externalEnvironmentFile);
    return;
  }

  try {
    loadEnvFile(new URL(".env", root));
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      throw error;
    }
  }
}
