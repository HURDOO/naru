import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { request as httpsRequest } from "node:https";
import type { AddressInfo } from "node:net";
import { WORKSTATION_GATEWAY_PREVIEW_LIMITS } from "@naru/contracts/workstation-gateway/preview/v1";
import {
  WORKSTATION_GATEWAY_ASSERTION_HEADER,
  WORKSTATION_GATEWAY_CSRF_HEADER,
} from "@naru/contracts/workstation-gateway/v1";
import {
  GatewayAssertionError,
  InMemoryGatewayReplayStore,
  verifyGatewayAssertion,
} from "@naru/gateway-verifier";
import { verifyGatewayPreviewAssertion } from "@naru/gateway-verifier/preview";
import WebSocket, { type RawData, WebSocketServer } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { createTestTlsState } from "../../../packages/tls-material/test/support.js";
import {
  WorkstationGatewayConfigSchema,
  gatewayPreviewCookieName,
  gatewayPreviewListenerTargets,
} from "../src/config.js";
import { WorkstationGateway } from "../src/gateway.js";
import { gatewayVerifierKey } from "../src/keys.js";
import {
  FakeGatewayClock,
  createDirectGatewayTestFixture,
  createGatewayTestFixture,
} from "./support.js";

const PREVIEW_PORT = 9_443;
const OTHER_PREVIEW_PORT = 9_444;
const PREVIEW_ORIGIN = `https://gateway.fixture.invalid:${PREVIEW_PORT}`;
const OTHER_PREVIEW_ORIGIN = `https://gateway.fixture.invalid:${OTHER_PREVIEW_PORT}`;

const running: { close: () => Promise<void> }[] = [];

afterEach(async () => {
  for (const resource of running.splice(0).reverse()) await resource.close();
});

describe("Gateway preview entrance configuration", () => {
  it("accepts preview ports only on an enabled direct private TLS app", () => {
    const { config: loopback } = createGatewayTestFixture();
    expect(
      WorkstationGatewayConfigSchema.safeParse({
        ...loopback,
        appRegistrations: [
          {
            appId: "fixture-app",
            mode: "gateway-managed",
            routePrefix: "/app",
            upstream: { kind: "loopback", origin: "http://127.0.0.1:4174" },
            previewPorts: [PREVIEW_PORT],
          },
        ],
      }).success,
    ).toBe(false);

    const { config: direct } = createDirectGatewayTestFixture();
    const withPorts = (previewPorts: readonly number[], enabled = true): unknown => ({
      ...direct,
      appRegistrations: [
        {
          appId: "fixture-app",
          mode: "gateway-managed",
          routePrefix: "/app",
          upstream: { kind: "loopback", origin: "http://127.0.0.1:4174" },
          enabled,
          previewPorts,
        },
      ],
    });
    expect(WorkstationGatewayConfigSchema.safeParse(withPorts([PREVIEW_PORT])).success).toBe(true);
    expect(WorkstationGatewayConfigSchema.safeParse(withPorts([])).success).toBe(false);
    expect(WorkstationGatewayConfigSchema.safeParse(withPorts([8_443])).success).toBe(false);
    expect(
      WorkstationGatewayConfigSchema.safeParse(withPorts([PREVIEW_PORT, PREVIEW_PORT])).success,
    ).toBe(false);
    // About fifty addresses at once fit in one app; the limit itself does not.
    const ports = (count: number): number[] =>
      Array.from({ length: count }, (_value, index) => 9_500 + index);
    expect(WorkstationGatewayConfigSchema.safeParse(withPorts(ports(50))).success).toBe(true);
    expect(
      WorkstationGatewayConfigSchema.safeParse(
        withPorts(ports(WORKSTATION_GATEWAY_PREVIEW_LIMITS.portsPerApp)),
      ).success,
    ).toBe(true);
    expect(
      WorkstationGatewayConfigSchema.safeParse(
        withPorts(ports(WORKSTATION_GATEWAY_PREVIEW_LIMITS.portsPerApp + 1)),
      ).success,
    ).toBe(false);
    const apps = (counts: readonly number[]): unknown => ({
      ...direct,
      appRegistrations: counts.map((count, app) => ({
        appId: `fixture-app-${app}`,
        mode: "gateway-managed",
        routePrefix: `/app-${app}`,
        upstream: { kind: "loopback", origin: `http://127.0.0.1:${4_174 + app}` },
        previewPorts: Array.from({ length: count }, (_value, index) => 10_000 + app * 100 + index),
      })),
    });
    expect(WorkstationGatewayConfigSchema.safeParse(apps([64, 64])).success).toBe(true);
    expect(WorkstationGatewayConfigSchema.safeParse(apps([64, 64, 1])).success).toBe(false);
    expect(WorkstationGatewayConfigSchema.safeParse(withPorts([PREVIEW_PORT], false)).success).toBe(
      false,
    );
  });

  it("derives preview origins from the canonical hostname and opens none by default", async () => {
    const { config } = createDirectGatewayTestFixture();
    expect(gatewayPreviewListenerTargets(config)).toEqual([]);

    const harness = await startPreviewGateway();
    expect(
      gatewayPreviewListenerTargets(harness.gateway.config).map((target) => target.origin),
    ).toEqual([PREVIEW_ORIGIN, OTHER_PREVIEW_ORIGIN]);
    expect(harness.gateway.previewEntrances).toHaveLength(2);
  });
});

describe("Gateway preview entrance", () => {
  it("mints a ticket only for an authenticated canonical request with CSRF and exact Origin", async () => {
    const harness = await startPreviewGateway();
    const body = JSON.stringify({ origin: PREVIEW_ORIGIN, binding: "binding-a" });
    const ticket = (headers: Record<string, string>, payload = body) =>
      harness.canonical({
        method: "POST",
        path: "/_gateway/preview/tickets",
        headers: { "content-type": "application/json", ...headers },
        body: payload,
      });
    const authenticated = {
      origin: harness.browserOrigin,
      cookie: `${harness.sessionCookieName}=${harness.session.token}`,
      [WORKSTATION_GATEWAY_CSRF_HEADER]: harness.session.csrfToken,
    };

    expect((await ticket({ origin: harness.browserOrigin })).statusCode).toBe(403);
    expect(
      (await ticket({ ...authenticated, [WORKSTATION_GATEWAY_CSRF_HEADER]: "wrong" })).statusCode,
    ).toBe(403);
    expect((await ticket({ ...authenticated, origin: PREVIEW_ORIGIN })).statusCode).toBe(403);
    expect(
      (
        await ticket(
          authenticated,
          JSON.stringify({ origin: "https://gateway.fixture.invalid:9999", binding: "binding-a" }),
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (await ticket(authenticated, JSON.stringify({ origin: PREVIEW_ORIGIN, binding: "no space" })))
        .statusCode,
    ).toBe(400);

    harness.gateway.previewEntrances[0]!.listening = false;
    expect((await ticket(authenticated)).statusCode).toBe(503);
    harness.gateway.previewEntrances[0]!.listening = true;

    const issued = await ticket(authenticated);
    expect(issued.statusCode).toBe(200);
    expect(issued.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(issued.body)).toMatchObject({ version: 1, ok: true });
    expect(harness.gateway.previews.pendingTicketCount).toBe(1);
  });

  it("relays an entered preview under the preview origin and never with Gateway cookies", async () => {
    const harness = await startPreviewGateway();
    const cookie = await harness.enter("binding-a", "/start?from=enter");
    expect(cookie.location).toBe("/start?from=enter");
    expect(cookie.attributes).toEqual(
      expect.arrayContaining(["HttpOnly", "Secure", "SameSite=Strict", "Path=/"]),
    );
    expect(cookie.name).toBe(gatewayPreviewCookieName(harness.sessionCookieName, PREVIEW_PORT));

    const response = await harness.preview({
      path: "/src/main.ts?t=1",
      headers: {
        cookie: [
          cookie.pair,
          `${harness.sessionCookieName}=${harness.session.token}`,
          "app=kept",
        ].join("; "),
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe("preview-upstream");
    expect(response.headers["x-frame-options"]).toBeUndefined();
    // Two policies (the client joins the two header lines): the upstream's own and the Gateway's.
    expect(response.headers["content-security-policy"]).toBe(
      `default-src 'self', frame-ancestors ${harness.browserOrigin}`,
    );
    expect(response.headers["set-cookie"]).toEqual(["app=from-upstream; Path=/"]);

    const seen = harness.upstream.requests.at(-1);
    expect(seen?.url).toBe("/_gateway/preview/src/main.ts?t=1");
    expect(seen?.headers.cookie).toBe("app=kept");
    const assertion = seen?.headers[WORKSTATION_GATEWAY_ASSERTION_HEADER];
    expect(typeof assertion).toBe("string");
    const verifierKey = gatewayVerifierKey(harness.gateway.keys);
    const verifier = {
      expectedIssuer: harness.gateway.config.instanceId,
      expectedAudience: "fixture-app",
      resolveKey: (keyId: string) =>
        keyId === verifierKey.keyId ? verifierKey.publicKeyPem : undefined,
      now: () => Math.floor(harness.clock.nowMs() / 1_000),
    };
    const verifyPreview = (origins: readonly string[]) =>
      verifyGatewayPreviewAssertion(assertion as string, {
        ...verifier,
        expectedOrigins: new Set(origins),
        replayStore: new InMemoryGatewayReplayStore(),
      });
    expect(verifyPreview([PREVIEW_ORIGIN, OTHER_PREVIEW_ORIGIN]).principal).toMatchObject({
      origin: PREVIEW_ORIGIN,
      previewBinding: "binding-a",
      sub: harness.gateway.config.ownerSubject,
    });
    // Only the origin the request came in on, never another preview origin or the canonical one.
    expect(() => verifyPreview([OTHER_PREVIEW_ORIGIN, harness.browserOrigin])).toThrow(
      "Origin does not match",
    );
    // An app that only knows the base contract cannot even read a preview principal, whatever
    // Origin it expects: to its verifier the assertion is malformed.
    for (const expectedOrigin of [harness.browserOrigin, PREVIEW_ORIGIN]) {
      const verifyBase = () =>
        verifyGatewayAssertion(assertion as string, {
          ...verifier,
          expectedOrigin,
          replayStore: new InMemoryGatewayReplayStore(),
        });
      expect(verifyBase).toThrowError(GatewayAssertionError);
      expect(verifyBase).toThrow("malformed");
    }
  });

  it("keeps canonical principals unchanged and strips preview cookies from canonical requests", async () => {
    const harness = await startPreviewGateway();
    const cookie = await harness.enter("binding-a");
    const response = await harness.canonical({
      path: "/app/api",
      headers: {
        cookie: [`${harness.sessionCookieName}=${harness.session.token}`, cookie.pair].join("; "),
      },
    });
    expect(response.statusCode).toBe(200);
    const seen = harness.upstream.requests.at(-1);
    expect(seen?.url).toBe("/api");
    expect(seen?.headers.cookie).toBeUndefined();
    const assertion = seen?.headers[WORKSTATION_GATEWAY_ASSERTION_HEADER] as string;
    const payload = JSON.parse(
      Buffer.from(assertion.split(".")[2] ?? "", "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    expect(payload.origin).toBe(harness.browserOrigin);
    expect("previewBinding" in payload).toBe(false);
  });

  it("refuses every way in other than a fresh ticket for that port", async () => {
    const harness = await startPreviewGateway();
    const sessionCookie = `${harness.sessionCookieName}=${harness.session.token}`;

    // No cookie, and the Gateway session cookie the browser sends to every port.
    expect((await harness.preview({ path: "/" })).statusCode).toBe(401);
    expect(
      (await harness.preview({ path: "/", headers: { cookie: sessionCookie } })).statusCode,
    ).toBe(401);
    const page = await harness.preview({ path: "/", headers: { accept: "text/html" } });
    expect(page.statusCode).toBe(401);
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.headers["content-security-policy"]).toContain(
      `frame-ancestors ${harness.browserOrigin}`,
    );

    // A ticket works once.
    const ticket = await harness.ticket("binding-a");
    expect((await harness.redeem(ticket)).statusCode).toBe(303);
    expect((await harness.redeem(ticket)).statusCode).toBe(401);

    // A ticket is for one port.
    const otherTicket = await harness.ticket("binding-b", OTHER_PREVIEW_ORIGIN);
    expect((await harness.redeem(otherTicket)).statusCode).toBe(401);

    // A ticket expires.
    const stale = await harness.ticket("binding-c");
    harness.clock.value += 31_000;
    expect((await harness.redeem(stale)).statusCode).toBe(401);

    // A preview cookie is for one port.
    const cookie = await harness.enter("binding-d");
    expect(
      (
        await harness.preview({
          path: "/",
          port: OTHER_PREVIEW_PORT,
          headers: { cookie: cookie.pair },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (await harness.preview({ path: "/", headers: { cookie: cookie.pair } })).statusCode,
    ).toBe(200);
    expect(harness.upstream.requests.length).toBeGreaterThan(0);
  });

  it("checks Host, Origin, reserved headers and the entry destination", async () => {
    const harness = await startPreviewGateway();
    const cookie = await harness.enter("binding-a");
    const withCookie = { cookie: cookie.pair };

    expect(
      (await harness.preview({ path: "/", headers: { ...withCookie, host: "other.invalid:9443" } }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await harness.preview({
          path: "/",
          headers: { ...withCookie, host: new URL(harness.browserOrigin).host },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await harness.preview({
          path: "/",
          headers: { ...withCookie, origin: harness.browserOrigin },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await harness.preview({
          path: "/",
          headers: { ...withCookie, "x-forwarded-for": "10.0.0.1" },
        })
      ).statusCode,
    ).toBe(400);

    // No path climbs out of the preview prefix into the app's own routes.
    for (const path of ["/../api/session", "/%2e%2e/api/session", "/a/../../api/session?x=1"]) {
      expect((await harness.preview({ path, headers: withCookie })).statusCode).toBe(200);
      const upstreamUrl = harness.upstream.requests.at(-1)?.url ?? "";
      expect(upstreamUrl.startsWith("/_gateway/preview/api/session"), path).toBe(true);
    }

    // An unsafe request needs the preview Origin, not a CSRF token: the previewed app owns that.
    expect(
      (await harness.preview({ method: "POST", path: "/form", headers: withCookie, body: "a=1" }))
        .statusCode,
    ).toBe(403);
    const posted = await harness.preview({
      method: "POST",
      path: "/form",
      headers: { ...withCookie, origin: PREVIEW_ORIGIN, "content-type": "text/plain" },
      body: "a=1",
    });
    expect(posted.statusCode).toBe(200);
    expect(harness.upstream.requests.at(-1)).toMatchObject({
      method: "POST",
      url: "/_gateway/preview/form",
      body: "a=1",
    });

    for (const destination of [
      "//other.invalid/",
      "https://other.invalid/",
      "/_gateway/login",
      "/a\\b",
    ]) {
      const ticket = await harness.ticket("binding-b");
      expect((await harness.redeem(ticket, destination)).statusCode).toBe(400);
    }
    for (const path of ["/_gateway/login", "/_gateway/session", "/_gateway/apps"]) {
      expect((await harness.preview({ path, headers: withCookie })).statusCode).toBe(404);
    }
    expect((await harness.preview({ path: "/_gateway/healthz" })).statusCode).toBe(200);
  });

  it("ends with the Gateway session that minted the ticket", async () => {
    const harness = await startPreviewGateway();
    const cookie = await harness.enter("binding-a");
    const socket = await harness.previewSocket("/socket", cookie.pair, ["vite-hmr"]);
    const closed = once(socket, "close");

    const logout = await harness.canonical({
      method: "POST",
      path: "/_gateway/logout",
      headers: {
        origin: harness.browserOrigin,
        cookie: `${harness.sessionCookieName}=${harness.session.token}`,
        [WORKSTATION_GATEWAY_CSRF_HEADER]: harness.session.csrfToken,
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(logout.statusCode).toBe(204);
    expect((await closed)[0]).toBe(4003);
    expect(
      (await harness.preview({ path: "/", headers: { cookie: cookie.pair } })).statusCode,
    ).toBe(401);
    expect(harness.gateway.previews.sessionCount).toBe(0);
  });

  it("does not let preview traffic keep an idle Gateway session alive", async () => {
    const harness = await startPreviewGateway();
    const cookie = await harness.enter("binding-a");
    for (let step = 0; step < 3; step += 1) {
      harness.clock.value += 25_000;
      const expected = step < 2 ? 200 : 401;
      expect(
        (await harness.preview({ path: "/", headers: { cookie: cookie.pair } })).statusCode,
      ).toBe(expected);
    }
  });

  it("carries the offered WebSocket subprotocol to the upstream", async () => {
    const harness = await startPreviewGateway();
    const cookie = await harness.enter("binding-a");
    const socket = await harness.previewSocket("/hmr?token=1", cookie.pair, ["vite-hmr"]);
    expect(socket.protocol).toBe("vite-hmr");
    socket.send("ping");
    const [data] = (await once(socket, "message")) as [RawData];
    expect(Buffer.from(data as Buffer).toString("utf8")).toBe("echo:ping");
    expect(harness.upstream.sockets.at(-1)).toMatchObject({
      url: "/_gateway/preview/hmr?token=1",
      protocol: "vite-hmr",
    });
    expect(harness.upstream.sockets.at(-1)?.headers.origin).toBe(PREVIEW_ORIGIN);
    socket.close();

    // No cookie, no upgrade.
    const denied = new WebSocket(`wss://127.0.0.1:${harness.previewPort(PREVIEW_PORT)}/hmr`, {
      rejectUnauthorized: false,
      headers: { host: new URL(PREVIEW_ORIGIN).host, origin: PREVIEW_ORIGIN },
    });
    const status = await new Promise<number>((resolvePromise, reject) => {
      denied.once("error", reject);
      denied.once("unexpected-response", (_request, response) => {
        response.resume();
        resolvePromise(response.statusCode ?? 0);
      });
    });
    expect(status).toBe(401);
  });
});

describe("Gateway canonical entrance beside preview origins", () => {
  it("refuses same-site and cross-site requests that are not document navigations", async () => {
    const harness = await startPreviewGateway();
    const cookie = `${harness.sessionCookieName}=${harness.session.token}`;
    const request = (headers: Record<string, string>) =>
      harness.canonical({ path: "/app/api", headers: { cookie, ...headers } });

    expect((await request({ "sec-fetch-site": "same-origin" })).statusCode).toBe(200);
    expect((await request({ "sec-fetch-site": "none" })).statusCode).toBe(200);
    expect(
      (await request({ "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors" })).statusCode,
    ).toBe(403);
    expect(
      (await request({ "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors" })).statusCode,
    ).toBe(403);
    expect(
      (
        await request({
          "sec-fetch-site": "same-site",
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "iframe",
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await request({
          "sec-fetch-site": "cross-site",
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
        })
      ).statusCode,
    ).toBe(200);
  });

  it("leaves a Gateway without preview ports as it was", async () => {
    const harness = await startPreviewGateway({ previewPorts: undefined });
    const cookie = `${harness.sessionCookieName}=${harness.session.token}`;
    expect(
      (
        await harness.canonical({
          path: "/app/api",
          headers: { cookie, "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await harness.canonical({
          method: "POST",
          path: "/_gateway/preview/tickets",
          headers: {
            origin: harness.browserOrigin,
            cookie,
            [WORKSTATION_GATEWAY_CSRF_HEADER]: harness.session.csrfToken,
            "content-type": "application/json",
          },
          body: JSON.stringify({ origin: PREVIEW_ORIGIN, binding: "binding-a" }),
        })
      ).statusCode,
    ).toBe(404);
    expect(harness.gateway.previewEntrances).toHaveLength(0);
  });
});

describe("Gateway preview listener lifecycle", () => {
  it("keeps the canonical listener when a preview port cannot be bound and retries it", async () => {
    const harness = await startPreviewGateway({ listen: false });
    let attempts = 0;
    const bound: number[] = [];
    Object.assign(harness.gateway.browserListener, {
      listen: () => Promise.resolve(),
      listenPreview: (_server: unknown, port: number) => {
        attempts += 1;
        if (port === PREVIEW_PORT && attempts === 1) return Promise.reject(new Error("in use"));
        bound.push(port);
        return Promise.resolve();
      },
    });

    await harness.gateway.listen();
    expect(bound).toEqual([OTHER_PREVIEW_PORT]);
    expect(harness.gateway.previewEntrances.map((entrance) => entrance.listening)).toEqual([
      false,
      true,
    ]);
    const notReady = await harness.gateway.browser.inject({
      method: "GET",
      url: "/_gateway/readyz",
      headers: { host: new URL(harness.browserOrigin).host },
    });
    expect(notReady.statusCode).toBe(503);
    expect(notReady.json()).toMatchObject({ checks: { preview: false } });

    await expect
      .poll(() => harness.gateway.previewEntrances.every((entrance) => entrance.listening), {
        timeout: 2_000,
      })
      .toBe(true);
    expect(bound).toEqual([OTHER_PREVIEW_PORT, PREVIEW_PORT]);
    const ready = await harness.gateway.browser.inject({
      method: "GET",
      url: "/_gateway/readyz",
      headers: { host: new URL(harness.browserOrigin).host },
    });
    expect(ready.json()).toMatchObject({ checks: { preview: true } });
  });
});

interface CapturedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

interface CapturedSocket {
  readonly url: string;
  readonly protocol: string;
  readonly headers: IncomingHttpHeaders;
}

interface SecureResponse {
  readonly statusCode: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

interface SecureRequest {
  readonly method?: string;
  readonly path: string;
  readonly port?: number;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

async function startPreviewGateway(
  options: {
    readonly previewPorts?: readonly number[] | undefined;
    readonly listen?: boolean;
  } = {},
) {
  const upstream = await createPreviewUpstream();
  running.push(upstream);
  const tls = createTestTlsState("gateway.fixture.invalid");
  const generation = tls.createGeneration("preview-a");
  const previewPorts =
    "previewPorts" in options ? options.previewPorts : [PREVIEW_PORT, OTHER_PREVIEW_PORT];
  const fixture = createDirectGatewayTestFixture({
    tls: {
      approvedRoot: tls.stateDirectory,
      certificateFile: generation.certificateFile,
      privateKeyFile: generation.privateKeyFile,
      reload: "watch-last-known-good",
      materialOwner: "user",
      renewalOwner: "external",
      terminationOwner: "gateway",
    },
    appRegistrations: [
      {
        appId: "fixture-app",
        mode: "gateway-managed",
        routePrefix: "/app",
        upstream: { kind: "loopback", origin: upstream.origin },
        includeCredentialRef: true,
        enabled: true,
        ...(previewPorts === undefined ? {} : { previewPorts: [...previewPorts] }),
      },
    ],
  });
  const clock = new FakeGatewayClock(Date.now());
  const gateway = await WorkstationGateway.create(fixture.config, {
    clock,
    previewListenRetryMs: 50,
    browserListener: {
      directTlsBootstrap: {
        loadInitial: (ingress) => ({
          key: readFileSync(ingress.tls.privateKeyFile),
          cert: readFileSync(ingress.tls.certificateFile),
        }),
      },
    },
  });
  running.push({ close: () => gateway.close() });
  const session = seedSession(gateway);
  const ports = new Map<number, number>();
  let canonicalPort = 0;
  if (options.listen !== false) {
    await gateway.browser.listen({ host: "127.0.0.1", port: 0 });
    canonicalPort = (gateway.browser.server.address() as AddressInfo).port;
    for (const entrance of gateway.previewEntrances) {
      await entrance.server.listen({ host: "127.0.0.1", port: 0 });
      entrance.listening = true;
      ports.set(entrance.target.port, (entrance.server.server.address() as AddressInfo).port);
    }
  }
  const browserOrigin = fixture.config.browserOrigin;
  const sessionCookieName = fixture.config.sessionCookieName;
  const previewPort = (port: number): number => {
    const actual = ports.get(port);
    if (actual === undefined) throw new Error("Preview fixture port is not listening.");
    return actual;
  };
  const canonical = (request: SecureRequest): Promise<SecureResponse> =>
    secureRequest(canonicalPort, new URL(browserOrigin).host, request);
  const preview = (request: SecureRequest): Promise<SecureResponse> => {
    const port = request.port ?? PREVIEW_PORT;
    return secureRequest(previewPort(port), `gateway.fixture.invalid:${port}`, request);
  };
  const ticket = async (binding: string, origin = PREVIEW_ORIGIN): Promise<string> => {
    const response = await canonical({
      method: "POST",
      path: "/_gateway/preview/tickets",
      headers: {
        origin: browserOrigin,
        cookie: `${sessionCookieName}=${session.token}`,
        [WORKSTATION_GATEWAY_CSRF_HEADER]: session.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ origin, binding }),
    });
    if (response.statusCode !== 200) throw new Error("Preview fixture ticket was refused.");
    return (JSON.parse(response.body) as { ticket: string }).ticket;
  };
  const redeem = (value: string, to?: string): Promise<SecureResponse> =>
    preview({
      path: `/_gateway/preview/enter?ticket=${encodeURIComponent(value)}${
        to === undefined ? "" : `&to=${encodeURIComponent(to)}`
      }`,
    });
  const enter = async (binding: string, to?: string) => {
    const response = await redeem(await ticket(binding), to);
    const setCookie = response.headers["set-cookie"]?.[0];
    if (response.statusCode !== 303 || setCookie === undefined) {
      throw new Error("Preview fixture could not enter.");
    }
    const [pair = "", ...attributes] = setCookie.split(";").map((part) => part.trim());
    return {
      pair,
      name: pair.split("=", 1)[0] ?? "",
      attributes,
      location: response.headers.location,
    };
  };
  const previewSocket = async (
    path: string,
    cookie: string,
    protocols: string[],
  ): Promise<WebSocket> => {
    const socket = new WebSocket(`wss://127.0.0.1:${previewPort(PREVIEW_PORT)}${path}`, protocols, {
      rejectUnauthorized: false,
      headers: { host: new URL(PREVIEW_ORIGIN).host, origin: PREVIEW_ORIGIN, cookie },
    });
    await once(socket, "open");
    return socket;
  };
  return {
    gateway,
    clock,
    session,
    upstream,
    browserOrigin,
    sessionCookieName,
    previewPort,
    canonical,
    preview,
    ticket,
    redeem,
    enter,
    previewSocket,
  };
}

function seedSession(gateway: WorkstationGateway) {
  gateway.repository.createCredential({
    credentialRecordId: "credential-record-preview-fixture",
    credentialId: "raw-preview-fixture-credential",
    publicKey: new Uint8Array([1, 2, 3]),
    counter: 0,
    transports: [],
    deviceType: "multiDevice",
    backedUp: true,
    createdAt: gateway.nowMs(),
  });
  return gateway.sessions.create({
    subject: gateway.config.ownerSubject,
    credentialRecordId: "credential-record-preview-fixture",
    credentialId: "raw-preview-fixture-credential",
    authTime: Math.floor(gateway.nowMs() / 1_000),
  });
}

async function createPreviewUpstream(): Promise<{
  readonly server: Server;
  readonly origin: string;
  readonly requests: CapturedRequest[];
  readonly sockets: CapturedSocket[];
  close(): Promise<void>;
}> {
  const requests: CapturedRequest[] = [];
  const sockets: CapturedSocket[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.once("end", () => {
      requests.push({
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      response.writeHead(200, {
        "content-type": "text/plain",
        "x-frame-options": "DENY",
        "content-security-policy": "default-src 'self'",
        "set-cookie": [
          "app=from-upstream; Path=/",
          "__Host-naru_gateway_fixture=forged; Path=/; Secure",
          "__Host-naru_gateway_fixture-pv9443=forged; Path=/; Secure",
        ],
      });
      response.end(request.url?.startsWith("/_gateway/preview") ? "preview-upstream" : "upstream");
    });
  });
  const webSockets = new WebSocketServer({ server });
  webSockets.on("connection", (socket, request) => {
    sockets.push({ url: request.url ?? "", protocol: socket.protocol, headers: request.headers });
    socket.on("message", (data: RawData, binary: boolean) => {
      socket.send(binary ? data : `echo:${Buffer.from(data as Buffer).toString("utf8")}`, {
        binary,
      });
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  return {
    server,
    origin: `http://127.0.0.1:${port}`,
    requests,
    sockets,
    close: () =>
      new Promise<void>((resolvePromise, reject) => {
        for (const client of webSockets.clients) client.terminate();
        webSockets.close();
        server.close((error) => (error ? reject(error) : resolvePromise()));
      }),
  };
}

function secureRequest(port: number, host: string, input: SecureRequest): Promise<SecureResponse> {
  return new Promise((resolvePromise, reject) => {
    const request = httpsRequest(
      {
        hostname: "127.0.0.1",
        port,
        path: input.path,
        method: input.method ?? "GET",
        rejectUnauthorized: false,
        servername: "gateway.fixture.invalid",
        headers: { host, ...input.headers },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.once("end", () => {
          resolvePromise({
            statusCode: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    request.once("error", reject);
    request.end(input.body);
  });
}
