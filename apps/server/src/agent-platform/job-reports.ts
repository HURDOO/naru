import { randomUUID } from "node:crypto";
import type { AgentPlatformCore } from "./core.js";

const SYSTEM = { kind: "system" } as const;

export interface JobReportMonitorOptions {
  readonly core: AgentPlatformCore;
  /** A managed agent's turn is running now. */
  readonly working: (agentSessionId: string) => boolean;
  /** How long a job's work must have been done before Naru asks (the last turn may report it). */
  readonly graceMs?: number;
  readonly now?: () => number;
  readonly intervalMs?: number;
}

/**
 * Asks for a job's result report when its work is done without one (AP-D052). The person checks a
 * job from its report, so a job whose tasks all finished is not ready for them until its
 * orchestrator reports. Naru asks once per round, after its orchestrators' turns ended
 * (AP-D047: one in a turn may still add work or report) and a short grace.
 */
export class JobReportMonitor {
  readonly #options: JobReportMonitorOptions;
  readonly #now: () => number;
  #timer: NodeJS.Timeout | null = null;

  constructor(options: JobReportMonitorOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  start(): void {
    if (this.#timer !== null) return;
    this.#timer = setInterval(() => this.tick(), this.#options.intervalMs ?? 30_000);
    this.#timer.unref();
  }

  close(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** One check of every open job; returns the jobs it asked for a report. */
  tick(): string[] {
    const { core, working } = this.#options;
    const graceMs = this.#options.graceMs ?? 90_000;
    const asked: string[] = [];
    for (const job of core.jobsAwaitingReport(SYSTEM)) {
      try {
        if (this.#now() - Date.parse(job.settledAt) < graceMs) continue;
        const orchestrators = [
          ...core.listAgentSessions(SYSTEM, null),
          ...job.projectIds.flatMap((projectId) => core.listAgentSessions(SYSTEM, projectId)),
        ].filter(
          (agent) => agent.role === "main-orchestrator" || agent.role === "project-orchestrator",
        );
        if (orchestrators.some((agent) => working(agent.id))) continue;
        core.requestJobReport(
          { actor: SYSTEM, idempotencyKey: randomUUID() },
          { goalId: job.goalId },
        );
        asked.push(job.goalId);
      } catch {
        // A job completed or changed while this ran is checked again on the next tick.
      }
    }
    return asked;
  }
}
