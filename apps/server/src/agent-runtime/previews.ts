import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import {
  PREVIEW_PORT_RANGE,
  type SharedProcess,
  type WorkPreview,
} from "@naru/contracts/naru-agent/v1";
import {
  AgentPlatformError,
  type AgentPlatformCore,
  type CommandContext,
} from "../agent-platform/core.js";
import type { GitCommandRunner } from "../git-metadata.js";

const SYSTEM = { kind: "system" } as const;
const LIVE: ReadonlySet<SharedProcess["status"]> = new Set(["starting", "running"]);
/** A preview that ends this soon after it started ended on its own, not after serving. */
const QUICK_END_MS = 60_000;
/** After this many quick ends in a row Naru stops starting it until someone starts it (T10). */
const QUICK_ENDS_BEFORE_GIVING_UP = 3;
/** How long a started preview may take to answer before it shows as not answering. */
const ANSWER_GRACE_MS = 90_000;

/**
 * - `running`: it answers on its port.
 * - `starting`: its process runs and it does not answer yet.
 * - `not-answering`: its process runs, but it has not answered since its grace period.
 * - `ended`: its process ended; Naru starts it again while the project has open jobs.
 * - `failing`: it ended right after starting several times; Naru waits for someone to start it.
 * - `off`: the person turned it off.
 */
export type PreviewState = "running" | "starting" | "not-answering" | "ended" | "failing" | "off";

/** A preview as the screens and agents see it: where to open it and whether it is behind. */
export interface PreviewView extends WorkPreview {
  /** The work place's name as Naru shows it (`project` or the worktree's name). */
  readonly name: string;
  readonly state: PreviewState;
  /** The terminal it runs in, where an ended preview's last output stays. */
  readonly paneId: string | null;
  readonly exitCode: number | null;
  /** `http://<this computer on the internal network>:<port><path>`, when it has such an address. */
  readonly url: string | null;
  /** The same on the tailnet (AP-D053), when this computer is on one. */
  readonly tailnetUrl: string | null;
  /** HEAD of the work place now; differs from `commit` when the preview is behind. */
  readonly currentCommit: string | null;
  readonly autoRestart?: { readonly at: string; readonly samePort: boolean };
}

export interface WorkPreviewsOptions {
  readonly core: AgentPlatformCore;
  readonly processes: {
    start(
      context: CommandContext,
      input: Parameters<AgentPlatformCore["startSharedProcess"]>[1],
    ): Promise<SharedProcess>;
    closeProcess(context: CommandContext, processId: string): Promise<SharedProcess>;
  };
  /** A connected project's name and path, and the approved root it lies in. */
  readonly project: (
    projectId: string,
  ) => { readonly name: string; readonly path: string; readonly root: string } | undefined;
  readonly git: GitCommandRunner;
  readonly network: {
    privateAddress(): string | null;
    tailnetAddress?(): string | null;
    /** Whether something answers HTTP at the address (any status counts). */
    answers(url: string): Promise<boolean>;
  };
  /** Whether a port can be bound now; Naru skips ports something else holds. */
  readonly portFree?: (port: number) => Promise<boolean>;
  readonly intervalMs?: number;
  /** How long to wait for a replaced preview to free its port (default 5 s). */
  readonly freeWaitMs?: number;
  readonly now?: () => number;
}

/**
 * Work place previews (AP-D062, AP-D073): one per Naru project, on a port Naru fixes for it the first
 * time, so the person keeps one address through new versions and restarts. Naru runs the agent's
 * command as a shared process with PORT and HOST=0.0.0.0, records the commit it started from, and
 * starts it again while the project has open jobs, unless the person turned it off.
 */
export class WorkPreviews {
  readonly #options: WorkPreviewsOptions;
  #timer: NodeJS.Timeout | null = null;
  #keeping = false;
  /** Quick ends in a row, by work place; cleared when someone starts the preview. */
  readonly #quickEnds = new Map<string, number>();

  constructor(options: WorkPreviewsOptions) {
    this.#options = options;
  }

  start(): void {
    if (this.#timer !== null) return;
    this.#timer = setInterval(() => void this.keep(), this.#options.intervalMs ?? 30_000);
    this.#timer.unref();
  }

  close(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** An agent (or the person, through Naru) starts the work place's preview, replacing the last. */
  async startPreview(
    context: CommandContext,
    input: { readonly workProjectId: string; readonly command: string; readonly path?: string },
  ): Promise<PreviewView> {
    const { core } = this.#options;
    core.authorizePreview(context.actor, input.workProjectId);
    const command = input.command.trim();
    if (command === "") {
      throw new AgentPlatformError("AGENT_INVALID_REFERENCE", "A preview needs a command.");
    }
    const path = input.path === undefined || input.path === "" ? "/" : input.path;
    if (!path.startsWith("/") || path.startsWith("//")) {
      throw new AgentPlatformError("AGENT_INVALID_REFERENCE", "`path` starts with a single /.");
    }
    this.#quickEnds.delete(input.workProjectId);
    return this.#run(context, input.workProjectId, command, path);
  }

  /** Starts a preview again with its own command, e.g. after the person pressed [다시 띄우기]. */
  async restart(workProjectId: string): Promise<PreviewView> {
    this.#quickEnds.delete(workProjectId);
    return this.#restart(workProjectId);
  }

  /** The person turns a preview off: its process ends and Naru does not start it again. */
  async stop(workProjectId: string): Promise<PreviewView> {
    const { core } = this.#options;
    const preview = core.getPreview(SYSTEM, workProjectId);
    if (preview === null) {
      throw new AgentPlatformError("AGENT_NOT_FOUND", "This work place has no preview.");
    }
    await this.#end(preview);
    core.recordPreviewStopped(
      { actor: { kind: "human" }, idempotencyKey: randomUUID() },
      { workProjectId },
    );
    return this.view(core.getPreview(SYSTEM, workProjectId)!);
  }

  /**
   * A job is completed and its merged worktree is about to go (AP-D036): its preview ends first
   * and stays off, so nothing serves from a removed directory or starts there again.
   */
  async endWorkPlace(workProjectId: string): Promise<void> {
    const { core } = this.#options;
    const preview = core.getPreview(SYSTEM, workProjectId);
    if (preview === null || preview.stoppedAt !== null) return;
    await this.#end(preview);
    core.recordPreviewStopped({ actor: SYSTEM, idempotencyKey: randomUUID() }, { workProjectId });
  }

  /**
   * One round of keeping previews running: a preview of a project with open jobs whose process
   * ended is started again with its own command, unless it keeps ending right after it starts
   * (then the person sees it failing, with its last output). Returns how many it started.
   */
  async keep(): Promise<number> {
    if (this.#keeping) return 0;
    this.#keeping = true;
    try {
      const { core } = this.#options;
      const open = new Set(core.listOpenJobProjectIds(SYSTEM));
      let started = 0;
      for (const preview of core.listPreviews(SYSTEM)) {
        if (preview.stoppedAt !== null || !open.has(preview.projectId)) continue;
        const process = this.#process(preview);
        if (process !== null && LIVE.has(process.status)) continue;
        if (this.#failing(preview.workProjectId)) continue;
        if (process !== null && this.#endedQuickly(preview, process)) {
          const ends = (this.#quickEnds.get(preview.workProjectId) ?? 0) + 1;
          this.#quickEnds.set(preview.workProjectId, ends);
          if (this.#failing(preview.workProjectId)) {
            // Once, as it gives up: the orchestrator looks at why (T10).
            core.recordPreviewFailed(SYSTEM, {
              workProjectId: preview.workProjectId,
              exitCode: process.exitCode,
            });
            continue;
          }
        } else {
          this.#quickEnds.delete(preview.workProjectId);
        }
        try {
          await this.#restart(preview.workProjectId, true);
          started += 1;
        } catch {
          // A work place gone or a port held elsewhere is tried again on the next round.
        }
      }
      return started;
    } finally {
      this.#keeping = false;
    }
  }

  list(): Promise<PreviewView[]> {
    return Promise.all(
      this.#options.core.listPreviews(SYSTEM).map((preview) => this.view(preview)),
    );
  }

  async view(preview: WorkPreview): Promise<PreviewView> {
    const { network } = this.#options;
    const project = this.#options.project(preview.workProjectId);
    const address = network.privateAddress();
    const tailnet = network.tailnetAddress?.() ?? null;
    const process = this.#process(preview);
    const [currentCommit, state] = await Promise.all([
      project === undefined ? Promise.resolve(null) : this.#head(project),
      this.#state(preview, process),
    ]);
    return {
      ...preview,
      name: project?.name ?? "알 수 없는 작업 자리",
      state,
      paneId: process?.paneId ?? null,
      exitCode: process?.exitCode ?? null,
      url: address === null ? null : `http://${address}:${preview.port}${preview.path}`,
      tailnetUrl: tailnet === null ? null : `http://${tailnet}:${preview.port}${preview.path}`,
      currentCommit,
      ...this.#options.core.previewRecovery(SYSTEM, preview),
    };
  }

  async #state(preview: WorkPreview, process: SharedProcess | null): Promise<PreviewState> {
    if (preview.stoppedAt !== null) return "off";
    if (process === null || !LIVE.has(process.status)) {
      return this.#failing(preview.workProjectId) ? "failing" : "ended";
    }
    if (await this.#options.network.answers(`http://127.0.0.1:${preview.port}${preview.path}`)) {
      return "running";
    }
    const since = preview.startedAt === null ? 0 : Date.parse(preview.startedAt);
    return this.#now() - since < ANSWER_GRACE_MS ? "starting" : "not-answering";
  }

  async #restart(workProjectId: string, automatic = false): Promise<PreviewView> {
    const preview = this.#options.core.getPreview(SYSTEM, workProjectId);
    if (preview === null) {
      throw new AgentPlatformError("AGENT_NOT_FOUND", "This work place has no preview yet.");
    }
    return this.#run(
      { actor: SYSTEM, idempotencyKey: randomUUID() },
      workProjectId,
      preview.command,
      preview.path,
      automatic,
    );
  }

  #failing(workProjectId: string): boolean {
    return (this.#quickEnds.get(workProjectId) ?? 0) >= QUICK_ENDS_BEFORE_GIVING_UP;
  }

  #endedQuickly(preview: WorkPreview, process: SharedProcess): boolean {
    if (preview.startedAt === null) return false;
    return Date.parse(process.updatedAt) - Date.parse(preview.startedAt) < QUICK_END_MS;
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  async #run(
    context: CommandContext,
    workProjectId: string,
    command: string,
    path: string,
    automatic = false,
  ): Promise<PreviewView> {
    const { core } = this.#options;
    const project = this.#options.project(workProjectId);
    if (project === undefined) {
      throw new AgentPlatformError("AGENT_NOT_FOUND", "The work place is no longer connected.");
    }
    const existing = core.getPreview(SYSTEM, workProjectId);
    if (existing !== null) {
      await this.#end(existing);
      await this.#waitFree(existing.port);
    }
    // The address stays, unless something else now holds its port where the phone opens it (a
    // preview picked before the internal-network check, under a Gateway relay's port): then the
    // preview moves to a port that works (AP-D082).
    const stays = existing !== null && (await this.#usable(existing.port));
    const port = stays ? existing.port : await this.#freePort();
    const movedFrom = existing !== null && !stays ? { movedFrom: existing.port } : {};
    const commit = await this.#head(project);
    // Naru's own process: it outlives the agent's run and Naru starts it again (AP-D073). Like the
    // agents' processes it belongs to the project (a worktree's records would keep the worktree
    // from being cleaned up) and changes into the work place. The shell ends with the server, so
    // a server that dies shows as an ended process.
    const projectId = core.workPlaceProject(workProjectId);
    const enter = projectId === workProjectId ? "" : `cd ${shellQuote(project.path)} || exit 1; `;
    const process = await this.#options.processes.start(
      { actor: SYSTEM, idempotencyKey: randomUUID() },
      {
        projectId,
        purpose: `미리보기 · ${project.name}`,
        command: `${enter}export PORT=${port} HOST=0.0.0.0; ${command}; exit`,
        ports: [port],
        keep: "keep",
      },
    );
    const preview = core.recordPreviewStarted(context, {
      workProjectId,
      port,
      command,
      path,
      processId: process.id,
      commit,
      ...(automatic ? { automatic: true } : {}),
      ...movedFrom,
    });
    return this.view(preview);
  }

  /** Ends a preview's process, if it still runs, and takes its terminal away. */
  async #end(preview: WorkPreview): Promise<void> {
    if (preview.processId === null) return;
    try {
      await this.#options.processes.closeProcess(
        { actor: SYSTEM, idempotencyKey: randomUUID() },
        preview.processId,
      );
    } catch {
      // A process the person holds stays theirs; the new one takes the port once it is free.
    }
  }

  #process(preview: WorkPreview): SharedProcess | null {
    if (preview.processId === null) return null;
    try {
      return this.#options.core.getSharedProcess(SYSTEM, preview.processId);
    } catch {
      return null;
    }
  }

  /** Waits a moment for a replaced preview to let go of its port. */
  async #waitFree(port: number): Promise<void> {
    const free = this.#options.portFree ?? portFree;
    const until = Date.now() + (this.#options.freeWaitMs ?? 5_000);
    while (!(await free(port)) && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  /**
   * The first port of the range no preview has and nothing else holds, on every address and on the
   * internal-network address the person's phone opens.
   */
  async #freePort(): Promise<number> {
    const taken = new Set(this.#options.core.listPreviews(SYSTEM).map((preview) => preview.port));
    for (let port = PREVIEW_PORT_RANGE.first; port <= PREVIEW_PORT_RANGE.last; port += 1) {
      if (taken.has(port)) continue;
      if (await this.#usable(port)) return port;
    }
    throw new AgentPlatformError(
      "AGENT_INVALID_STATE",
      `Every preview port (${PREVIEW_PORT_RANGE.first}–${PREVIEW_PORT_RANGE.last}) is in use.`,
    );
  }

  /** Whether nothing holds the port, on every address and on the one the phone opens. */
  #usable(port: number): Promise<boolean> {
    return this.#options.portFree === undefined
      ? portFree(port, this.#options.network.privateAddress())
      : this.#options.portFree(port);
  }

  async #head(project: { readonly path: string; readonly root: string }): Promise<string | null> {
    try {
      const head = (
        await this.#options.git.run(project.path, project.root, ["rev-parse", "--verify", "HEAD"])
      )
        .toString("utf8")
        .trim();
      return head === "" ? null : head;
    } catch {
      return null;
    }
  }
}

/** One shell word for a path, whatever it contains. */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Whether a TCP port can be bound now on every address, and on each address given on its own. The
 * wildcard alone is not enough: another server may hold the port on the internal-network address
 * only (a Gateway's Browser Pane relay, AP-D054), and a phone opening the preview there would reach
 * that server instead.
 */
export async function portFree(port: number, ...addresses: (string | null)[]): Promise<boolean> {
  for (const host of ["0.0.0.0", ...addresses]) {
    if (host !== null && !(await bindable(port, host))) return false;
  }
  return true;
}

function bindable(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, host, () => probe.close(() => resolve(true)));
  });
}
