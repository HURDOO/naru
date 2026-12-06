import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { GatewayAdminServer } from "./admin-server.js";
import { GatewayAppRegistry } from "./app-registry.js";
import { GatewayAssertionIssuer } from "./assertion-issuer.js";
import { buildGatewayBrowserServer } from "./browser-server.js";
import {
  gatewayPreviewListenerTargets,
  type GatewayPreviewListenerTarget,
  type WorkstationGatewayConfig,
} from "./config.js";
import { GatewayAuthenticationRateLimiter } from "./browser-security.js";
import { GatewayRepository } from "./database.js";
import { gatewayVerifierKey, loadOrCreateGatewayKeys, type GatewayKeys } from "./keys.js";
import {
  createGatewayBrowserListener,
  type GatewayBrowserListenerAdapter,
  type GatewayBrowserListenerDependencies,
} from "./listeners/index.js";
import type { GatewayLogger } from "./logging.js";
import { silentGatewayLogger } from "./logging.js";
import { GatewayPasskeyManager, type WebAuthnOperations } from "./passkeys.js";
import { GatewayPreviewStore } from "./preview.js";
import { buildGatewayPreviewServer } from "./preview-server.js";
import type { GatewayReadiness } from "./readiness.js";
import { GatewaySessionStore, SystemGatewayClock, type GatewayClock } from "./sessions.js";
import { GatewayWebSocketRegistry } from "./websocket-registry.js";

export interface WorkstationGatewayDependencies {
  readonly clock?: GatewayClock;
  readonly logger?: GatewayLogger;
  readonly webauthn?: WebAuthnOperations;
  readonly browserListener?: GatewayBrowserListenerDependencies;
  readonly authenticationRateLimiter?: GatewayAuthenticationRateLimiter;
  /** How long to wait before binding a preview port again after it failed. */
  readonly previewListenRetryMs?: number;
}

/** One preview listener of this Gateway (PI-D021). */
export interface GatewayPreviewEntrance {
  readonly target: GatewayPreviewListenerTarget;
  readonly server: FastifyInstance;
  listening: boolean;
}

const PREVIEW_LISTEN_RETRY_MS = 15_000;

export class WorkstationGateway {
  readonly repository: GatewayRepository;
  readonly keys: GatewayKeys;
  readonly registry: GatewayAppRegistry;
  readonly sessions: GatewaySessionStore;
  readonly passkeys: GatewayPasskeyManager;
  readonly issuer: GatewayAssertionIssuer;
  readonly sockets: GatewayWebSocketRegistry;
  readonly browser: FastifyInstance;
  readonly browserListener: GatewayBrowserListenerAdapter;
  readonly admin: GatewayAdminServer;
  readonly previews: GatewayPreviewStore;
  readonly previewEntrances: readonly GatewayPreviewEntrance[];
  readonly #clock: GatewayClock;
  readonly #logger: GatewayLogger;
  readonly #previewListenRetryMs: number;
  readonly #previewRetryTimers = new Set<NodeJS.Timeout>();
  #closed = false;

  private constructor(
    readonly config: WorkstationGatewayConfig,
    browser: FastifyInstance,
    browserListener: GatewayBrowserListenerAdapter,
    components: {
      repository: GatewayRepository;
      keys: GatewayKeys;
      registry: GatewayAppRegistry;
      sessions: GatewaySessionStore;
      passkeys: GatewayPasskeyManager;
      issuer: GatewayAssertionIssuer;
      sockets: GatewayWebSocketRegistry;
      admin: GatewayAdminServer;
      clock: GatewayClock;
      logger: GatewayLogger;
      previews: GatewayPreviewStore;
      previewEntrances: readonly GatewayPreviewEntrance[];
      previewListenRetryMs: number;
    },
  ) {
    this.previews = components.previews;
    this.previewEntrances = components.previewEntrances;
    this.#previewListenRetryMs = components.previewListenRetryMs;
    this.repository = components.repository;
    this.keys = components.keys;
    this.registry = components.registry;
    this.sessions = components.sessions;
    this.passkeys = components.passkeys;
    this.issuer = components.issuer;
    this.sockets = components.sockets;
    this.admin = components.admin;
    this.browser = browser;
    this.browserListener = browserListener;
    this.#clock = components.clock;
    this.#logger = components.logger;
  }

  static async create(
    config: WorkstationGatewayConfig,
    dependencies: WorkstationGatewayDependencies = {},
  ): Promise<WorkstationGateway> {
    const clock = dependencies.clock ?? new SystemGatewayClock();
    const logger = dependencies.logger ?? silentGatewayLogger;
    const authenticationRateLimiter =
      dependencies.authenticationRateLimiter ?? new GatewayAuthenticationRateLimiter();
    const browserListener = createGatewayBrowserListener(config, {
      logger,
      now: () => clock.nowMs(),
      ...dependencies.browserListener,
    });
    const keys = loadOrCreateGatewayKeys(config.dataDirectory);
    const repository = new GatewayRepository(join(config.dataDirectory, "gateway.sqlite"));
    const registry = new GatewayAppRegistry(config.appRegistrations);
    const sessions = new GatewaySessionStore(repository, keys.sessionDigestKey, config, clock);
    const passkeys = new GatewayPasskeyManager(
      repository,
      sessions,
      keys.bootstrapDigestKey,
      keys.ceremonyDigestKey,
      config,
      dependencies.webauthn,
      clock,
      logger,
    );
    const issuer = new GatewayAssertionIssuer(config, keys, clock);
    const sockets = new GatewayWebSocketRegistry(() => clock.nowMs());
    const previews = new GatewayPreviewStore(keys.sessionDigestKey, clock);
    const previewTargets = gatewayPreviewListenerTargets(config);
    const previewEntrances: GatewayPreviewEntrance[] = [];
    const readiness = (): GatewayReadiness => {
      const storage = repository.ping();
      const tlsMaterial = browserListener.tlsStatus?.();
      const checks = {
        storage,
        auth: storage,
        registry: storage,
        ...(tlsMaterial === undefined ? {} : { tls: tlsMaterial.status === "ok" }),
        ...(previewTargets.length === 0
          ? {}
          : {
              preview:
                previewEntrances.length === previewTargets.length &&
                previewEntrances.every((entrance) => entrance.listening),
            }),
      };
      return {
        ready: Object.values(checks).every(Boolean),
        checks,
        ...(tlsMaterial === undefined ? {} : { tlsMaterial }),
      };
    };
    let browser: FastifyInstance;
    try {
      browser = await buildGatewayBrowserServer({
        config,
        registry,
        sessions,
        passkeys,
        issuer,
        sockets,
        logger,
        readiness,
        authenticationRateLimiter,
        nowMs: () => clock.nowMs(),
        ...(browserListener.httpsOptions === undefined
          ? {}
          : { httpsOptions: browserListener.httpsOptions }),
        ...(previewTargets.length === 0
          ? {}
          : {
              preview: {
                store: previews,
                targets: previewTargets,
                listening: (origin: string) =>
                  previewEntrances.some(
                    (entrance) => entrance.target.origin === origin && entrance.listening,
                  ),
              },
            }),
      });
      for (const target of previewTargets) {
        if (browserListener.httpsOptions === undefined) {
          throw new Error("Gateway preview listeners require direct private TLS ingress.");
        }
        previewEntrances.push({
          target,
          listening: false,
          server: await buildGatewayPreviewServer({
            config,
            target,
            registry,
            sessions,
            previews,
            issuer,
            sockets,
            logger,
            httpsOptions: browserListener.httpsOptions,
          }),
        });
      }
    } catch (error) {
      repository.close();
      throw error;
    }
    const admin = new GatewayAdminServer({
      config,
      registry,
      passkeys,
      sessions,
      verifierKey: gatewayVerifierKey(keys),
      readiness,
      onSessionsRevoked: (sessionIds) => {
        for (const sessionId of sessionIds) {
          sockets.closeSession(sessionId);
          previews.revokeSession(sessionId);
        }
      },
    });
    return new WorkstationGateway(config, browser, browserListener, {
      repository,
      keys,
      registry,
      sessions,
      passkeys,
      issuer,
      sockets,
      admin,
      clock,
      logger,
      previews,
      previewEntrances,
      previewListenRetryMs: dependencies.previewListenRetryMs ?? PREVIEW_LISTEN_RETRY_MS,
    });
  }

  async listen(): Promise<void> {
    this.#assertOpen();
    await this.admin.listen();
    try {
      await this.browserListener.listen(this.browser);
    } catch (error) {
      this.browserListener.close?.();
      await this.admin.close();
      throw error;
    }
    for (const entrance of this.previewEntrances) await this.#listenPreview(entrance);
    this.#logger.write({ level: "info", event: "gateway.started" });
  }

  /**
   * A preview port that cannot be bound never takes the canonical listener down with it: the
   * Gateway keeps serving, reports not ready, and tries the port again.
   */
  async #listenPreview(entrance: GatewayPreviewEntrance): Promise<void> {
    if (this.#closed || entrance.listening) return;
    try {
      if (this.browserListener.listenPreview === undefined) {
        throw new Error("Gateway browser listener cannot open preview entrances.");
      }
      await this.browserListener.listenPreview(entrance.server, entrance.target.port);
      entrance.listening = true;
      this.#logger.write({
        level: "info",
        event: "preview.listener-started",
        appId: entrance.target.app.appId,
      });
    } catch {
      this.#logger.write({
        level: "warn",
        event: "preview.listener-failed",
        appId: entrance.target.app.appId,
        code: "LISTEN_FAILED",
      });
      const timer = setTimeout(() => {
        this.#previewRetryTimers.delete(timer);
        void this.#listenPreview(entrance);
      }, this.#previewListenRetryMs);
      timer.unref();
      this.#previewRetryTimers.add(timer);
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#logger.write({ level: "info", event: "gateway.stopping" });
    for (const timer of this.#previewRetryTimers) clearTimeout(timer);
    this.#previewRetryTimers.clear();
    this.browserListener.close?.();
    this.sockets.closeAll();
    for (const entrance of this.previewEntrances) {
      entrance.listening = false;
      await entrance.server.close();
    }
    await this.browser.close();
    await this.admin.close();
    this.repository.close();
    this.#logger.write({ level: "info", event: "gateway.stopped" });
  }

  nowMs(): number {
    return this.#clock.nowMs();
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error("Workstation Gateway is closed.");
  }
}
