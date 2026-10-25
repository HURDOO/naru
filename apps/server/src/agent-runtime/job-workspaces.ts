import type { AgentPlatformCore } from "../agent-platform/core.js";
import type { NaruRepository } from "../database.js";

const SYSTEM = { kind: "system" } as const;
/** A safety sweep for Panes that appear without an event of their own (an agent's first launch). */
const SWEEP_MS = 30_000;

export interface JobWorkspaceSyncOptions {
  readonly core: AgentPlatformCore;
  readonly repository: Pick<NaruRepository, "syncJobWorkspaceViews">;
  readonly sweepMs?: number;
  readonly onError?: (projectId: string, error: unknown) => void;
}

/**
 * Keeps each project's job workspaces in step with its open jobs (AP-D049). Any Agent Platform
 * event of a project syncs that project once on the next turn of the event loop; an event without
 * a project (a global job) syncs every project with agent records.
 */
export class JobWorkspaceSync {
  readonly #options: JobWorkspaceSyncOptions;
  readonly #pending = new Set<string>();
  #all = false;
  #scheduled = false;
  #unsubscribe: (() => void) | null = null;
  #timer: NodeJS.Timeout | null = null;

  constructor(options: JobWorkspaceSyncOptions) {
    this.#options = options;
  }

  start(): void {
    this.#unsubscribe = this.#options.core.subscribe((event) => {
      if (event.projectId === null) this.#all = true;
      else this.#pending.add(event.projectId);
      this.#schedule();
    });
    this.#timer = setInterval(() => {
      this.#all = true;
      this.#schedule();
    }, this.#options.sweepMs ?? SWEEP_MS);
    this.#timer.unref();
    this.syncAll();
  }

  close(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** Every project with agent records, now. */
  syncAll(): void {
    for (const projectId of this.#options.core.listAgentProjectIds(SYSTEM)) this.sync(projectId);
  }

  sync(projectId: string): boolean {
    try {
      const jobs = this.#options.core.jobWorkspaceMembers(SYSTEM, projectId);
      return this.#options.repository.syncJobWorkspaceViews(projectId, jobs);
    } catch (error) {
      this.#options.onError?.(projectId, error);
      return false;
    }
  }

  #schedule(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    setImmediate(() => {
      this.#scheduled = false;
      if (this.#all) {
        this.#all = false;
        this.#pending.clear();
        this.syncAll();
        return;
      }
      const projects = [...this.#pending];
      this.#pending.clear();
      for (const projectId of projects) this.sync(projectId);
    });
  }
}
