import { randomUUID } from "node:crypto";
import type { AgentApprovalDecision } from "@naru/contracts/naru-agent/v1";
import type { AgentRuntimeEvent, HistoryPage } from "../adapter.js";
import type { AntigravityRunnerPlan } from "../channel-protocol.js";
import { fitHistoryPage } from "../history-page.js";
import { fitHistoryTail, parseHistoryCursor } from "../history-window.js";
import { AcpClient, type AcpTransport } from "./acp-client.js";

/**
 * One managed Antigravity conversation driven over ACP (AP-D094), as `ClaudeRunner` drives the
 * Claude SDK: events carry identities and outcomes only. ACP has no paged history read, so the
 * conversation seen by this process (the `session/load` replay and what follows) is held in memory
 * only and served in the Codex turn shape the conversation view already draws (AP-D002).
 */
export interface AntigravityRunnerOptions {
  /** Starts `agy acp` and returns its stdio as a transport. */
  readonly connect: () => AcpTransport;
  readonly plan: AntigravityRunnerPlan;
  /**
   * The model the person set for their own agy (its name or id), which ACP does not apply by
   * itself; null keeps ACP's default.
   */
  readonly personModel?: string | null;
  /** Waits this long for each step that opens the conversation. */
  readonly openTimeoutMs?: number;
}

/** What an ACP session answer says of its mode and model (`session/new`, `session/load`). */
interface SessionState {
  readonly modes?: { readonly currentModeId?: unknown };
  readonly models?: {
    readonly currentModelId?: unknown;
    readonly availableModels?: readonly { readonly modelId?: unknown; readonly name?: unknown }[];
  };
}

type Listener = (event: AgentRuntimeEvent) => void;

interface PermissionOption {
  readonly optionId: string;
  readonly kind: string;
}

interface PendingApproval {
  readonly resolve: (result: unknown) => void;
  readonly options: readonly PermissionOption[];
}

type Item = Record<string, unknown> & { type: string; id: string };

interface Turn {
  readonly id: string;
  readonly startedAt: number;
  readonly items: Item[];
}

const HISTORY_PAGE = 50;
/** Turns held for the conversation view; older ones are dropped from memory. */
const HELD_TURNS = 400;
const OUTPUT_CHARS = 8_000;
const OPEN_TIMEOUT_MS = 120_000;
const CANCELLED = { outcome: { outcome: "cancelled" } } as const;

export class AntigravityRunner {
  readonly #connect: () => AcpTransport;
  readonly #plan: AntigravityRunnerPlan;
  readonly #personModel: string | null;
  readonly #openTimeoutMs: number;
  readonly #listeners = new Set<Listener>();
  readonly #queue: string[] = [];
  readonly #approvals = new Map<string, PendingApproval>();
  readonly #turns: Turn[] = [];
  readonly #toolItems = new Map<string, Item>();
  #client: AcpClient | null = null;
  #sessionId: string | null = null;
  #ready = false;
  #replaying = false;
  #prompting = false;
  #turnsInFlight = 0;
  #interruptRequested = false;
  #stopping = false;
  #exited = false;
  #turnCount = 0;
  #itemCount = 0;

  constructor(options: AntigravityRunnerOptions) {
    this.#connect = options.connect;
    this.#plan = options.plan;
    this.#personModel = options.personModel ?? null;
    this.#openTimeoutMs = options.openTimeoutMs ?? OPEN_TIMEOUT_MS;
    this.#sessionId = options.plan.resumeRef;
  }

  get runtimeSessionRef(): string | null {
    return this.#sessionId;
  }

  get busy(): boolean {
    return this.#turnsInFlight > 0;
  }

  onEvent(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Opens (or reopens) the conversation; resolves once turns can be sent. */
  async start(): Promise<void> {
    if (this.#client !== null) return;
    const client = new AcpClient(this.#connect());
    this.#client = client;
    client.onNotification("session/update", (params) => this.#update(params));
    client.handleRequest("session/request_permission", (params) => this.#permission(params));
    client.onClose(() => this.#closed());
    await this.#within(
      client.request("initialize", {
        protocolVersion: 1,
        // Naru serves neither files nor terminals: agy uses its own tools under its permissions.
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "naru", version: "1" },
      }),
    );
    const { sessionId, state } = await this.#open(client);
    this.#sessionId = sessionId;
    await this.#configure(client, sessionId, state);
    this.#ready = true;
    this.#emit({ type: "conversation-ready", runtimeSessionRef: sessionId });
    void this.#pump();
  }

  /** Starts a turn now, or queues it behind the running one. */
  sendTurn(text: string): void {
    if (this.#stopping || this.#exited) throw new Error("The Antigravity runner has stopped.");
    this.#queue.push(text);
    this.#turnsInFlight += 1;
    this.#emit({ type: "turn-started", turnId: null });
    void this.#pump();
  }

  /** Cancels the running turn; it ends as interrupted when agy answers the prompt. */
  interrupt(): Promise<void> {
    if (!this.#prompting || this.#client === null || this.#sessionId === null) {
      return Promise.resolve();
    }
    this.#interruptRequested = true;
    this.#client.notify("session/cancel", { sessionId: this.#sessionId });
    // ACP: after a cancel the client answers every open permission request as cancelled.
    this.#cancelApprovals();
    return Promise.resolve();
  }

  respondApproval(requestId: string, decision: AgentApprovalDecision): boolean {
    const pending = this.#approvals.get(requestId);
    if (pending === undefined) return false;
    this.#approvals.delete(requestId);
    const wanted =
      decision === "deny"
        ? ["reject_once", "reject_always"]
        : decision === "approve-session"
          ? ["allow_always", "allow_once"]
          : ["allow_once", "allow_always"];
    const option = wanted
      .map((kind) => pending.options.find((candidate) => candidate.kind === kind))
      .find((candidate) => candidate !== undefined);
    pending.resolve(
      option === undefined
        ? CANCELLED
        : { outcome: { outcome: "selected", optionId: option.optionId } },
    );
    this.#emit({ type: "approval-resolved", requestId });
    return true;
  }

  /** The conversation seen by this process, newest first like Claude's offsets (AP-D045). */
  readHistory(cursor: string | null): Promise<HistoryPage> {
    try {
      return Promise.resolve(this.#historyPage(cursor));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error("Invalid history read."));
    }
  }

  #historyPage(cursor: string | null): HistoryPage {
    const all = this.#turns.map((turn) => ({ ...turn, items: [...turn.items] }));
    const read = parseHistoryCursor(cursor);
    if (read.kind === "forward") {
      const page = all.slice(read.offset, read.offset + HISTORY_PAGE);
      const items = fitHistoryPage(page);
      const next = read.offset + items.length;
      return { items, nextCursor: next < all.length ? String(next) : null };
    }
    if (read.kind === "before" && read.offset === 0) return { items: [], nextCursor: "0" };
    const end = read.kind === "latest" ? all.length : Math.min(read.offset, all.length);
    const from = Math.max(0, end - HISTORY_PAGE);
    const items = fitHistoryTail(all.slice(from, end));
    return { items, nextCursor: String(end - items.length) };
  }

  /** Ends the conversation's process; open approvals are cancelled so nothing hangs. */
  async stop(): Promise<void> {
    if (this.#stopping) return;
    this.#stopping = true;
    this.#cancelApprovals();
    const client = this.#client;
    if (client !== null && !client.closed && this.#sessionId !== null) {
      if (this.#prompting) client.notify("session/cancel", { sessionId: this.#sessionId });
      await Promise.race([
        client.request("session/close", { sessionId: this.#sessionId }).catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 2_000)),
      ]);
    }
    client?.close();
    this.#finish("stopped");
  }

  async #open(
    client: AcpClient,
  ): Promise<{ readonly sessionId: string; readonly state: SessionState }> {
    const session = {
      cwd: this.#plan.cwd,
      mcpServers: this.#plan.mcpServers,
      _meta: { antigravity: { systemPrompt: { append: this.#plan.instructions } } },
    };
    const resumeRef = this.#plan.resumeRef;
    if (resumeRef !== null) {
      // Load replays the conversation, which is how this process learns its history.
      this.#replaying = true;
      try {
        const loaded = await this.#within(
          client.request<SessionState | null>("session/load", { sessionId: resumeRef, ...session }),
        );
        return { sessionId: resumeRef, state: loaded ?? {} };
      } catch {
        this.#turns.length = 0;
        this.#toolItems.clear();
      } finally {
        this.#replaying = false;
      }
      try {
        const resumed = await this.#within(
          client.request<SessionState | null>("session/resume", {
            sessionId: resumeRef,
            ...session,
          }),
        );
        return { sessionId: resumeRef, state: resumed ?? {} };
      } catch {
        // Nothing of it to reopen: a new conversation, announced with its new id.
      }
    }
    const created = await this.#within(
      client.request<(SessionState & { sessionId?: unknown }) | null>("session/new", session),
    );
    if (typeof created?.sessionId !== "string" || created.sessionId === "") {
      throw new Error("Antigravity did not name the conversation.");
    }
    return { sessionId: created.sessionId, state: created };
  }

  /**
   * The mode the plan names and the model the person set for their own agy (AP-D094). Each is
   * set only when it differs; a refusal keeps agy's own choice rather than failing the start.
   */
  async #configure(client: AcpClient, sessionId: string, state: SessionState): Promise<void> {
    const mode = this.#plan.mode;
    if (mode !== undefined && state.modes?.currentModeId !== mode) {
      await this.#within(client.request("session/set_mode", { sessionId, modeId: mode })).catch(
        () => undefined,
      );
    }
    const wanted = this.#personModel;
    const models = state.models?.availableModels ?? [];
    const model = models.find((each) => each.name === wanted || each.modelId === wanted);
    if (
      wanted !== null &&
      typeof model?.modelId === "string" &&
      state.models?.currentModelId !== model.modelId
    ) {
      await this.#within(
        client.request("session/set_model", { sessionId, modelId: model.modelId }),
      ).catch(() => undefined);
    }
  }

  async #pump(): Promise<void> {
    const client = this.#client;
    if (!this.#ready || this.#prompting || client === null || this.#sessionId === null) return;
    const text = this.#queue.shift();
    if (text === undefined) return;
    this.#prompting = true;
    this.#beginTurn(text);
    let outcome: "completed" | "interrupted" | "failed";
    try {
      const result = await client.request<{ stopReason?: unknown }>("session/prompt", {
        sessionId: this.#sessionId,
        prompt: [{ type: "text", text }],
      });
      outcome =
        this.#interruptRequested || result?.stopReason === "cancelled"
          ? "interrupted"
          : result?.stopReason === "end_turn"
            ? "completed"
            : "failed";
    } catch {
      outcome = client.closed || this.#interruptRequested ? "interrupted" : "failed";
    }
    this.#prompting = false;
    if (this.#exited) return;
    this.#turnsInFlight = Math.max(0, this.#turnsInFlight - 1);
    if (this.#turnsInFlight === 0) this.#interruptRequested = false;
    this.#emit({ type: "turn-ended", turnId: null, outcome });
    void this.#pump();
  }

  #permission(params: unknown): Promise<unknown> {
    const request = asRecord(params) ?? {};
    const call = asRecord(request.toolCall) ?? {};
    const options = (Array.isArray(request.options) ? request.options : [])
      .map(asRecord)
      .filter((option): option is Record<string, unknown> => option !== null)
      .filter(
        (option) => typeof option.optionId === "string" && typeof option.kind === "string",
      ) as unknown as PermissionOption[];
    // Naru's own tools: Naru checks the agent's capability itself (AP-D089), so it never asks.
    if (mcpServerOf(call) === "naru") {
      const allow = options.find((option) => option.kind === "allow_once") ?? options[0];
      return Promise.resolve(
        allow === undefined
          ? CANCELLED
          : { outcome: { outcome: "selected", optionId: allow.optionId } },
      );
    }
    if (this.#stopping || this.#interruptRequested) return Promise.resolve(CANCELLED);
    const requestId = randomUUID();
    return new Promise((resolve) => {
      this.#approvals.set(requestId, { resolve, options });
      this.#emit({
        type: "approval-requested",
        requestId,
        kind: approvalKind(call),
        summary: approvalSummary(call),
        ...(options.some((option) => option.kind === "allow_always") ? { sessionAllow: true } : {}),
      });
    });
  }

  #cancelApprovals(): void {
    for (const [requestId, pending] of [...this.#approvals]) {
      this.#approvals.delete(requestId);
      pending.resolve(CANCELLED);
      this.#emit({ type: "approval-resolved", requestId });
    }
  }

  #update(params: unknown): void {
    const update = asRecord(asRecord(params)?.update);
    if (update === null || typeof update.sessionUpdate !== "string") return;
    switch (update.sessionUpdate) {
      case "user_message_chunk": {
        // Live turns are recorded when sent; the replay of a loaded conversation brings its own.
        if (!this.#replaying) return;
        const text = contentText(update.content);
        const turn = this.#turns.at(-1);
        const last = turn?.items.at(-1);
        if (turn !== undefined && last?.type === "userMessage" && turn.items.length === 1) {
          appendUserText(last, text);
        } else {
          this.#beginTurn(text);
        }
        return;
      }
      case "agent_message_chunk":
        this.#appendText("agentMessage", contentText(update.content));
        return;
      case "agent_thought_chunk":
        this.#appendText("reasoning", contentText(update.content));
        return;
      case "tool_call":
        this.#toolCall(update);
        return;
      case "tool_call_update":
        this.#toolCallUpdate(update);
        return;
      default:
        return;
    }
  }

  #beginTurn(text: string): void {
    this.#turnCount += 1;
    this.#turns.push({
      id: `turn-${this.#turnCount}`,
      startedAt: Math.floor(Date.now() / 1000),
      items: [{ type: "userMessage", id: this.#itemId(), content: [{ type: "text", text }] }],
    });
    while (this.#turns.length > HELD_TURNS) this.#turns.shift();
  }

  #currentTurn(): Turn {
    const turn = this.#turns.at(-1);
    if (turn !== undefined) return turn;
    this.#beginTurn("");
    return this.#turns.at(-1)!;
  }

  #appendText(type: "agentMessage" | "reasoning", text: string): void {
    if (text === "") return;
    const turn = this.#currentTurn();
    const last = turn.items.at(-1);
    if (type === "agentMessage") {
      if (last?.type === "agentMessage") last.text = `${String(last.text)}${text}`;
      else turn.items.push({ type, id: this.#itemId(), text });
      return;
    }
    if (last?.type === "reasoning") {
      const summary = last.summary as string[];
      summary[0] = `${summary[0] ?? ""}${text}`;
    } else turn.items.push({ type, id: this.#itemId(), summary: [text] });
  }

  #toolCall(update: Record<string, unknown>): void {
    const toolCallId = typeof update.toolCallId === "string" ? update.toolCallId : null;
    const item = toolItem(update, this.#itemId());
    this.#currentTurn().items.push(item);
    if (toolCallId !== null) this.#toolItems.set(toolCallId, item);
    if (!this.#replaying) this.#emit({ type: "tool-activity", ...toolActivity(update) });
  }

  #toolCallUpdate(update: Record<string, unknown>): void {
    const toolCallId = typeof update.toolCallId === "string" ? update.toolCallId : null;
    const item = toolCallId === null ? undefined : this.#toolItems.get(toolCallId);
    if (item === undefined) return;
    if (typeof update.status === "string") item.status = itemStatus(update.status);
    const output = contentOutput(update.content);
    if (output === "") return;
    if (item.type === "commandExecution") {
      const before = typeof item.aggregatedOutput === "string" ? item.aggregatedOutput : "";
      item.aggregatedOutput = clip(`${before}${output}`);
    } else if (item.type === "fileChange") {
      const diff = contentDiff(update.content);
      if (diff !== "") {
        const changes = item.changes as Record<string, unknown>[];
        if (changes[0] !== undefined) changes[0].diff = clip(diff);
      }
    }
  }

  #closed(): void {
    if (this.#stopping) {
      this.#finish("stopped");
      return;
    }
    this.#finish("crashed");
  }

  #finish(reason: "stopped" | "crashed"): void {
    if (this.#exited) return;
    this.#exited = true;
    this.#ready = false;
    this.#cancelApprovals();
    this.#queue.length = 0;
    // A turn that never produced a result is not reported as completed.
    while (this.#turnsInFlight > 0) {
      this.#turnsInFlight -= 1;
      this.#emit({ type: "turn-ended", turnId: null, outcome: "interrupted" });
    }
    this.#emit({ type: "exited", reason });
  }

  #itemId(): string {
    this.#itemCount += 1;
    return `item-${this.#itemCount}`;
  }

  #within<T>(work: Promise<T>): Promise<T> {
    return Promise.race([
      work,
      new Promise<T>((_, reject) =>
        setTimeout(
          () => reject(new Error("Antigravity did not answer in time.")),
          this.#openTimeoutMs,
        ).unref?.(),
      ),
    ]);
  }

  #emit(event: AgentRuntimeEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch {
        // Observers must not break the conversation.
      }
    }
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The MCP server a tool call goes to (`call_mcp_tool`'s `ServerName`), if it is one. */
export function mcpServerOf(call: Record<string, unknown>): string | null {
  for (const source of [call.rawInput, call.args]) {
    const server = asRecord(source)?.ServerName;
    if (typeof server === "string") return server;
  }
  return null;
}

function mcpToolOf(call: Record<string, unknown>): string | null {
  for (const source of [call.rawInput, call.args]) {
    const tool = asRecord(source)?.ToolName;
    if (typeof tool === "string") return tool;
  }
  return null;
}

function firstPath(call: Record<string, unknown>): string | null {
  const locations = Array.isArray(call.locations) ? call.locations : [];
  const path = asRecord(locations[0])?.path;
  return typeof path === "string" && path !== "" ? path : null;
}

function commandOf(call: Record<string, unknown>): string | null {
  for (const source of [call.rawInput, call.args]) {
    const record = asRecord(source);
    for (const key of ["CommandLine", "command", "Command"]) {
      const value = record?.[key];
      if (typeof value === "string" && value.trim() !== "") return value;
    }
  }
  return null;
}

function titleOf(call: Record<string, unknown>): string {
  return typeof call.title === "string" && call.title.trim() !== "" ? call.title : "도구";
}

/** "What it is doing now" (AP-D026): the tool and its short target. */
export function toolActivity(call: Record<string, unknown>): {
  readonly tool: string;
  readonly target: string | null;
} {
  const server = mcpServerOf(call);
  const mcpTool = mcpToolOf(call);
  const tool =
    server !== null && mcpTool !== null
      ? `${server} ${mcpTool}`
      : typeof call.name === "string" && call.name !== ""
        ? call.name
        : typeof call.kind === "string"
          ? call.kind
          : "tool";
  const raw = commandOf(call) ?? firstPath(call) ?? (server === null ? titleOf(call) : null);
  const target = raw === null ? null : raw.replace(/\s+/gu, " ").trim();
  return {
    tool: tool.slice(0, 80),
    target:
      target === null || target === ""
        ? null
        : target.length > 200
          ? `${target.slice(0, 199)}…`
          : target,
  };
}

/** What the person is asked to allow, shortened (AP-D017). */
export function approvalSummary(call: Record<string, unknown>): string {
  const detail = commandOf(call) ?? firstPath(call);
  const text = detail === null ? titleOf(call) : `${titleOf(call)}: ${detail}`;
  return text.length > 300 ? `${text.slice(0, 299)}…` : text;
}

function approvalKind(call: Record<string, unknown>): "command" | "file" | "tool" | "permission" {
  switch (call.kind) {
    case "execute":
      return "command";
    case "edit":
    case "delete":
    case "move":
      return "file";
    case "fetch":
      return "tool";
    default:
      return "permission";
  }
}

function itemStatus(status: string): string {
  return status === "completed" ? "completed" : status === "failed" ? "failed" : "inProgress";
}

/** A tool call as the Codex turn item the conversation view draws. */
function toolItem(call: Record<string, unknown>, id: string): Item {
  const status = itemStatus(typeof call.status === "string" ? call.status : "in_progress");
  const server = mcpServerOf(call);
  if (server !== null) {
    const args = asRecord(asRecord(call.rawInput)?.Arguments ?? asRecord(call.args)?.Arguments);
    return {
      type: "mcpToolCall",
      id,
      server,
      tool: mcpToolOf(call) ?? "",
      arguments: args ?? {},
      status,
    };
  }
  const path = firstPath(call);
  switch (call.kind) {
    case "edit":
    case "delete":
    case "move":
      return {
        type: "fileChange",
        id,
        changes: [{ path: path ?? titleOf(call), diff: clip(contentDiff(call.content)) }],
        status,
      };
    case "execute":
      return { type: "commandExecution", id, command: commandOf(call) ?? titleOf(call), status };
    case "read":
      return {
        type: "commandExecution",
        id,
        command: titleOf(call),
        commandActions: [{ type: "read", path: path ?? titleOf(call) }],
        status,
      };
    case "search":
      return {
        type: "commandExecution",
        id,
        command: titleOf(call),
        commandActions: [{ type: "search", query: titleOf(call) }],
        status,
      };
    default:
      return { type: "dynamicToolCall", id, tool: titleOf(call), success: status !== "failed" };
  }
}

function contentText(content: unknown): string {
  const record = asRecord(content);
  return record?.type === "text" && typeof record.text === "string" ? record.text : "";
}

function appendUserText(item: Item, text: string): void {
  const content = item.content as { type: string; text: string }[];
  if (content[0] === undefined) content.push({ type: "text", text });
  else content[0].text = `${content[0].text}${text}`;
}

/** Text a tool call reported (`content` blocks of type `content`). */
function contentOutput(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      const record = asRecord(block);
      return record?.type === "content" ? contentText(record.content) : "";
    })
    .join("");
}

/** A diff block as a unified-style diff the view counts lines of. */
function contentDiff(content: unknown): string {
  if (!Array.isArray(content)) return "";
  for (const block of content) {
    const record = asRecord(block);
    if (record?.type !== "diff" || typeof record.newText !== "string") continue;
    const before = typeof record.oldText === "string" ? record.oldText.split("\n") : [];
    const after = record.newText.split("\n");
    const path = typeof record.path === "string" ? record.path : "";
    return [
      `--- ${path}`,
      `+++ ${path}`,
      ...before.map((line) => `-${line}`),
      ...after.map((line) => `+${line}`),
    ].join("\n");
  }
  return "";
}

function clip(text: string): string {
  return text.length > OUTPUT_CHARS ? `${text.slice(0, OUTPUT_CHARS - 1)}…` : text;
}
