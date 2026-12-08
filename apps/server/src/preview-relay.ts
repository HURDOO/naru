import { randomBytes } from "node:crypto";
import {
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
} from "node:http";
import { networkInterfaces } from "node:os";
import { WORKSTATION_GATEWAY_PREVIEW_UPSTREAM_PREFIX } from "@naru/contracts/workstation-gateway/preview/v1";
import { WORKSTATION_GATEWAY_ASSERTION_HEADER } from "@naru/contracts/workstation-gateway/v1";
import type { OpenPreviewResponse } from "@naru/contracts";
import {
  GatewayAssertionError,
  type GatewayAssertionReplayStore,
  type GatewayReplayClaimResult,
} from "@naru/gateway-verifier";
import { verifyGatewayPreviewAssertion } from "@naru/gateway-verifier/preview";
import type { FastifyReply, FastifyRequest } from "fastify";
import WebSocket, { type RawData } from "ws";
import { AppError } from "./errors.js";
import type { GatewayManagedAuthSettings } from "./gateway-auth.js";

/** How long a slot stays with its address after the page last opened it (AP-D054). */
export const PREVIEW_LEASE_MS = 120_000;
/** The Gateway accepts up to this much request body (its configured ceiling). */
export const PREVIEW_REQUEST_BODY_BYTES = 4 * 1_024 * 1_024;
const PREVIEW_IDLE_TIMEOUT_MS = 30_000;
const PREVIEW_WEBSOCKET_PAYLOAD_BYTES = 4 * 1_024 * 1_024;
const PREVIEW_REPLAY_ENTRIES = 100_000;

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** An HTTP server on this computer that a browser Pane may show (AP-D054). */
export interface PreviewTarget {
  /** `http://localhost:5173` */
  readonly origin: string;
  /** The `Host` header that server expects, such as `localhost:5173`. */
  readonly host: string;
  readonly port: number;
  /** Literal addresses to connect to, in order. `localhost` may listen on either family. */
  readonly addresses: readonly string[];
}

export interface PreviewTargetPolicy {
  /** Naru's own listener, which a preview never points back at. */
  readonly ownPort: number;
  /** IPv4 addresses assigned to this computer's interfaces right now. */
  readonly localAddresses: () => readonly string[];
}

export interface ParsedPreviewAddress {
  readonly target: PreviewTarget;
  /** Path, query and fragment to show first. */
  readonly path: string;
  /** The normalized address, such as `http://localhost:5173/`. */
  readonly url: string;
}

export function systemLocalAddresses(): readonly string[] {
  return Object.values(networkInterfaces()).flatMap((addresses) =>
    (addresses ?? [])
      .filter((address) => address.family === "IPv4")
      .map((address) => address.address),
  );
}

/**
 * Reads what a person typed or an agent attached and decides whether it is a server on this
 * computer. Anything else is refused here and opens in a new tab instead (AP-D054).
 */
export function parsePreviewAddress(
  input: string,
  policy: PreviewTargetPolicy,
): ParsedPreviewAddress {
  const trimmed = input.trim();
  const candidate = /^\d{1,5}$/.test(trimmed)
    ? `http://localhost:${trimmed}`
    : /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
      ? trimmed
      : `http://${trimmed}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw invalidTarget("주소를 읽을 수 없습니다.");
  }
  if (url.protocol === "https:") {
    throw invalidTarget("HTTPS 주소는 브라우저 Pane에 넣지 않습니다. 새 탭으로 여세요.");
  }
  if (url.protocol !== "http:") throw invalidTarget("http 주소만 열 수 있습니다.");
  if (url.username !== "" || url.password !== "") {
    throw invalidTarget("주소에 사용자 정보를 넣을 수 없습니다.");
  }
  // A server bound to every interface is reached on loopback from here.
  if (url.hostname === "0.0.0.0") url.hostname = "localhost";
  const addresses = localTargetAddresses(url.hostname, policy);
  if (addresses === undefined) {
    throw invalidTarget(
      "이 컴퓨터에서 뜬 서버만 브라우저 Pane에 넣습니다. 다른 주소는 새 탭으로 여세요.",
    );
  }
  const port = url.port === "" ? 80 : Number(url.port);
  if (port === policy.ownPort) {
    throw invalidTarget("Naru 자신의 주소는 브라우저 Pane에 넣을 수 없습니다.");
  }
  return {
    target: { origin: url.origin, host: url.host, port, addresses },
    path: `${url.pathname}${url.search}${url.hash}`,
    url: url.href,
  };
}

function localTargetAddresses(
  hostname: string,
  policy: PreviewTargetPolicy,
): readonly string[] | undefined {
  if (hostname === "localhost") return ["127.0.0.1", "::1"];
  if (hostname === "[::1]") return ["::1"];
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return [hostname];
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) && policy.localAddresses().includes(hostname)) {
    return [hostname];
  }
  return undefined;
}

function invalidTarget(message: string): AppError {
  return new AppError("PREVIEW_TARGET_INVALID", 400, message);
}

interface PreviewSlot {
  readonly origin: string;
  target: PreviewTarget | undefined;
  binding: string;
  leaseUntil: number;
  /** The address of `target.addresses` that answered last. */
  address: string | undefined;
}

export type PreviewSlotResolution =
  | { readonly state: "current"; readonly target: PreviewTarget; readonly address?: string }
  | { readonly state: "stale" };

/**
 * One preview origin shows one server at a time. A slot is leased while a page shows it; when a
 * slot goes to another server it gets a new binding, and requests that still carry the old one
 * are refused, so a frame never shows a server other than the address beside it (AP-D054).
 */
export class PreviewSlots {
  readonly #slots: PreviewSlot[];

  constructor(
    origins: readonly string[],
    private readonly now: () => number = Date.now,
    private readonly leaseMs = PREVIEW_LEASE_MS,
  ) {
    this.#slots = origins.map((origin) => ({
      origin,
      target: undefined,
      binding: "",
      leaseUntil: 0,
      address: undefined,
    }));
  }

  open(target: PreviewTarget): Pick<OpenPreviewResponse, "origin" | "binding" | "leaseSeconds"> {
    const now = this.now();
    const leaseSeconds = Math.floor(this.leaseMs / 1_000);
    const current = this.#slots.find((slot) => slot.target?.origin === target.origin);
    if (current !== undefined) {
      current.leaseUntil = now + this.leaseMs;
      return { origin: current.origin, binding: current.binding, leaseSeconds };
    }
    const free = this.#slots
      .filter((slot) => slot.target === undefined || slot.leaseUntil <= now)
      .sort((left, right) => left.leaseUntil - right.leaseUntil)[0];
    if (free === undefined) {
      throw new AppError(
        "PREVIEW_BUSY",
        409,
        "미리보기 자리가 모두 사용 중입니다. 다른 브라우저 Pane을 닫은 뒤 다시 여세요.",
      );
    }
    free.target = target;
    free.binding = randomBytes(18).toString("base64url");
    free.leaseUntil = now + this.leaseMs;
    free.address = undefined;
    return { origin: free.origin, binding: free.binding, leaseSeconds };
  }

  resolve(origin: string, binding: string): PreviewSlotResolution {
    const slot = this.#slots.find((candidate) => candidate.origin === origin);
    if (slot?.target === undefined || slot.binding !== binding) return { state: "stale" };
    return {
      state: "current",
      target: slot.target,
      ...(slot.address === undefined ? {} : { address: slot.address }),
    };
  }

  /** Remembers which address of a `localhost` server answered, to try it first next time. */
  answered(origin: string, binding: string, address: string): void {
    const slot = this.#slots.find((candidate) => candidate.origin === origin);
    if (slot !== undefined && slot.binding === binding) slot.address = address;
  }
}

/**
 * Preview principals get their own replay store. A development page asks for hundreds of modules
 * at once, and that must never fill the store that guards the Naru API.
 */
export class PreviewReplayStore implements GatewayAssertionReplayStore {
  readonly #claims = new Map<string, number>();
  #prunedAt = -1;

  constructor(private readonly capacity = PREVIEW_REPLAY_ENTRIES) {}

  claim(key: string, expiresAt: number, now: number): GatewayReplayClaimResult {
    if (now !== this.#prunedAt) {
      this.#prunedAt = now;
      for (const [claimed, expiry] of this.#claims) {
        if (expiry <= now) this.#claims.delete(claimed);
      }
    }
    if (this.#claims.has(key)) return "replayed";
    if (this.#claims.size >= this.capacity) return "capacity-exceeded";
    this.#claims.set(key, expiresAt);
    return "accepted";
  }
}

export interface PreviewRequestIdentity {
  /** The preview origin the Gateway received the request on. */
  readonly origin: string;
  readonly binding: string;
}

/**
 * Accepts only a Gateway preview principal whose `origin` is one of this app's preview origins.
 * The app's own authenticator reads only base principals for the canonical Origin, so the two
 * never accept each other's requests.
 */
export class PreviewRequestAuthenticator {
  readonly #origins: ReadonlySet<string>;
  readonly #replay = new PreviewReplayStore();

  constructor(
    private readonly settings: GatewayManagedAuthSettings,
    origins: readonly string[],
  ) {
    this.#origins = new Set(origins);
  }

  authenticate(headers: IncomingHttpHeaders): PreviewRequestIdentity {
    const assertion = headers[WORKSTATION_GATEWAY_ASSERTION_HEADER];
    if (typeof assertion !== "string" || assertion.length === 0) throw authenticationRequired();
    try {
      const { principal } = verifyGatewayPreviewAssertion(assertion, {
        expectedIssuer: this.settings.issuer,
        expectedAudience: this.settings.audience,
        expectedOrigins: this.#origins,
        resolveKey: (keyId) => this.settings.verifierKeys.get(keyId),
        replayStore: this.#replay,
      });
      if (principal.sub !== this.settings.ownerSubject) throw authenticationRequired();
      return { origin: principal.origin, binding: principal.previewBinding };
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (error instanceof GatewayAssertionError) throw authenticationRequired();
      throw error;
    }
  }
}

function authenticationRequired(): AppError {
  return new AppError("AUTH_REQUIRED", 401, "Gateway 인증이 필요합니다.");
}

export interface PreviewRelay {
  readonly authenticator: PreviewRequestAuthenticator;
  readonly slots: PreviewSlots;
  readonly policy: PreviewTargetPolicy;
}

/** The path the previewed server sees: everything after the Gateway's preview prefix. */
export function previewTargetPath(rawUrl: string): string {
  const path = rawUrl.slice(WORKSTATION_GATEWAY_PREVIEW_UPSTREAM_PREFIX.length);
  return path.startsWith("/") ? path : `/${path}`;
}

export async function relayPreviewHttp(
  relay: PreviewRelay,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const identity = relay.authenticator.authenticate(request.headers);
  const resolved = relay.slots.resolve(identity.origin, identity.binding);
  if (resolved.state === "stale") {
    await sendPreviewNotice(
      request,
      reply,
      409,
      "이 미리보기는 다른 주소로 바뀌었습니다. 브라우저 Pane에서 새로 고침을 눌러 다시 여세요.",
    );
    return;
  }
  const { target } = resolved;
  const path = previewTargetPath(request.raw.url ?? request.url);
  const headers = targetRequestHeaders(request.headers, target, identity.origin);
  const body = Buffer.isBuffer(request.body) ? request.body : undefined;
  if (body === undefined) delete headers["content-length"];
  else headers["content-length"] = String(body.byteLength);

  let failure: unknown;
  for (const address of orderedAddresses(target, resolved.address)) {
    try {
      const response = await requestTarget(
        address,
        target.port,
        request.method,
        path,
        headers,
        body,
      );
      relay.slots.answered(identity.origin, identity.binding, address);
      reply.code(response.statusCode ?? 502);
      const connectionTokens = headerTokens(response.headers.connection);
      for (const [name, value] of Object.entries(response.headers)) {
        if (
          value === undefined ||
          HOP_BY_HOP_HEADERS.has(name) ||
          connectionTokens.has(name) ||
          // HSTS is per hostname, and this hostname is Naru's.
          name === "strict-transport-security"
        ) {
          continue;
        }
        if (name === "location" && typeof value === "string") {
          reply.header(name, relativeLocation(value, target));
        } else if (name === "set-cookie") {
          reply.header(name, (Array.isArray(value) ? value : [value]).map(withoutCookieDomain));
        } else {
          reply.header(name, value);
        }
      }
      await reply.send(response);
      return;
    } catch (error) {
      failure = error;
      if (!isConnectionRefused(error)) break;
    }
  }
  await sendPreviewNotice(
    request,
    reply,
    isTimeout(failure) ? 504 : 502,
    `${target.host}이(가) 응답하지 않습니다. 서버가 켜져 있는지 확인한 뒤 새로 고침을 눌러 주세요.`,
  );
}

export function relayPreviewWebSocket(
  relay: PreviewRelay,
  client: WebSocket,
  request: FastifyRequest,
): void {
  let identity: PreviewRequestIdentity;
  try {
    identity = relay.authenticator.authenticate(request.headers);
  } catch {
    client.close(1008, "Preview authentication required");
    return;
  }
  const resolved = relay.slots.resolve(identity.origin, identity.binding);
  if (resolved.state === "stale") {
    client.close(1008, "Preview is no longer current");
    return;
  }
  const { target } = resolved;
  const path = previewTargetPath(request.raw.url ?? request.url);
  const headers = targetRequestHeaders(request.headers, target, identity.origin);
  const protocols = offeredSubprotocols(headers["sec-websocket-protocol"]);
  for (const name of Object.keys(headers)) {
    if (name.startsWith("sec-websocket-") || name === "content-length") delete headers[name];
  }
  const addresses = orderedAddresses(target, resolved.address);
  const pending: { data: RawData; binary: boolean }[] = [];
  let pendingBytes = 0;
  let upstream: WebSocket | undefined;
  let closed = false;
  const closeBoth = (code: number, reason: string): void => {
    closed = true;
    if (client.readyState < client.CLOSING) client.close(code, reason);
    if (upstream !== undefined && upstream.readyState < upstream.CLOSING) {
      upstream.close(code, reason);
    }
  };

  client.on("message", (data, binary) => {
    if (upstream?.readyState === WebSocket.OPEN) {
      upstream.send(data, { binary });
      return;
    }
    pendingBytes += rawDataBytes(data);
    if (pending.length >= 64 || pendingBytes > 1_024 * 1_024) {
      closeBoth(1009, "Preview websocket queue exceeded");
      return;
    }
    pending.push({ data, binary });
  });
  client.once("close", (code, reason) => {
    closed = true;
    if (upstream !== undefined && upstream.readyState < upstream.CLOSING) {
      upstream.close(webSocketCloseCode(code), reason.subarray(0, 120).toString("utf8"));
    }
  });

  const connect = (index: number): void => {
    const address = addresses[index];
    if (address === undefined || closed) {
      closeBoth(1011, "Preview server unavailable");
      return;
    }
    const socket = new WebSocket(
      `ws://${address.includes(":") ? `[${address}]` : address}:${target.port}${path}`,
      protocols,
      {
        headers,
        handshakeTimeout: 10_000,
        maxPayload: PREVIEW_WEBSOCKET_PAYLOAD_BYTES,
        perMessageDeflate: false,
        followRedirects: false,
      },
    );
    upstream = socket;
    socket.once("open", () => {
      if (socket.protocol !== client.protocol) {
        closeBoth(1002, "Preview websocket subprotocol mismatch");
        return;
      }
      relay.slots.answered(identity.origin, identity.binding, address);
      for (const item of pending) socket.send(item.data, { binary: item.binary });
      pending.length = 0;
      pendingBytes = 0;
    });
    socket.on("message", (data, binary) => {
      if (client.readyState === client.OPEN) client.send(data, { binary });
    });
    socket.once("close", (code, reason) => {
      if (upstream !== socket) return;
      if (client.readyState < client.CLOSING) {
        client.close(webSocketCloseCode(code), reason.subarray(0, 120).toString("utf8"));
      }
    });
    socket.once("error", (error) => {
      if (upstream !== socket) return;
      if (socket.readyState !== WebSocket.OPEN && isConnectionRefused(error)) {
        upstream = undefined;
        connect(index + 1);
        return;
      }
      closeBoth(1011, "Preview server unavailable");
    });
  };
  connect(0);
}

/** How long opening a preview waits to see whether its server refuses frames (AP-D085). */
const FRAMING_PROBE_TIMEOUT_MS = 3_000;

/**
 * Whether a server's Content-Security-Policy keeps its page out of the preview frame (AP-D085).
 * The Gateway drops `X-Frame-Options` from preview responses and adds its own
 * `frame-ancestors <canonical Origin>` (PI-D021), so only the server's own `frame-ancestors` can
 * refuse. Every policy must allow the Naru page around the frame; seen from a preview origin on
 * another port only `*`, a scheme (`https:`) or a host wildcard (`https://*`) does. `'self'` is the
 * preview origin, never Naru's, and a host the server names is taken as not Naru's either.
 */
export function frameAncestorsRefuse(headers: readonly string[]): boolean {
  for (const header of headers) {
    // One header may carry several policies, separated by commas.
    for (const policy of header.split(",")) {
      const directive = policy
        .split(";")
        .map((part) => part.trim().split(/\s+/u))
        .find((tokens) => tokens[0]?.toLowerCase() === "frame-ancestors");
      if (directive === undefined) continue;
      const allows = directive
        .slice(1)
        .map((source) => source.toLowerCase())
        .some((source) => source === "*" || /^https?:(?:\/\/\*)?$/u.test(source));
      if (!allows) return true;
    }
  }
  return false;
}

/**
 * Asks the previewed server for the page once, as the frame would, and reads only its headers
 * (AP-D085). False when it does not answer in time or at all: the frame then shows what happens.
 */
export async function previewRefusesFraming(
  target: PreviewTarget,
  path: string,
  timeoutMs = FRAMING_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  // The fragment stays in the browser.
  const requestPath = path.split("#")[0] || "/";
  for (const address of target.addresses) {
    try {
      const response = await requestTarget(
        address,
        target.port,
        "GET",
        requestPath,
        { host: target.host, accept: "text/html,*/*" },
        undefined,
        timeoutMs,
      );
      const policies = response.headersDistinct["content-security-policy"] ?? [];
      response.destroy();
      return frameAncestorsRefuse(policies);
    } catch (error) {
      if (!isConnectionRefused(error)) return false;
    }
  }
  return false;
}

function orderedAddresses(target: PreviewTarget, preferred: string | undefined): readonly string[] {
  if (preferred === undefined || !target.addresses.includes(preferred)) return target.addresses;
  return [preferred, ...target.addresses.filter((address) => address !== preferred)];
}

function requestTarget(
  address: string,
  port: number,
  method: string,
  path: string,
  headers: OutgoingHttpHeaders,
  body: Buffer | undefined,
  timeoutMs = PREVIEW_IDLE_TIMEOUT_MS,
): Promise<IncomingMessage> {
  return new Promise<IncomingMessage>((resolvePromise, reject) => {
    const upstream = httpRequest({ host: address, port, method, path, headers }, resolvePromise);
    upstream.once("error", reject);
    upstream.setTimeout(timeoutMs, () => {
      upstream.destroy(
        Object.assign(new Error("Preview server timed out."), { code: "ETIMEDOUT" }),
      );
    });
    upstream.end(body);
  });
}

/**
 * The previewed server sees the request it would get if the person opened its own address: its
 * own Host, Origin and Referer, and nothing that identifies the Gateway or its principal.
 */
function targetRequestHeaders(
  source: IncomingHttpHeaders,
  target: PreviewTarget,
  previewOrigin: string,
): OutgoingHttpHeaders {
  const headers: OutgoingHttpHeaders = {};
  const connectionTokens = headerTokens(source.connection);
  for (const [name, value] of Object.entries(source)) {
    if (
      value === undefined ||
      name === "host" ||
      HOP_BY_HOP_HEADERS.has(name) ||
      connectionTokens.has(name) ||
      name.startsWith("x-workstation-gateway-")
    ) {
      continue;
    }
    if (name === "origin") {
      if (value === previewOrigin) headers.origin = target.origin;
      continue;
    }
    if (name === "referer") {
      if (typeof value === "string" && value.startsWith(`${previewOrigin}/`)) {
        headers.referer = `${target.origin}${value.slice(previewOrigin.length)}`;
      }
      continue;
    }
    headers[name] = value;
  }
  headers.host = target.host;
  return headers;
}

/** A redirect to the server's own origin stays inside the frame; any other is left as it is. */
function relativeLocation(value: string, target: PreviewTarget): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  if (url.origin !== target.origin) return value;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** A cookie scoped to `localhost` would be dropped on the preview hostname. */
function withoutCookieDomain(cookie: string): string {
  return cookie
    .split(";")
    .filter((part) => !/^\s*domain\s*=/i.test(part))
    .join(";");
}

function offeredSubprotocols(value: OutgoingHttpHeaders[string]): string[] {
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .map((protocol) => protocol.trim())
    .filter((protocol) => /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(protocol))
    .slice(0, 16);
}

function headerTokens(value: string | undefined): Set<string> {
  return new Set(
    (value ?? "")
      .split(",")
      .map((token) => token.trim().toLowerCase())
      .filter(Boolean),
  );
}

function rawDataBytes(data: RawData): number {
  if (Array.isArray(data)) return data.reduce((total, item) => total + item.byteLength, 0);
  return data.byteLength;
}

function webSocketCloseCode(code: number): number {
  const protocolCode = code >= 1_000 && code <= 1_014;
  const reservedCode = code === 1_004 || code === 1_005 || code === 1_006;
  return (protocolCode && !reservedCode) || (code >= 3_000 && code <= 4_999) ? code : 1_011;
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { readonly code: unknown }).code)
    : undefined;
}

function isConnectionRefused(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ECONNREFUSED" || code === "EADDRNOTAVAIL" || code === "EHOSTUNREACH";
}

function isTimeout(error: unknown): boolean {
  return errorCode(error) === "ETIMEDOUT";
}

/**
 * What the frame shows when Naru, not the previewed server, answers. Requests that are not a page
 * load get the same status with a short plain body.
 */
async function sendPreviewNotice(
  request: FastifyRequest,
  reply: FastifyReply,
  statusCode: number,
  message: string,
): Promise<void> {
  reply.code(statusCode).header("cache-control", "no-store");
  const accept = request.headers.accept ?? "";
  const navigation =
    request.method === "GET" &&
    (request.headers["sec-fetch-mode"] === "navigate" || accept.includes("text/html"));
  if (!navigation) {
    await reply.header("content-type", "text/plain; charset=utf-8").send(message);
    return;
  }
  const nonce = randomBytes(18).toString("base64url");
  await reply
    .header("content-type", "text/html; charset=utf-8")
    .header("x-content-type-options", "nosniff")
    .header("referrer-policy", "no-referrer")
    .header(
      "content-security-policy",
      `default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'`,
    ).send(`<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>미리보기</title>
  <style nonce="${nonce}">
    :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; }
    p { max-width: 40ch; margin: 0; line-height: 1.55; }
  </style>
</head>
<body>
  <p>${escapeHtml(message)}</p>
</body>
</html>`);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
