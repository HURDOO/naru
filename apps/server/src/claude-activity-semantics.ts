import type { PaneActivityState } from "@naru/contracts";
import type { NaruRepository, PaneActivityChange } from "./database.js";
import type { ClaudeActivityEvent } from "./claude-activity-events.js";

export type HookedAgentPaneKind = "claude" | "antigravity";

/**
 * A Claude or Antigravity hook is observation only; the repository's current runtime remains
 * authoritative. Antigravity does not replay SessionStart on `--conversation` or an in-TUI
 * resume, so its Pane follows the conversation named by any accepted event (D026).
 */
export class ClaudeActivitySemantics {
  readonly #repository: NaruRepository;
  readonly #paneKind: HookedAgentPaneKind;
  readonly #paneId: string;
  readonly #runtimeId: string;
  readonly #emitActivity: (change: PaneActivityChange) => void;
  #sessionId: string | null = null;
  #activeTurn = false;
  #stopping = false;
  #recoverActiveTurn: boolean;

  constructor(options: {
    repository: NaruRepository;
    paneId: string;
    runtimeId: string;
    emitActivity: (change: PaneActivityChange) => void;
    recoverActiveTurn?: boolean;
    paneKind?: HookedAgentPaneKind;
  }) {
    this.#repository = options.repository;
    this.#paneKind = options.paneKind ?? "claude";
    this.#paneId = options.paneId;
    this.#runtimeId = options.runtimeId;
    this.#emitActivity = options.emitActivity;
    this.#recoverActiveTurn = options.recoverActiveTurn ?? false;
    if (this.#recoverActiveTurn) {
      const current = this.#state();
      this.#activeTurn = current === "running" || current === "interaction-required";
    }
  }

  accept(event: ClaudeActivityEvent): void {
    if (this.#stopping) return;
    if (event.type === "session-start") {
      this.#sessionId = event.sessionId;
      this.#rememberSession();
      this.#activeTurn = false;
      this.#recoverActiveTurn = false;
      this.#transition("idle");
      return;
    }
    if (this.#sessionId === null && this.#recoverActiveTurn) {
      // After an app restart the Host runtime survives, while hook subprocesses do not replay
      // SessionStart. Adopt only the first event from this already-fenced runtime.
      this.#sessionId = event.sessionId;
      this.#recoverActiveTurn = false;
      this.#rememberSession();
    }
    if (
      this.#paneKind === "antigravity" &&
      event.type !== "session-end" &&
      event.sessionId !== this.#sessionId
    ) {
      // A resumed or switched conversation: later turns and restarts follow it.
      this.#sessionId = event.sessionId;
      this.#recoverActiveTurn = false;
      this.#activeTurn = false;
      this.#rememberSession();
    }
    if (event.sessionId !== this.#sessionId) return;
    switch (event.type) {
      case "turn-start":
        this.#activeTurn = true;
        this.#transition("running");
        return;
      case "interaction-required":
        if (this.#activeTurn) this.#transition("interaction-required");
        return;
      case "turn-running":
        if (this.#activeTurn) this.#transition("running");
        return;
      case "turn-completed":
        if (!this.#activeTurn) return;
        this.#activeTurn = false;
        this.#transition("completed");
        return;
      case "turn-failed":
        if (!this.#activeTurn) return;
        this.#activeTurn = false;
        this.#transition("failed");
        return;
      case "turn-canceled":
        if (!this.#activeTurn) return;
        this.#activeTurn = false;
        this.#transition("canceled");
        return;
      case "session-end":
        this.#activeTurn = false;
        if (this.#state() === "running" || this.#state() === "interaction-required") {
          this.#transition("idle");
        }
        this.#sessionId = null;
        return;
    }
  }

  observeExit(exitCode: number | null): void {
    if (this.#stopping) return;
    if (this.#activeTurn || exitCode !== 0) this.#transition("failed");
    this.#activeTurn = false;
  }

  markStopping(): void {
    this.#stopping = true;
  }

  cancelStopping(): void {
    this.#stopping = false;
  }

  // Startup, resume and /clear each report the conversation a later restart should reopen.
  #rememberSession(): void {
    if (this.#sessionId === null) return;
    if (this.#paneKind === "antigravity") {
      this.#repository.setAntigravitySessionForRuntime(
        this.#paneId,
        this.#runtimeId,
        this.#sessionId,
      );
      return;
    }
    this.#repository.setClaudeSessionForRuntime(this.#paneId, this.#runtimeId, this.#sessionId);
  }

  #state(): PaneActivityState | null {
    return this.#repository.getPaneContext(this.#paneId)?.pane.activity.state ?? null;
  }

  #transition(state: PaneActivityState): void {
    const pane = this.#repository.getPaneContext(this.#paneId)?.pane;
    if (pane?.kind !== this.#paneKind) return;
    const change = this.#repository.setPaneActivityForRuntime(this.#paneId, this.#runtimeId, state);
    if (change !== null) this.#emitActivity(change);
  }
}
