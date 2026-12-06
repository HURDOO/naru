import { createHmac, randomBytes } from "node:crypto";
import { WORKSTATION_GATEWAY_PREVIEW_LIMITS } from "@naru/contracts/workstation-gateway/preview/v1";
import type { GatewayClock } from "./sessions.js";
import { SystemGatewayClock } from "./sessions.js";

interface PendingTicket {
  readonly sessionId: string;
  readonly origin: string;
  readonly binding: string;
  readonly expiresAt: number;
}

interface PreviewSession {
  readonly sessionId: string;
  readonly origin: string;
  readonly binding: string;
}

export interface IssuedPreviewTicket {
  readonly ticket: string;
  readonly expiresAt: number;
}

export interface RedeemedPreviewTicket {
  /** The preview cookie value. Only its digest is kept. */
  readonly token: string;
  readonly sessionId: string;
  readonly binding: string;
}

export interface AuthenticatedPreviewSession {
  /** The Gateway session that minted the ticket; the caller rechecks that it is still valid. */
  readonly sessionId: string;
  readonly binding: string;
}

/**
 * One-time tickets and port-scoped preview sessions (PI-D021). Everything is in memory: a Gateway
 * restart ends every preview session, and the canonical Origin page enters again with a new ticket.
 */
export class GatewayPreviewStore {
  readonly #tickets = new Map<string, PendingTicket>();
  readonly #sessions = new Map<string, PreviewSession>();

  constructor(
    private readonly digestKey: Buffer,
    private readonly clock: GatewayClock = new SystemGatewayClock(),
  ) {}

  issueTicket(input: {
    readonly sessionId: string;
    readonly origin: string;
    readonly binding: string;
  }): IssuedPreviewTicket {
    const now = this.clock.nowMs();
    for (const [digest, pending] of this.#tickets) {
      if (pending.expiresAt <= now) this.#tickets.delete(digest);
    }
    while (this.#tickets.size >= WORKSTATION_GATEWAY_PREVIEW_LIMITS.pendingTickets) {
      const oldest = this.#tickets.keys().next().value;
      if (oldest === undefined) break;
      this.#tickets.delete(oldest);
    }
    const ticket = randomBytes(32).toString("base64url");
    const expiresAt = now + WORKSTATION_GATEWAY_PREVIEW_LIMITS.ticketTtlSeconds * 1_000;
    this.#tickets.set(this.#digest("ticket", ticket), { ...input, expiresAt });
    return { ticket, expiresAt };
  }

  /** A ticket works once, on the preview origin it was minted for, before it expires. */
  redeemTicket(ticket: string | undefined, origin: string): RedeemedPreviewTicket | undefined {
    if (ticket === undefined || ticket.length < 32 || ticket.length > 128) return undefined;
    const digest = this.#digest("ticket", ticket);
    const pending = this.#tickets.get(digest);
    if (pending === undefined) return undefined;
    this.#tickets.delete(digest);
    if (pending.expiresAt <= this.clock.nowMs() || pending.origin !== origin) return undefined;

    while (this.#sessions.size >= WORKSTATION_GATEWAY_PREVIEW_LIMITS.sessions) {
      const oldest = this.#sessions.keys().next().value;
      if (oldest === undefined) break;
      this.#sessions.delete(oldest);
    }
    const token = randomBytes(32).toString("base64url");
    this.#sessions.set(this.#digest("session", token), {
      sessionId: pending.sessionId,
      origin,
      binding: pending.binding,
    });
    return { token, sessionId: pending.sessionId, binding: pending.binding };
  }

  authenticate(token: string | undefined, origin: string): AuthenticatedPreviewSession | undefined {
    if (token === undefined || token.length < 32 || token.length > 128) return undefined;
    const digest = this.#digest("session", token);
    const session = this.#sessions.get(digest);
    if (session === undefined || session.origin !== origin) return undefined;
    // Kept in order of use: when the store is full, a frame nobody looks at goes first, not one
    // that has been open the longest.
    this.#sessions.delete(digest);
    this.#sessions.set(digest, session);
    return { sessionId: session.sessionId, binding: session.binding };
  }

  /** Ends every ticket and preview session a Gateway session minted. */
  revokeSession(sessionId: string): void {
    for (const [digest, pending] of this.#tickets) {
      if (pending.sessionId === sessionId) this.#tickets.delete(digest);
    }
    for (const [digest, session] of this.#sessions) {
      if (session.sessionId === sessionId) this.#sessions.delete(digest);
    }
  }

  get pendingTicketCount(): number {
    return this.#tickets.size;
  }

  get sessionCount(): number {
    return this.#sessions.size;
  }

  #digest(purpose: "ticket" | "session", value: string): string {
    return createHmac("sha256", this.digestKey)
      .update(`preview-${purpose}`)
      .update("\0")
      .update(value)
      .digest("base64url");
  }
}
