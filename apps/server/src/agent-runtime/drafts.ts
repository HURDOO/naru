import { existsSync } from "node:fs";
import { chmod, mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import type { AgentEvent, WorkDraft } from "@naru/contracts/naru-agent/v1";
import type { AgentPlatformCore } from "../agent-platform/core.js";
import type { GitCommandRunner } from "../git-metadata.js";
import { snapshotDraft } from "./draft-snapshot.js";

const SYSTEM = { kind: "system" } as const;
/** Chrome as macOS installs it; Naru starts its own headless copy with a fresh profile. */
export const DEFAULT_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/** Takes a picture of a page into a file; false when it could not. */
export interface DraftCamera {
  shoot(url: string, file: string): Promise<boolean>;
}

/**
 * The preview's picture with the person's Chrome program (AP-D076), headless and with a profile of
 * its own: the person's browsing data is never opened.
 */
export class ChromeDraftCamera implements DraftCamera {
  readonly #executable: string;

  constructor(executable: string = DEFAULT_CHROME) {
    this.#executable = executable;
  }

  async shoot(url: string, file: string): Promise<boolean> {
    if (!existsSync(this.#executable)) return false;
    const { chromium } = await import("playwright-core");
    const browser = await chromium
      .launch({ executablePath: this.#executable, headless: true })
      .catch(() => null);
    if (browser === null) return false;
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.goto(url, { waitUntil: "load", timeout: 15_000 });
      await page.screenshot({ path: file, type: "jpeg", quality: 70 });
      await chmod(file, 0o600);
      return true;
    } catch {
      return false;
    } finally {
      await browser.close().catch(() => undefined);
    }
  }
}

export interface WorkDraftsOptions {
  readonly core: AgentPlatformCore;
  readonly git: GitCommandRunner;
  /** A connected project's path and the approved root it lies in. */
  readonly project: (
    projectId: string,
  ) => { readonly path: string; readonly root: string } | undefined;
  /** Owner-only directory for pictures and the private index. */
  readonly directory: string;
  readonly camera?: DraftCamera;
  /** How long after a turn the preview gets to show the change before its picture. */
  readonly settleMs?: number;
}

/**
 * 시안 판 (AP-D063, AP-D078): when an agent that works in a place with a preview ends a turn and
 * the place's files changed, Naru stacks a draft there: the files at a hidden ref and a picture of
 * the preview. Going back to a draft is the agent's (AP-D076).
 */
export class WorkDrafts {
  readonly #options: WorkDraftsOptions;
  readonly #running = new Map<string, Promise<WorkDraft | null>>();
  #unsubscribe: (() => void) | null = null;

  constructor(options: WorkDraftsOptions) {
    this.#options = options;
  }

  start(): void {
    if (this.#unsubscribe !== null) return;
    this.#unsubscribe = this.#options.core.subscribe((event) => this.#observe(event));
  }

  close(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
  }

  /** Where a draft's picture is, if it has one. */
  picturePath(draft: WorkDraft): string | null {
    return draft.picture === "taken" ? join(this.#options.directory, `${draft.id}.jpg`) : null;
  }

  /**
   * Stacks a draft of a work place now, after the one being taken there. Null when the place has
   * no preview to show it, is gone, or its files did not change.
   */
  take(workProjectId: string, agentSessionId: string | null): Promise<WorkDraft | null> {
    return this.#queue(workProjectId, () =>
      this.#take(workProjectId, agentSessionId, { requirePreview: true, reuse: false }),
    );
  }

  /**
   * The version a request asks the person to check (AP-D079): a draft of the work place as it is
   * now, with or without a preview; the latest one when nothing changed. Null outside git.
   */
  version(workProjectId: string, agentSessionId: string | null): Promise<WorkDraft | null> {
    return this.#queue(workProjectId, () =>
      this.#take(workProjectId, agentSessionId, { requirePreview: false, reuse: true }),
    );
  }

  /** An agent stacks a named alternative now (AP-D079); the latest one when nothing changed. */
  stack(workProjectId: string, agentSessionId: string, label: string): Promise<WorkDraft | null> {
    return this.#queue(workProjectId, () =>
      this.#take(workProjectId, agentSessionId, { requirePreview: false, reuse: true, label }),
    );
  }

  #queue(workProjectId: string, work: () => Promise<WorkDraft | null>): Promise<WorkDraft | null> {
    const before = this.#running.get(workProjectId) ?? Promise.resolve(null);
    const next = before
      .catch(() => null)
      .then(work)
      .catch(() => null);
    this.#running.set(workProjectId, next);
    void next.finally(() => {
      if (this.#running.get(workProjectId) === next) this.#running.delete(workProjectId);
    });
    return next;
  }

  #observe(event: AgentEvent): void {
    // An agent's turn ended: active to idle.
    if (event.type !== "agent_session.updated") return;
    if (event.data.previousStatus !== "active" || event.data.status !== "idle") return;
    let place: string | null;
    try {
      const agent = this.#options.core.getAgentSession(SYSTEM, event.subjectId);
      place = agent.workProjectId ?? agent.projectId;
    } catch {
      return;
    }
    if (place === null) return;
    void this.take(place, event.subjectId);
  }

  async #take(
    workProjectId: string,
    agentSessionId: string | null,
    options: { readonly requirePreview: boolean; readonly reuse: boolean; readonly label?: string },
  ): Promise<WorkDraft | null> {
    const { core } = this.#options;
    const shown = core.getPreview(SYSTEM, workProjectId);
    const preview = shown === null || shown.stoppedAt !== null ? null : shown;
    if (options.requirePreview && preview === null) return null;
    const place = this.#options.project(workProjectId);
    if (place === undefined) return null;
    await mkdir(this.#options.directory, { recursive: true, mode: 0o700 });
    const last = core.lastDraft(SYSTEM, workProjectId);
    const seq = (last?.seq ?? 0) + 1;
    const snapshot = await snapshotDraft({
      git: this.#options.git,
      path: place.path,
      root: place.root,
      workProjectId,
      seq,
      lastTree: last?.tree ?? null,
      scratch: this.#options.directory,
    });
    if (snapshot === null) return options.reuse ? core.latestDraft(SYSTEM, workProjectId) : null;
    // The picture goes under a name Naru gives before the record exists.
    const pending = join(this.#options.directory, `pending-${workProjectId}-${seq}.jpg`);
    let taken = false;
    if (preview !== null && this.#options.camera !== undefined) {
      const settle = this.#options.settleMs ?? 3_000;
      if (settle > 0) await new Promise((resolve) => setTimeout(resolve, settle));
      taken = await this.#options.camera
        .shoot(`http://127.0.0.1:${preview.port}${preview.path}`, pending)
        .catch(() => false);
    }
    const draft = core.recordDraft(SYSTEM, {
      workProjectId,
      seq,
      ref: snapshot.ref,
      commit: snapshot.commit,
      tree: snapshot.tree,
      head: snapshot.head,
      picture: taken ? "taken" : "none",
      agentSessionId,
      ...(options.label === undefined ? {} : { label: options.label }),
    });
    if (taken) await rename(pending, join(this.#options.directory, `${draft.id}.jpg`));
    return draft;
  }
}
