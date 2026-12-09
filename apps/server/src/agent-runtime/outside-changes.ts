import { randomUUID } from "node:crypto";
import type { AgentPlatformCore } from "../agent-platform/core.js";
import type { GitCommandRunner } from "../git-metadata.js";

const SYSTEM = { kind: "system" } as const;

/** A checkout Naru watches for a project with open jobs (AP-D071). */
export interface WatchedCheckout {
  /** The project the jobs are in. */
  readonly projectId: string;
  /** The Naru project whose checkout this is: the project itself or a worktree a person made. */
  readonly checkoutProjectId: string;
  readonly path: string;
  /** The approved project root the path lies in, for git's own checks. */
  readonly root: string;
}

/** What git says about a checkout at one look. */
export interface CheckoutSnapshot {
  readonly head: string | null;
  readonly branch: string | null;
  /** `git status --porcelain` lines, sorted; files git ignores never show. */
  readonly status: readonly string[];
}

export interface OutsideChangeWatchOptions {
  readonly core: AgentPlatformCore;
  readonly git: GitCommandRunner;
  /** Checkouts of projects with open jobs, never the worktrees Naru made for tasks. */
  readonly checkouts: () => readonly WatchedCheckout[];
  /**
   * Whether an agent that works in this checkout has a turn running now or just had one: what
   * changes then is its work, not news.
   */
  readonly agentWorking: (checkoutProjectId: string) => boolean;
  readonly intervalMs?: number;
}

/**
 * Notices a project changing outside its agents' turns (AP-D071): the person committed, moved the
 * branch or edited files in their own Pane while a job was open, so the job's orchestrator works
 * from a stale picture (calendar's old reports). Each checkout is compared with what was last seen;
 * a change is told once it settled for one look, so a burst of saves is one event. Only counts and
 * paths are recorded, never contents.
 */
export class OutsideChangeWatch {
  readonly #options: OutsideChangeWatchOptions;
  readonly #seen = new Map<string, CheckoutSnapshot>();
  readonly #pending = new Map<string, CheckoutSnapshot>();
  #timer: NodeJS.Timeout | null = null;
  #looking = false;

  constructor(options: OutsideChangeWatchOptions) {
    this.#options = options;
  }

  start(): void {
    if (this.#timer !== null) return;
    this.#timer = setInterval(() => void this.tick(), this.#options.intervalMs ?? 20_000);
    this.#timer.unref();
  }

  close(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** One look at every watched checkout; returns how many changes it told. */
  async tick(): Promise<number> {
    if (this.#looking) return 0;
    this.#looking = true;
    try {
      const checkouts = this.#options.checkouts();
      const watched = new Set(checkouts.map((checkout) => checkout.checkoutProjectId));
      for (const key of [...this.#seen.keys()]) {
        if (watched.has(key)) continue;
        this.#seen.delete(key);
        this.#pending.delete(key);
      }
      let told = 0;
      for (const checkout of checkouts) {
        try {
          if (await this.#look(checkout)) told += 1;
        } catch {
          // A checkout git cannot read now (moved, locked) is looked at again on the next tick.
        }
      }
      return told;
    } finally {
      this.#looking = false;
    }
  }

  async #look(checkout: WatchedCheckout): Promise<boolean> {
    const key = checkout.checkoutProjectId;
    const now = await this.#snapshot(checkout);
    const before = this.#seen.get(key);
    if (before === undefined || sameSnapshot(before, now) || this.#options.agentWorking(key)) {
      this.#seen.set(key, now);
      this.#pending.delete(key);
      return false;
    }
    const pending = this.#pending.get(key);
    if (pending === undefined || !sameSnapshot(pending, now)) {
      this.#pending.set(key, now);
      return false;
    }
    const committed =
      before.head !== null && now.head !== null && before.head !== now.head
        ? await this.#committed(checkout, before.head, now.head)
        : { commits: 0, paths: [] };
    this.#options.core.recordOutsideChange(
      { actor: SYSTEM, idempotencyKey: randomUUID() },
      {
        projectId: checkout.projectId,
        ...(checkout.checkoutProjectId === checkout.projectId
          ? {}
          : { checkoutProjectId: checkout.checkoutProjectId }),
        branch: now.branch,
        commits: committed.commits,
        paths: [...new Set([...committed.paths, ...statusChanges(before.status, now.status)])],
      },
    );
    this.#seen.set(key, now);
    this.#pending.delete(key);
    return true;
  }

  async #snapshot(checkout: WatchedCheckout): Promise<CheckoutSnapshot> {
    const [head, branch, status] = await Promise.all([
      this.#git(checkout, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => null),
      this.#git(checkout, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => null),
      this.#git(checkout, ["status", "--porcelain=v1", "--untracked-files=normal"]),
    ]);
    return {
      head: head === null || head.trim() === "" ? null : head.trim(),
      branch: branch === null || branch.trim() === "" ? null : branch.trim(),
      status: status
        .split("\n")
        .filter((line) => line.trim() !== "")
        .sort(),
    };
  }

  /** Commits between two heads and the files they touched; a moved branch counts what it gained. */
  async #committed(
    checkout: WatchedCheckout,
    from: string,
    to: string,
  ): Promise<{ readonly commits: number; readonly paths: readonly string[] }> {
    const count = await this.#git(checkout, ["rev-list", "--count", `${from}..${to}`]).catch(
      () => "0",
    );
    const files = await this.#git(checkout, ["diff", "--name-only", from, to]).catch(() => "");
    return {
      commits: Number.parseInt(count.trim(), 10) || 0,
      paths: files.split("\n").filter((line) => line.trim() !== ""),
    };
  }

  async #git(checkout: WatchedCheckout, args: readonly string[]): Promise<string> {
    return (
      await this.#options.git.run(checkout.path, checkout.root, [
        "-c",
        "core.quotepath=off",
        ...args,
      ])
    ).toString("utf8");
  }
}

function sameSnapshot(left: CheckoutSnapshot, right: CheckoutSnapshot): boolean {
  return (
    left.head === right.head &&
    left.branch === right.branch &&
    left.status.length === right.status.length &&
    left.status.every((line, index) => line === right.status[index])
  );
}

/**
 * The paths whose `git status` line appeared, changed or went away between two looks. A rename
 * (`R  old -> new`) names its new path.
 */
export function statusChanges(before: readonly string[], after: readonly string[]): string[] {
  const was = new Set(before);
  const is = new Set(after);
  return [
    ...new Set(
      [...after.filter((line) => !was.has(line)), ...before.filter((line) => !is.has(line))].map(
        (line) => {
          const path = line.slice(3);
          const arrow = path.indexOf(" -> ");
          return arrow === -1 ? path : path.slice(arrow + 4);
        },
      ),
    ),
  ].sort();
}
