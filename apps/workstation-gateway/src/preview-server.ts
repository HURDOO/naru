import { randomBytes } from "node:crypto";
import type { ServerOptions } from "node:https";
import cookie from "@fastify/cookie";
import websocket from "@fastify/websocket";
import {
  WORKSTATION_GATEWAY_PREVIEW_ENTER_PATH,
  WORKSTATION_GATEWAY_PREVIEW_LIMITS,
} from "@naru/contracts/workstation-gateway/preview/v1";
import {
  isWorkstationGatewayBrowserPath,
  type GatewayBrowserFailureResponseV1,
} from "@naru/contracts/workstation-gateway/v1";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import type { GatewayAppRegistry } from "./app-registry.js";
import type { GatewayAssertionIssuer } from "./assertion-issuer.js";
import {
  createGatewayFastifyServer,
  isPreAuthNavigation,
  isUnsafeMethod,
  isWebSocketUpgrade,
  normalizeError,
  singleHeader,
} from "./browser-server.js";
import {
  GATEWAY_BROWSER_LIMITS,
  hasReservedIdentityHeader,
  rawHeaderBytes,
} from "./browser-security.js";
import {
  gatewayPreviewCookieName,
  type GatewayPreviewListenerTarget,
  type WorkstationGatewayConfig,
} from "./config.js";
import { GatewayError, internalGatewayError } from "./gateway-error.js";
import type { GatewayLogger } from "./logging.js";
import type { GatewayPreviewStore } from "./preview.js";
import { proxyGatewayHttp, proxyGatewayWebSocket } from "./proxy.js";
import type { AuthenticatedGatewaySession, GatewaySessionStore } from "./sessions.js";
import type { GatewayWebSocketRegistry } from "./websocket-registry.js";

interface PreviewAuthorization {
  readonly session: AuthenticatedGatewaySession;
  readonly binding: string;
}

export interface GatewayPreviewServerOptions {
  readonly config: WorkstationGatewayConfig;
  readonly target: GatewayPreviewListenerTarget;
  readonly registry: GatewayAppRegistry;
  readonly sessions: GatewaySessionStore;
  readonly previews: GatewayPreviewStore;
  readonly issuer: GatewayAssertionIssuer;
  readonly sockets: GatewayWebSocketRegistry;
  readonly logger: GatewayLogger;
  readonly httpsOptions: ServerOptions;
}

/**
 * One preview entrance (PI-D021): a port of the canonical hostname that serves one app's preview
 * relay. It holds no authentication ceremony and never authenticates with the Gateway session
 * cookie, which the browser sends to every port of the hostname.
 */
export async function buildGatewayPreviewServer(
  options: GatewayPreviewServerOptions,
): Promise<FastifyInstance> {
  const { config, target } = options;
  const cookieName = gatewayPreviewCookieName(config.sessionCookieName, target.port);
  const server = createGatewayFastifyServer({ config, httpsOptions: options.httpsOptions });
  server.removeAllContentTypeParsers();
  server.addContentTypeParser("*", { parseAs: "buffer" }, (_request, body, done) => {
    done(null, body);
  });
  await server.register(cookie);
  await server.register(websocket, { options: { maxPayload: 4 * 1_024 * 1_024 } });

  server.addHook("onRequest", async (request, reply) => {
    if (isWorkstationGatewayBrowserPath(new URL(request.url, "https://gateway.invalid").pathname)) {
      reply.header("cache-control", "no-store");
    }
    requirePreviewRequestEnvelope(request, target);
    await Promise.resolve();
  });

  server.setErrorHandler((error, request, reply) => {
    const normalized = normalizeError(error);
    options.logger.write({
      level: normalized.code === "INTERNAL_ERROR" ? "error" : "warn",
      event: "preview.request-denied",
      appId: target.app.appId,
      code: normalized.code,
      ...(normalized.diagnosticId === undefined ? {} : { diagnosticId: normalized.diagnosticId }),
    });
    if (reply.raw.headersSent) {
      reply.raw.destroy();
      return;
    }
    reply.header("cache-control", "no-store");
    if (isPreAuthNavigation(request)) {
      void sendPreviewFailurePage(reply, normalized, config.browserOrigin);
      return;
    }
    const failure: GatewayBrowserFailureResponseV1 = {
      version: 1,
      ok: false,
      error: {
        code: normalized.code,
        message: normalized.message,
        ...(normalized.diagnosticId === undefined ? {} : { diagnosticId: normalized.diagnosticId }),
      },
      requestId: request.id,
    };
    void reply.code(normalized.statusCode).send(failure);
  });

  server.get("/_gateway/healthz", () => ({ version: 1, status: "ok" }));

  server.get(WORKSTATION_GATEWAY_PREVIEW_ENTER_PATH, (request, reply) => {
    const requested = new URL(request.raw.url ?? request.url, target.origin);
    const destination = previewEnterDestination(requested.searchParams.get("to"), target.origin);
    const redeemed = options.previews.redeemTicket(
      requested.searchParams.get("ticket") ?? undefined,
      target.origin,
    );
    if (redeemed === undefined) throw previewAuthenticationRequired();
    if (options.sessions.peek(redeemed.sessionId) === undefined) {
      options.previews.revokeSession(redeemed.sessionId);
      throw previewAuthenticationRequired();
    }
    reply.setCookie(cookieName, redeemed.token, {
      secure: true,
      httpOnly: true,
      sameSite: "strict",
      path: "/",
    });
    return reply
      .code(303)
      .header("cache-control", "no-store")
      .header("referrer-policy", "no-referrer")
      .header("location", destination)
      .send();
  });

  server.all("/_gateway/*", (_request, reply) => {
    reply.header("cache-control", "no-store");
    return reply.code(404).send({
      version: 1,
      ok: false,
      error: { code: "REQUEST_INVALID", message: "Gateway endpoint was not found." },
    });
  });

  const authorizations = new WeakMap<FastifyRequest, PreviewAuthorization>();
  const preValidatePreview = async (request: FastifyRequest): Promise<void> => {
    if (
      (isWebSocketUpgrade(request) || isUnsafeMethod(request.method)) &&
      singleHeader(request.headers.origin) === undefined
    ) {
      throw new GatewayError("ORIGIN_DENIED", 403, "Gateway request Origin is not allowed.");
    }
    const preview = options.previews.authenticate(request.cookies[cookieName], target.origin);
    const session = preview === undefined ? undefined : options.sessions.peek(preview.sessionId);
    if (preview === undefined || session === undefined) throw previewAuthenticationRequired();
    authorizations.set(request, { session, binding: preview.binding });
    await Promise.resolve();
  };
  const issue = (authorization: PreviewAuthorization): string =>
    options.issuer.issuePreview(target.app, authorization.session, {
      origin: target.origin,
      binding: authorization.binding,
    }).assertion;
  const httpHandler = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const authorization = requiredAuthorization(authorizations, request);
    try {
      await proxyGatewayHttp({
        request,
        reply,
        app: target.app,
        assertion: issue(authorization),
        sessionCookieName: config.sessionCookieName,
        preview: { frameAncestor: config.browserOrigin },
      });
      options.registry.markAvailable(target.app.appId);
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      options.registry.markUnavailable(target.app.appId);
      options.logger.write({
        level: "warn",
        event: "proxy.request-failed",
        appId: target.app.appId,
        code: "APP_UNAVAILABLE",
      });
      if (reply.raw.headersSent) {
        reply.raw.destroy();
        return;
      }
      throw new GatewayError("APP_UNAVAILABLE", 502, "Gateway managed app is unavailable.");
    }
  };
  const wsHandler = (socket: WebSocket, request: FastifyRequest): void => {
    const authorization = requiredAuthorization(authorizations, request);
    proxyGatewayWebSocket({
      client: socket,
      request,
      app: target.app,
      assertion: issue(authorization),
      session: authorization.session,
      sessionCookieName: config.sessionCookieName,
      sockets: options.sockets,
      logger: options.logger,
      onUpstreamAvailable: () => options.registry.markAvailable(target.app.appId),
      onUpstreamUnavailable: () => options.registry.markUnavailable(target.app.appId),
      preview: true,
    });
  };
  for (const url of ["/", "/*"] as const) {
    server.route({
      method: "GET",
      url,
      preValidation: preValidatePreview,
      handler: httpHandler,
      wsHandler,
    });
    server.route({
      method: ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      url,
      preValidation: preValidatePreview,
      handler: httpHandler,
    });
  }
  return server;
}

function requirePreviewRequestEnvelope(
  request: FastifyRequest,
  target: GatewayPreviewListenerTarget,
): void {
  if (
    request.raw.rawHeaders.length / 2 > GATEWAY_BROWSER_LIMITS.headerCount ||
    rawHeaderBytes(request.raw.rawHeaders) > GATEWAY_BROWSER_LIMITS.headerBytes
  ) {
    throw new GatewayError("REQUEST_INVALID", 431, "Gateway request headers are too large.");
  }
  if (singleHeader(request.headers.host) !== target.host) {
    throw new GatewayError("ORIGIN_DENIED", 403, "Gateway request host is not allowed.");
  }
  const rawOrigin = request.headers.origin;
  if (rawOrigin !== undefined && singleHeader(rawOrigin) !== target.origin) {
    throw new GatewayError("ORIGIN_DENIED", 403, "Gateway request Origin is not allowed.");
  }
  if (hasReservedIdentityHeader(request.headers)) {
    throw new GatewayError("REQUEST_INVALID", 400, "Gateway request headers are invalid.");
  }
}

/** Where the frame goes after entering: a path of this preview origin outside `/_gateway`. */
function previewEnterDestination(value: string | null, origin: string): string {
  if (value === null) return "/";
  if (
    value.length > WORKSTATION_GATEWAY_PREVIEW_LIMITS.enterPathCharacters ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    hasControlCharacter(value)
  ) {
    throw new GatewayError("REQUEST_INVALID", 400, "Gateway preview destination is invalid.");
  }
  let parsed: URL;
  try {
    parsed = new URL(value, origin);
  } catch {
    throw new GatewayError("REQUEST_INVALID", 400, "Gateway preview destination is invalid.");
  }
  if (parsed.origin !== origin || isWorkstationGatewayBrowserPath(parsed.pathname)) {
    throw new GatewayError("REQUEST_INVALID", 400, "Gateway preview destination is invalid.");
  }
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function previewAuthenticationRequired(): GatewayError {
  return new GatewayError("AUTHENTICATION_REQUIRED", 401, "Gateway preview session is not valid.");
}

function requiredAuthorization(
  authorizations: WeakMap<FastifyRequest, PreviewAuthorization>,
  request: FastifyRequest,
): PreviewAuthorization {
  const authorization = authorizations.get(request);
  if (authorization === undefined) throw internalGatewayError();
  return authorization;
}

/** What the frame shows when the Gateway, not the previewed server, answers a navigation. */
function sendPreviewFailurePage(
  reply: FastifyReply,
  error: GatewayError,
  frameAncestor: string,
): FastifyReply {
  const nonce = randomBytes(18).toString("base64url");
  const message =
    error.statusCode === 401
      ? "미리보기 연결이 끝났습니다. 브라우저 Pane에서 새로 고침을 눌러 다시 여세요."
      : error.code === "APP_UNAVAILABLE"
        ? "미리보기를 중계하는 앱이 응답하지 않습니다. 잠시 뒤 새로 고침을 눌러 주세요."
        : "미리보기 요청을 처리하지 못했습니다.";
  return reply
    .code(error.statusCode)
    .header("content-type", "text/html; charset=utf-8")
    .header("x-content-type-options", "nosniff")
    .header("referrer-policy", "no-referrer")
    .header(
      "content-security-policy",
      `default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors ${frameAncestor}`,
    ).send(`<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>미리보기</title>
  <style nonce="${nonce}">
    :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; }
    main { max-width: 40ch; line-height: 1.55; }
    p { margin: 0 0 8px; }
    code { font-size: .85em; opacity: .7; }
  </style>
</head>
<body>
  <main>
    <p>${message}</p>
    <code>${error.code}</code>
  </main>
</body>
</html>`);
}
