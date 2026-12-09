import { spawn } from "node:child_process";
import { lineReader } from "../channel-protocol.js";

/**
 * A JSON-RPC 2.0 client for one Agent Client Protocol server over newline-delimited stdio (AP-D094).
 * The Antigravity CLI (`agy acp`) is the server: Naru's runner sends requests (`initialize`,
 * `session/*`) and answers the agent's own requests (`session/request_permission`). Nothing here
 * stores conversation text.
 */
export interface AcpTransport {
  write(line: string): void;
  onData(listener: (chunk: Buffer | string) => void): void;
  onClose(listener: () => void): void;
  close(): void;
}

/** An ACP error answer (its code and a short message), or the connection closing (-32000). */
export class AcpError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "AcpError";
  }
}

type RequestHandler = (params: unknown) => Promise<unknown>;
type NotificationHandler = (params: unknown) => void;

interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: AcpError) => void;
}

const METHOD_NOT_FOUND = -32601;
const closedError = (): AcpError => new AcpError(-32000, "The ACP connection closed.");

export class AcpClient {
  readonly #transport: AcpTransport;
  readonly #pending = new Map<number, Pending>();
  readonly #requestHandlers = new Map<string, RequestHandler>();
  readonly #notificationHandlers = new Map<string, NotificationHandler>();
  readonly #closeListeners = new Set<() => void>();
  #next = 1;
  #closed = false;

  constructor(transport: AcpTransport) {
    this.#transport = transport;
    const read = lineReader(
      (line) => this.#receive(line),
      () => this.close(),
    );
    transport.onData(read);
    transport.onClose(() => this.#ended());
  }

  get closed(): boolean {
    return this.#closed;
  }

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.#closed) return Promise.reject(closedError());
    const id = this.#next++;
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.#write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.#closed) return;
    this.#write({ jsonrpc: "2.0", method, params });
  }

  /** Answers the agent's requests of this method; unknown methods get "method not found". */
  handleRequest(method: string, handler: RequestHandler): void {
    this.#requestHandlers.set(method, handler);
  }

  onNotification(method: string, handler: NotificationHandler): void {
    this.#notificationHandlers.set(method, handler);
  }

  onClose(listener: () => void): () => void {
    this.#closeListeners.add(listener);
    return () => this.#closeListeners.delete(listener);
  }

  close(): void {
    if (this.#closed) return;
    this.#transport.close();
    this.#ended();
  }

  #ended(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#pending.values()) pending.reject(closedError());
    this.#pending.clear();
    for (const listener of this.#closeListeners) {
      try {
        listener();
      } catch {
        // A listener must not keep the others from hearing the close.
      }
    }
  }

  #write(message: unknown): void {
    try {
      this.#transport.write(`${JSON.stringify(message)}\n`);
    } catch {
      this.close();
    }
  }

  #receive(line: string): void {
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
      message = parsed as Record<string, unknown>;
    } catch {
      // Not protocol: an agent's stray stdout line is ignored, never echoed.
      return;
    }
    const method = typeof message.method === "string" ? message.method : null;
    const id = message.id;
    if (method !== null && (typeof id === "number" || typeof id === "string")) {
      void this.#answer(id, method, message.params);
      return;
    }
    if (method !== null) {
      try {
        this.#notificationHandlers.get(method)?.(message.params);
      } catch {
        // Observers must not break the connection.
      }
      return;
    }
    if (typeof id !== "number") return;
    const pending = this.#pending.get(id);
    if (pending === undefined) return;
    this.#pending.delete(id);
    if (message.error !== undefined) pending.reject(asError(message.error));
    else pending.resolve(message.result);
  }

  async #answer(id: number | string, method: string, params: unknown): Promise<void> {
    const handler = this.#requestHandlers.get(method);
    if (handler === undefined) {
      this.#write({
        jsonrpc: "2.0",
        id,
        error: { code: METHOD_NOT_FOUND, message: "Not supported by Naru." },
      });
      return;
    }
    try {
      const result = await handler(params);
      this.#write({ jsonrpc: "2.0", id, result });
    } catch {
      this.#write({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: "Naru could not answer." },
      });
    }
  }
}

/**
 * An ACP server process (`agy acp`) as a transport. Its stderr is dropped unread: it is the
 * agent's own log, not protocol, and Naru keeps no conversation text.
 */
export function spawnAcpServer(
  executable: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
): AcpTransport {
  const child = spawn(executable, [...args], {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const closeListeners = new Set<() => void>();
  let closed = false;
  const ended = () => {
    if (closed) return;
    closed = true;
    for (const listener of closeListeners) listener();
  };
  child.on("exit", ended);
  child.on("error", ended);
  // A write after the agent exited must not crash the runner; the exit is reported instead.
  child.stdin.on("error", () => undefined);
  return {
    write: (line) => {
      if (!closed) child.stdin.write(line);
    },
    onData: (listener) => {
      child.stdout.on("data", listener);
    },
    onClose: (listener) => {
      closeListeners.add(listener);
    },
    close: () => {
      child.stdin.end();
      child.kill("SIGTERM");
    },
  };
}

function asError(value: unknown): AcpError {
  const record =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  return new AcpError(
    typeof record.code === "number" ? record.code : -32603,
    typeof record.message === "string" ? record.message.slice(0, 300) : "ACP error",
  );
}
