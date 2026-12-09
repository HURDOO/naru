import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  WORKSTATION_GATEWAY_ASSERTION_HEADER,
  type GatewayPrincipalV1,
} from "@naru/contracts/workstation-gateway/v1";
import { OpenPreviewResponseSchema } from "@naru/contracts";
import { OpenPreviewResultSchema } from "@naru/contracts/previews/v1";
import { createGatewayAssertion } from "@naru/gateway-verifier";
import { createGatewayPreviewAssertion } from "@naru/gateway-verifier/preview";
import { WebSocketServer, type RawData } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import {
  PREVIEW_ORIGIN_LIMIT,
  loadConfig,
  parsePreviewOrigins,
  type GatewayManagedConfig,
} from "../src/config.js";
import { NaruRepository } from "../src/database.js";
import { AppError } from "../src/errors.js";
import { ProjectPathPolicy } from "../src/path-policy.js";
import {
  PreviewReplayStore,
  PreviewSlots,
  frameAncestorsRefuse,
  parsePreviewAddress,
} from "../src/preview-relay.js";
import type { NaruSessionFacade } from "../src/session-facade.js";

const ORIGIN = "https://naru.fixture.invalid";
const PREVIEW_A = "https://naru.fixture.invalid:9443";
const PREVIEW_B = "https://naru.fixture.invalid:9444";
const ISSUER = "gateway-fixture";
const AUDIENCE = "naru";
const OWNER = "local-owner";
const KEY_ID = "gateway-test-key";
const NARU_PORT = 4174;

type PrincipalPatch = Partial<GatewayPrincipalV1> & {
  readonly previewBinding?: string | undefined;
};

const closers: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

describe("preview address policy", () => {
  const policy = { ownPort: NARU_PORT, localAddresses: () => ["127.0.0.1", "192.168.20.5"] };

  it("accepts HTTP servers on loopback and on this computer's own addresses", () => {
    expect(parsePreviewAddress("localhost:5173/app?x=1#top", policy)).toEqual({
      target: {
        origin: "http://localhost:5173",
        host: "localhost:5173",
        port: 5173,
        addresses: ["127.0.0.1", "::1"],
      },
      path: "/app?x=1#top",
      url: "http://localhost:5173/app?x=1#top",
    });
    expect(parsePreviewAddress("5173", policy).url).toBe("http://localhost:5173/");
    expect(parsePreviewAddress(" http://127.0.0.1:3000 ", policy).target.addresses).toEqual([
      "127.0.0.1",
    ]);
    expect(parsePreviewAddress("http://[::1]:3000/", policy).target.addresses).toEqual(["::1"]);
    expect(parsePreviewAddress("http://192.168.20.5:8080/", policy).target).toMatchObject({
      host: "192.168.20.5:8080",
      addresses: ["192.168.20.5"],
    });
    expect(parsePreviewAddress("http://0.0.0.0:8080/", policy).target.origin).toBe(
      "http://localhost:8080",
    );
    expect(parsePreviewAddress("http://localhost/", policy).target.port).toBe(80);
  });

  it("refuses anything that is not an HTTP server on this computer", () => {
    for (const address of [
      "https://localhost:5173/",
      "https://example.test/",
      "http://example.test/",
      "http://192.168.20.6:8080/",
      "http://10.0.0.1/",
      "http://user:secret@localhost:5173/",
      "ftp://localhost/",
      "file:///etc/hosts",
      "javascript://localhost/%0aalert(1)",
      `http://localhost:${NARU_PORT}/`,
      `http://127.0.0.1:${NARU_PORT}/api/session`,
      "http://localhost:99999/",
      "http://",
    ]) {
      let failure: unknown;
      try {
        parsePreviewAddress(address, policy);
      } catch (error) {
        failure = error;
      }
      expect(failure, address).toBeInstanceOf(AppError);
      expect((failure as AppError).code, address).toBe("PREVIEW_TARGET_INVALID");
    }
  });
});

describe("preview slots", () => {
  const target = (port: number) =>
    parsePreviewAddress(`localhost:${port}`, {
      ownPort: NARU_PORT,
      localAddresses: () => [],
    }).target;

  it("keeps one server per origin, shares it, and refuses when every slot is leased", () => {
    const now = 1_000_000;
    const slots = new PreviewSlots([PREVIEW_A, PREVIEW_B], () => now, 60_000);
    const first = slots.open(target(3000));
    const again = slots.open(target(3000));
    const second = slots.open(target(3001));
    expect(first.origin).toBe(PREVIEW_A);
    expect(again).toEqual(first);
    expect(second.origin).toBe(PREVIEW_B);
    expect(second.binding).not.toBe(first.binding);
    expect(() => slots.open(target(3002))).toThrowError(
      expect.objectContaining({ code: "PREVIEW_BUSY" }),
    );
    expect(slots.resolve(PREVIEW_A, first.binding)).toMatchObject({ state: "current" });
  });

  it("gives an expired slot to another server under a new binding", () => {
    let now = 1_000_000;
    const slots = new PreviewSlots([PREVIEW_A, PREVIEW_B], () => now, 60_000);
    const first = slots.open(target(3000));
    now += 30_000;
    const second = slots.open(target(3001));
    now += 31_000;
    // The first lease ended; the second is still held.
    const third = slots.open(target(3002));
    expect(third.origin).toBe(first.origin);
    expect(third.binding).not.toBe(first.binding);
    expect(slots.resolve(PREVIEW_A, first.binding)).toEqual({ state: "stale" });
    expect(slots.resolve(PREVIEW_A, third.binding)).toMatchObject({
      state: "current",
      target: { origin: "http://localhost:3002" },
    });
    expect(slots.resolve(PREVIEW_B, second.binding)).toMatchObject({ state: "current" });
    expect(slots.resolve("https://naru.fixture.invalid:9999", third.binding)).toEqual({
      state: "stale",
    });
  });
});

describe("preview framing policy (AP-D085)", () => {
  it("refuses only when a frame-ancestors policy leaves out a page on another origin", () => {
    expect(frameAncestorsRefuse([])).toBe(false);
    expect(frameAncestorsRefuse(["default-src 'self'; script-src 'unsafe-inline'"])).toBe(false);
    expect(frameAncestorsRefuse(["frame-ancestors 'none'"])).toBe(true);
    // 'self' is the preview origin, never the Naru page around it.
    expect(frameAncestorsRefuse(["default-src 'self'; frame-ancestors 'self'"])).toBe(true);
    expect(frameAncestorsRefuse(["frame-ancestors https://app.example.test"])).toBe(true);
    expect(frameAncestorsRefuse(["frame-ancestors"])).toBe(true);
    expect(frameAncestorsRefuse(["frame-ancestors *"])).toBe(false);
    expect(frameAncestorsRefuse(["FRAME-ANCESTORS 'self' HTTPS:"])).toBe(false);
    expect(frameAncestorsRefuse(["frame-ancestors https://*"])).toBe(false);
    // Every policy must allow it, whether in one header or several.
    expect(frameAncestorsRefuse(["frame-ancestors *, frame-ancestors 'none'"])).toBe(true);
    expect(frameAncestorsRefuse(["frame-ancestors *", "frame-ancestors 'self'"])).toBe(true);
  });
});

describe("preview replay store", () => {
  it("refuses a replay and a full store, and forgets expired claims", () => {
    const store = new PreviewReplayStore(2);
    expect(store.claim("a", 110, 100)).toBe("accepted");
    expect(store.claim("a", 110, 100)).toBe("replayed");
    expect(store.claim("b", 110, 100)).toBe("accepted");
    expect(store.claim("c", 110, 100)).toBe("capacity-exceeded");
    expect(store.claim("c", 120, 111)).toBe("accepted");
  });
});

describe("preview configuration", () => {
  it("accepts preview origins only on other ports of the gateway-managed hostname", async () => {
    const fixture = await createFixture();
    const origins = (count: number): string =>
      Array.from(
        { length: count },
        (_value, index) => `https://naru.fixture.invalid:${9_500 + index}`,
      ).join(",");
    expect(parsePreviewOrigins(undefined, ORIGIN)).toEqual([]);
    expect(parsePreviewOrigins(` ${PREVIEW_A}, ${PREVIEW_B} `, ORIGIN)).toEqual([
      PREVIEW_A,
      PREVIEW_B,
    ]);
    for (const preview of [
      ORIGIN,
      "https://other.fixture.invalid:9443",
      "http://naru.fixture.invalid:9443",
      "https://naru.fixture.invalid:9443/path",
      `${PREVIEW_A},${PREVIEW_A}`,
      origins(PREVIEW_ORIGIN_LIMIT + 1),
    ]) {
      expect(() => parsePreviewOrigins(preview, ORIGIN), preview).toThrow("NARU_PREVIEW_ORIGINS");
    }
    // Room for about fifty addresses at once.
    expect(parsePreviewOrigins(origins(50), ORIGIN)).toHaveLength(50);
    expect(parsePreviewOrigins(origins(PREVIEW_ORIGIN_LIMIT), ORIGIN)).toHaveLength(
      PREVIEW_ORIGIN_LIMIT,
    );
    expect(() =>
      loadConfig({
        NODE_ENV: "test",
        NARU_AUTH_MODE: "app-managed",
        NARU_HOST: "127.0.0.1",
        NARU_ALLOWED_ORIGINS: "http://127.0.0.1:4174",
        NARU_PROJECT_ROOTS: fixture.projectRoot,
        NARU_PREVIEW_ORIGINS: PREVIEW_A,
      }),
    ).toThrow("NARU_PREVIEW_ORIGINS requires NARU_AUTH_MODE=gateway-managed.");
  });
});

describe("preview relay", () => {
  it("reports the capability and refuses to open without preview origins", async () => {
    const without = await createFixture({ previewOrigins: [] });
    const session = await without.app.inject({
      method: "GET",
      url: "/api/session",
      headers: { [WORKSTATION_GATEWAY_ASSERTION_HEADER]: without.assertion() },
    });
    expect(session.json()).toEqual({
      authenticated: true,
      authMode: "gateway-managed",
      projectRoots: [without.projectRoot],
      capabilities: { terminalRestore: "staged-v1" },
    });
    const refused = await without.open("http://localhost:5173/");
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: "PREVIEW_UNAVAILABLE" });
    const relayed = await without.app.inject({
      method: "GET",
      url: "/_gateway/preview/",
      headers: {
        [WORKSTATION_GATEWAY_ASSERTION_HEADER]: without.assertion({
          origin: PREVIEW_A,
          previewBinding: "binding",
        }),
      },
    });
    expect(relayed.statusCode).not.toBe(200);

    const fixture = await createFixture();
    const available = await fixture.app.inject({
      method: "GET",
      url: "/api/session",
      headers: { [WORKSTATION_GATEWAY_ASSERTION_HEADER]: fixture.assertion() },
    });
    expect(available.json()).toMatchObject({ capabilities: { browserPreview: true } });
    // The list of preview origins is for pages; an API answer does not carry it.
    expect(available.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(available.headers["content-security-policy"]).not.toContain("frame-src");
  });

  it("lets the page frame its preview origins when it is fresh and when it is revalidated", async () => {
    const fixture = await createFixture({ web: true });
    const page = (headers: Record<string, string> = {}) =>
      fixture.app.inject({
        method: "GET",
        url: "/",
        headers: { [WORKSTATION_GATEWAY_ASSERTION_HEADER]: fixture.assertion(), ...headers },
      });
    const framePolicy = `frame-src ${PREVIEW_A} ${PREVIEW_B}`;

    const fresh = await page();
    expect(fresh.statusCode).toBe(200);
    expect(fresh.headers["content-security-policy"]).toContain(framePolicy);

    // A browser that kept the page asks whether it changed. It takes the headers of the answer,
    // so an answer without the frame policy would stop every preview until a forced reload.
    const revalidated = await page({
      "if-none-match": String(fresh.headers.etag),
      "if-modified-since": String(fresh.headers["last-modified"]),
    });
    expect(revalidated.statusCode).toBe(304);
    expect(revalidated.headers["content-security-policy"]).toBe(
      fresh.headers["content-security-policy"],
    );

    // The service worker keeps this copy and answers navigations with it.
    const shell = await fixture.app.inject({
      method: "GET",
      url: "/index.html",
      headers: { [WORKSTATION_GATEWAY_ASSERTION_HEADER]: fixture.assertion() },
    });
    expect(shell.statusCode).toBe(200);
    expect(shell.headers["content-security-policy"]).toContain(framePolicy);
  });

  it("opens only with the canonical principal and Origin, and only for a local server", async () => {
    const fixture = await createFixture();
    const body = { url: "http://localhost:5173/" };
    const post = (headers: Record<string, string>) =>
      fixture.app.inject({ method: "POST", url: "/api/previews", headers, payload: body });

    expect((await post({ origin: ORIGIN })).statusCode).toBe(401);
    expect(
      (await post({ [WORKSTATION_GATEWAY_ASSERTION_HEADER]: fixture.assertion() })).statusCode,
    ).toBe(403);
    expect(
      (
        await post({
          origin: ORIGIN,
          [WORKSTATION_GATEWAY_ASSERTION_HEADER]: fixture.assertion({
            origin: PREVIEW_A,
            previewBinding: "binding",
          }),
        })
      ).statusCode,
    ).toBe(401);
    const external = await fixture.open("https://example.test/");
    expect(external.statusCode).toBe(400);
    expect(external.json()).toMatchObject({ code: "PREVIEW_TARGET_INVALID" });
    expect((await fixture.open(`http://localhost:${NARU_PORT}/`)).statusCode).toBe(400);

    const opened = await fixture.open("localhost:5173/start?x=1");
    expect(opened.statusCode).toBe(200);
    expect(OpenPreviewResponseSchema.parse(opened.json())).toMatchObject({
      origin: PREVIEW_A,
      path: "/start?x=1",
      url: "http://localhost:5173/start?x=1",
      leaseSeconds: 120,
    });
  });

  it("relays HTTP as the server's own address and never forwards Gateway identity", async () => {
    const fixture = await createFixture();
    const server = await createDevServer();
    const opened = OpenPreviewResponseSchema.parse(
      (await fixture.open(`http://127.0.0.1:${server.port}/`)).json(),
    );
    const preview = (patch: PrincipalPatch = {}) => ({
      [WORKSTATION_GATEWAY_ASSERTION_HEADER]: fixture.assertion({
        origin: opened.origin,
        previewBinding: opened.binding,
        ...patch,
      }),
    });

    const page = await fixture.app.inject({
      method: "GET",
      url: "/_gateway/preview/src/main.ts?t=1",
      headers: {
        ...preview(),
        accept: "text/html",
        cookie: "app=1",
        referer: `${opened.origin}/index.html`,
      },
    });
    expect(page.statusCode).toBe(200);
    expect(page.body).toBe("dev:/src/main.ts?t=1");
    // The previewed server's own headers pass; Naru's page policies are not added to them.
    expect(page.headers["content-security-policy"]).toBe("script-src 'unsafe-inline' 'self'");
    expect(page.headers["x-frame-options"]).toBeUndefined();
    expect(page.headers["strict-transport-security"]).toBeUndefined();
    expect(page.headers["set-cookie"]).toEqual(["sid=abc; Path=/; HttpOnly"]);
    const seen = server.requests.at(-1);
    expect(seen?.headers.host).toBe(`127.0.0.1:${server.port}`);
    expect(seen?.headers.cookie).toBe("app=1");
    expect(seen?.headers.referer).toBe(`http://127.0.0.1:${server.port}/index.html`);
    expect(seen?.headers[WORKSTATION_GATEWAY_ASSERTION_HEADER]).toBeUndefined();

    const posted = await fixture.app.inject({
      method: "POST",
      url: "/_gateway/preview/submit",
      headers: { ...preview(), origin: opened.origin, "content-type": "application/json" },
      payload: '{"a":1}',
    });
    expect(posted.statusCode).toBe(200);
    expect(server.requests.at(-1)).toMatchObject({
      method: "POST",
      url: "/submit",
      body: '{"a":1}',
    });
    expect(server.requests.at(-1)?.headers.origin).toBe(`http://127.0.0.1:${server.port}`);

    const redirected = await fixture.app.inject({
      method: "GET",
      url: "/_gateway/preview/redirect",
      headers: preview(),
    });
    expect(redirected.statusCode).toBe(302);
    expect(redirected.headers.location).toBe("/login?next=1");

    // The canonical principal is not a preview principal, and the reverse.
    const canonical = await fixture.app.inject({
      method: "GET",
      url: "/_gateway/preview/",
      headers: { [WORKSTATION_GATEWAY_ASSERTION_HEADER]: fixture.assertion() },
    });
    expect(canonical.statusCode).toBe(401);
    const api = await fixture.app.inject({
      method: "GET",
      url: "/api/session",
      headers: preview(),
    });
    expect(api.statusCode).toBe(401);
    // The last one is a base principal that names the preview origin: not a preview principal.
    for (const patch of [
      { origin: "https://naru.fixture.invalid:9999" },
      { origin: ORIGIN },
      { sub: "other-owner" },
      { aud: "other-app" },
      { previewBinding: undefined },
    ] as PrincipalPatch[]) {
      const refused = await fixture.app.inject({
        method: "GET",
        url: "/_gateway/preview/",
        headers: preview(patch),
      });
      expect(refused.statusCode).toBe(401);
    }
  });

  it("reaches a localhost server that listens only on IPv6, over HTTP and WebSocket", async () => {
    const fixture = await createFixture();
    // What a development server does when `localhost` resolves to ::1 first.
    const server = await createDevServer("::1");
    const opened = OpenPreviewResponseSchema.parse(
      (await fixture.open(`localhost:${server.port}`)).json(),
    );
    const preview = () => ({
      [WORKSTATION_GATEWAY_ASSERTION_HEADER]: fixture.assertion({
        origin: opened.origin,
        previewBinding: opened.binding,
      }),
    });
    for (let request = 0; request < 2; request += 1) {
      const page = await fixture.app.inject({
        method: "GET",
        url: "/_gateway/preview/",
        headers: preview(),
      });
      expect(page.statusCode).toBe(200);
    }
    expect(server.requests.at(-1)?.headers.host).toBe(`localhost:${server.port}`);

    const socket = await fixture.app.injectWS("/_gateway/preview/hmr", {
      headers: { origin: opened.origin, ...preview() },
    });
    closers.push(() => Promise.resolve(socket.terminate()));
    socket.send("ping");
    const [data] = (await once(socket, "message")) as [RawData];
    expect(Buffer.from(data as Buffer).toString("utf8")).toBe("echo:ping");
    expect(server.sockets.at(-1)?.headers.origin).toBe(`http://localhost:${server.port}`);
  });

  it("refuses a stale binding and explains a server that does not answer", async () => {
    const fixture = await createFixture({ previewOrigins: [PREVIEW_A] });
    const server = await createDevServer();
    const opened = OpenPreviewResponseSchema.parse(
      (await fixture.open(`http://127.0.0.1:${server.port}/`)).json(),
    );
    // Opening looked at the page once, for whether it refuses frames (AP-D085).
    const seen = server.requests.length;
    const relay = (binding: string, accept = "text/html") =>
      fixture.app.inject({
        method: "GET",
        url: "/_gateway/preview/",
        headers: {
          accept,
          [WORKSTATION_GATEWAY_ASSERTION_HEADER]: fixture.assertion({
            origin: opened.origin,
            previewBinding: binding,
          }),
        },
      });

    const stale = await relay("another-binding");
    expect(stale.statusCode).toBe(409);
    expect(stale.headers["content-type"]).toContain("text/html");
    expect(stale.headers["x-frame-options"]).toBeUndefined();
    expect(stale.headers["content-security-policy"]).not.toContain("frame-ancestors");
    expect((await relay("another-binding", "*/*")).headers["content-type"]).toContain("text/plain");
    expect(server.requests).toHaveLength(seen);

    await server.close();
    const down = await relay(opened.binding);
    expect(down.statusCode).toBe(502);
    expect(down.body).toContain(`127.0.0.1:${server.port}`);
  });

  it("says when the server keeps itself out of every frame, after one look (AP-D085)", async () => {
    // One slot per address opened here.
    const fixture = await createFixture({
      previewOrigins: [9443, 9444, 9445, 9446].map(
        (port) => `https://naru.fixture.invalid:${port}`,
      ),
    });
    const serve = async (headers: Record<string, string>) => {
      const seen: string[] = [];
      const server = createServer((request, response) => {
        seen.push(request.url ?? "");
        response.writeHead(200, { "content-type": "text/html", ...headers });
        response.end("<!doctype html><p>page</p>");
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      closers.push(
        () =>
          new Promise<void>((resolvePromise) => {
            server.closeAllConnections();
            server.close(() => resolvePromise());
          }),
      );
      return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
    };
    const framing = async (url: string) =>
      OpenPreviewResultSchema.parse((await fixture.open(url)).json()).framing;

    // The transfer app: its own policy refuses every ancestor.
    const closed = await serve({
      "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
      "x-frame-options": "DENY",
    });
    expect(await framing(`${closed.url}/app?x=1#top`)).toBe("refused");
    // One look at the page itself, without its fragment.
    expect(closed.seen).toEqual(["/app?x=1"]);

    // The Gateway drops X-Frame-Options from previews, so that alone refuses nothing.
    expect(await framing((await serve({ "x-frame-options": "SAMEORIGIN" })).url)).toBeUndefined();
    expect(
      await framing((await serve({ "content-security-policy": "frame-ancestors https:" })).url),
    ).toBeUndefined();
    // Nothing answers: the frame shows what happens, as before.
    expect(await framing("http://127.0.0.1:9/")).toBeUndefined();
  });

  it("relays a WebSocket with its subprotocol and the server's own Origin", async () => {
    const fixture = await createFixture();
    const server = await createDevServer();
    const opened = OpenPreviewResponseSchema.parse(
      (await fixture.open(`http://127.0.0.1:${server.port}/`)).json(),
    );
    const socket = await fixture.app.injectWS("/_gateway/preview/hmr?token=1", {
      headers: {
        origin: opened.origin,
        "sec-websocket-protocol": "vite-hmr",
        [WORKSTATION_GATEWAY_ASSERTION_HEADER]: fixture.assertion({
          origin: opened.origin,
          previewBinding: opened.binding,
        }),
      },
    });
    closers.push(() => Promise.resolve(socket.terminate()));
    socket.send("ping");
    const [data] = (await once(socket, "message")) as [RawData];
    expect(Buffer.from(data as Buffer).toString("utf8")).toBe("echo:ping");
    expect(server.sockets.at(-1)).toMatchObject({ url: "/hmr?token=1", protocol: "vite-hmr" });
    expect(server.sockets.at(-1)?.headers.origin).toBe(`http://127.0.0.1:${server.port}`);
    expect(server.sockets.at(-1)?.headers[WORKSTATION_GATEWAY_ASSERTION_HEADER]).toBeUndefined();

    const stale = await fixture.app.injectWS("/_gateway/preview/hmr", {
      headers: {
        origin: opened.origin,
        [WORKSTATION_GATEWAY_ASSERTION_HEADER]: fixture.assertion({
          origin: opened.origin,
          previewBinding: "another-binding",
        }),
      },
    });
    const [code] = (await once(stale, "close")) as [number];
    expect(code).toBe(1008);
  });
});

describe("browser Pane storage", () => {
  it("creates a browser Pane with its address and stores only the address afterwards", async () => {
    const fixture = await createFixture();
    const projectPath = join(fixture.projectRoot, "preview");
    await mkdir(projectPath);
    const project = fixture.repository.createProject(projectPath, "preview");
    const workspace = fixture.repository.getWorkspace(project.id);
    const created = fixture.repository.createPane(project.id, {
      kind: "browser",
      url: "http://localhost:5173/",
      workspaceVersion: workspace.version,
      targetPaneId: workspace.activePaneId,
      direction: "horizontal",
    });
    expect(created).toMatchObject({
      kind: "browser",
      title: "Browser",
      launchProfile: "browser-preview",
      status: "ready",
      viewState: { browserUrl: "http://localhost:5173/" },
    });
    expect(
      fixture.repository.updatePaneViewState(created.id, { browserUrl: "localhost:3000" }).viewState
        .browserUrl,
    ).toBe("localhost:3000");
    // The same change as the page sends it, through the request schema and its defaults.
    const patched = await fixture.app.inject({
      method: "PATCH",
      url: `/api/panes/${created.id}/view-state`,
      headers: { origin: ORIGIN, [WORKSTATION_GATEWAY_ASSERTION_HEADER]: fixture.assertion() },
      payload: { browserUrl: "localhost:3001" },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ viewState: { browserUrl: "localhost:3001" } });
    expect(() =>
      fixture.repository.updatePaneViewState(created.id, { navigationOpen: false }),
    ).toThrowError(expect.objectContaining({ code: "REQUEST_INVALID" }));
    const terminal = fixture.repository
      .getWorkspace(project.id)
      .panes.find((pane) => pane.kind === "terminal");
    expect(() =>
      fixture.repository.updatePaneViewState(terminal?.id ?? "", { browserUrl: "localhost:3000" }),
    ).toThrowError(expect.objectContaining({ code: "REQUEST_INVALID" }));
  });
});

interface CapturedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

async function createDevServer(host = "127.0.0.1"): Promise<{
  readonly port: number;
  readonly requests: CapturedRequest[];
  readonly sockets: { url: string; protocol: string; headers: IncomingHttpHeaders }[];
  close(): Promise<void>;
}> {
  const requests: CapturedRequest[] = [];
  const sockets: { url: string; protocol: string; headers: IncomingHttpHeaders }[] = [];
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.once("end", () => {
      requests.push({
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      if (request.url === "/redirect") {
        response.writeHead(302, { location: `http://${request.headers.host}/login?next=1` });
        response.end();
        return;
      }
      response.writeHead(200, {
        "content-type": "text/plain",
        "content-security-policy": "script-src 'unsafe-inline' 'self'",
        "strict-transport-security": "max-age=0",
        "set-cookie": "sid=abc; Path=/; Domain=localhost; HttpOnly",
      });
      response.end(`dev:${request.url}`);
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
  server.listen(0, host);
  await once(server, "listening");
  let closed = false;
  const close = (): Promise<void> =>
    new Promise<void>((resolvePromise) => {
      if (closed) return resolvePromise();
      closed = true;
      for (const client of webSockets.clients) client.terminate();
      webSockets.close();
      server.closeAllConnections();
      server.close(() => resolvePromise());
    });
  closers.push(close);
  return { port: (server.address() as AddressInfo).port, requests, sockets, close };
}

async function createFixture(
  options: { readonly previewOrigins?: readonly string[]; readonly web?: boolean } = {},
) {
  const base = await mkdtemp(join(tmpdir(), "naru-preview-relay-"));
  const root = join(base, "coding");
  await mkdir(root, { recursive: true });
  const webDist = join(base, "web");
  if (options.web === true) {
    await mkdir(webDist);
    await writeFile(
      join(webDist, "index.html"),
      "<!doctype html><title>fixture</title><p>page</p>\n",
    );
  }
  const projectRoot = await realpath(root);
  const keys = generateKeyPairSync("ed25519");
  const config: GatewayManagedConfig = {
    authMode: "gateway-managed",
    environment: "test",
    host: "127.0.0.1",
    port: NARU_PORT,
    allowedOrigins: new Set([ORIGIN]),
    projectRoots: [projectRoot],
    dataDir: base,
    secureCookie: false,
    appBasePath: "/",
    ...(options.web === true ? { webDist } : {}),
    previewOrigins: options.previewOrigins ?? [PREVIEW_A, PREVIEW_B],
    gatewayAuth: {
      issuer: ISSUER,
      audience: AUDIENCE,
      ownerSubject: OWNER,
      origin: ORIGIN,
      verifierKeysFile: join(base, "verifier-keys.json"),
      verifierKeys: new Map([[KEY_ID, keys.publicKey]]),
    },
    sessionRuntime: {
      owner: "durable-host",
      socketPath: join(base, "host.sock"),
      credentialFile: join(base, "host.credential"),
      appId: AUDIENCE,
      subject: OWNER,
      callerTtlMs: 60_000,
      idempotencyTtlMs: 600_000,
      profileIds: ["shell", "codex-main", "codex-quick"],
      roots: [{ rootId: "coding", path: projectRoot }],
    },
  };
  const repository = new NaruRepository(":memory:", { sessionOwner: "durable-host" });
  const app = await buildApp(config, {
    repository,
    pathPolicy: await ProjectPathPolicy.create([projectRoot]),
    supervisor: new FakeSessionFacade(),
    previewLocalAddresses: () => ["127.0.0.1"],
  });
  await app.ready();
  closers.push(() => app.close());
  // With a binding it is a preview principal, signed the way the preview entrance signs; without
  // one it is the base principal of the canonical entrance.
  const assertion = (patch: PrincipalPatch = {}): string => {
    const now = Math.floor(Date.now() / 1_000);
    const { previewBinding, ...rest } = patch;
    const principal: GatewayPrincipalV1 = {
      version: 1,
      iss: ISSUER,
      aud: AUDIENCE,
      sub: OWNER,
      authTime: now - 10,
      methods: ["passkey"],
      userVerified: true,
      origin: ORIGIN,
      ingressProfile: "fixture-ingress",
      issuedAt: now,
      expiresAt: now + 60,
      assertionId: randomUUID(),
      ...rest,
    };
    return previewBinding === undefined
      ? createGatewayAssertion(principal, KEY_ID, keys.privateKey)
      : createGatewayPreviewAssertion({ ...principal, previewBinding }, KEY_ID, keys.privateKey);
  };
  const open = (url: string) =>
    app.inject({
      method: "POST",
      url: "/api/previews",
      headers: { origin: ORIGIN, [WORKSTATION_GATEWAY_ASSERTION_HEADER]: assertion() },
      payload: { url },
    });
  return { app, repository, projectRoot, assertion, open };
}

class FakeSessionFacade implements NaruSessionFacade {
  readiness(): boolean {
    return true;
  }
  count(): number {
    return 0;
  }
  isRunning(): boolean {
    return false;
  }
  onActivity(): () => void {
    return () => undefined;
  }
  onCodexIdentity(): () => void {
    return () => undefined;
  }
  acknowledgeCompleted(): void {}
  start(): void {}
  attach(): Promise<() => void> {
    return Promise.resolve(() => undefined);
  }
  write(): void {}
  resize(): void {}
  updateViewport(): void {}
  setControlDesired(): void {}
  preemptControl(): void {}
  approveControl(): void {}
  rejectControl(): void {}
  releaseControl(): void {}
  restart(): void {}
  startNewCodex(): void {}
  startNewClaude(): void {}
  startNewAntigravity(): void {}
  stop(): void {}
  remove(): void {}
  async shutdown(): Promise<void> {}
}
