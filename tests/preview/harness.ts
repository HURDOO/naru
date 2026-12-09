/**
 * The whole preview path on one computer, for `playwright.preview.config.ts` (AP-D054, PI-D021):
 * a Workstation Gateway with two preview entrances, a gateway-managed Naru behind it, and a Vite
 * development server for a browser Pane to show. Nothing here touches an installed instance.
 */
import { createPublicKey } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Actor } from "../../packages/contracts/src/naru-agent/v1/index.js";
import { AgentPlatformCore } from "../../apps/server/src/agent-platform/core.js";
import { buildApp } from "../../apps/server/src/app.js";
import type { GatewayManagedConfig } from "../../apps/server/src/config.js";
import { NaruRepository } from "../../apps/server/src/database.js";
import { ProjectPathPolicy } from "../../apps/server/src/path-policy.js";
import type { NaruSessionFacade } from "../../apps/server/src/session-facade.js";
import { WorkstationGateway } from "../../apps/workstation-gateway/src/gateway.js";
import { gatewayVerifierKey } from "../../apps/workstation-gateway/src/keys.js";
import type { GatewayLogRecord } from "../../apps/workstation-gateway/src/logging.js";
import { createDirectGatewayTestFixture } from "../../apps/workstation-gateway/test/support.js";
import { createTestTlsState } from "../../packages/tls-material/test/support.js";

const canonicalPort = port("NARU_PREVIEW_E2E_PORT", 4_880);
// The third preview port gives the server that refuses frames a slot of its own.
const previewPorts = [canonicalPort + 1, canonicalPort + 2, canonicalPort + 8];
const naruPort = canonicalPort + 3;
const devPort = canonicalPort + 4;
const otherDevPort = canonicalPort + 5;
const controlPort = canonicalPort + 6;
const closedDevPort = canonicalPort + 7;
// Private ingress refuses `localhost` and address literals as an Origin; the browser is told to
// resolve this name to loopback (see playwright.preview.config.ts).
const hostname = "preview-e2e.example.test";
const origin = `https://${hostname}:${canonicalPort}`;
const builtWeb = realpathSync(fileURLToPath(new URL("../../apps/web/dist", import.meta.url)));

const base = realpathSync(mkdtempSync(join(tmpdir(), "naru-preview-e2e-")));
// The built web names the Origin it was built for; this copy names the one used here, the way
// an installed instance gets its own rendered copy.
const webDist = join(base, "web");
cpSync(builtWeb, webDist, { recursive: true });
const webIndex = join(webDist, "index.html");
const renderedIndex = readFileSync(webIndex, "utf8").replace(
  /(<meta\s+name="naru-canonical-origin"\s+content=")[^"]*(")/,
  `$1${origin}$2`,
);
if (!renderedIndex.includes(origin)) {
  throw new Error("The built web has no canonical Origin metadata to render.");
}
writeFileSync(webIndex, renderedIndex);
const projectRoot = join(base, "projects");
const projectPath = join(projectRoot, "preview-fixture");
mkdirSync(projectPath, { recursive: true });

// 1. The server a browser Pane shows: a real Vite development server.
const devRoot = join(base, "dev");
mkdirSync(devRoot, { recursive: true });
writeFileSync(
  join(devRoot, "index.html"),
  `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>preview fixture</title></head>
  <body>
    <h1 id="label"></h1>
    <p id="hot">cold</p>
    <p id="cookie"></p>
    <p id="canonical"></p>
    <form method="post" action="/echo"><button id="submit">submit</button></form>
    <script type="module" src="/main.js"></script>
  </body>
</html>
`,
);
writeFileSync(join(devRoot, "label.js"), 'export const label = "first";\n');
writeFileSync(
  join(devRoot, "main.js"),
  `import { label } from "./label.js";
document.querySelector("#label").textContent = label;
document.cookie = "preview_app=1; path=/";
document.querySelector("#cookie").textContent = document.cookie;
// What a previewed page can do to the app around it: nothing that carries its login.
fetch(${JSON.stringify(`${origin}/api/session`)}, { mode: "no-cors", credentials: "include" })
  .then((response) => response.type, () => "failed")
  .then((result) => { document.querySelector("#canonical").textContent = result; });
if (import.meta.hot) {
  import.meta.hot.accept("./label.js", (next) => {
    document.querySelector("#label").textContent = next.label;
    document.querySelector("#hot").textContent = "hot";
  });
}
`,
);
const seen: { url: string; host: string; cookie: string; assertion: boolean }[] = [];
const webRequire = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const vite = (await import(pathToFileURL(webRequire.resolve("vite")).href)) as {
  createServer(config: unknown): Promise<{
    listen(): Promise<unknown>;
    close(): Promise<void>;
  }>;
};
const devServer = await vite.createServer({
  root: devRoot,
  configFile: false,
  logLevel: "silent",
  server: { host: "127.0.0.1", port: devPort, strictPort: true },
  plugins: [
    {
      name: "preview-fixture-record",
      configureServer(server: {
        middlewares: {
          use(
            handler: (
              request: { url?: string; method?: string; headers: Record<string, unknown> },
              response: { end(body: string): void; setHeader(name: string, value: string): void },
              next: () => void,
            ) => void,
          ): void;
        };
      }) {
        server.middlewares.use((request, response, next) => {
          const header = (name: string): string => {
            const value = request.headers[name];
            return typeof value === "string" ? value : "";
          };
          seen.push({
            url: request.url ?? "",
            host: header("host"),
            cookie: header("cookie"),
            assertion: request.headers["x-workstation-gateway-assertion"] !== undefined,
          });
          if (request.url === "/echo" && request.method === "POST") {
            response.setHeader("content-type", "text/html");
            response.end(`<p id="echo">posted from ${header("origin")}</p>`);
            return;
          }
          next();
        });
      },
    },
  ],
});
await devServer.listen();

// A second server, to show that a slot is one address and a reload keeps to it.
const otherDev = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html" });
  response.end('<!doctype html><h1 id="label">second server</h1>');
});
await new Promise<void>((resolvePromise) =>
  otherDev.listen(otherDevPort, "127.0.0.1", resolvePromise),
);

// A server that keeps itself out of every frame, as a production-minded app does (AP-D085).
const closedDev = createServer((_request, response) => {
  response.writeHead(200, {
    "content-type": "text/html",
    "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
    "x-frame-options": "DENY",
  });
  response.end('<!doctype html><h1 id="label">closed server</h1>');
});
await new Promise<void>((resolvePromise) =>
  closedDev.listen(closedDevPort, "127.0.0.1", resolvePromise),
);

// 2. The Gateway, with the canonical entrance and two preview entrances on loopback.
const tls = createTestTlsState(hostname);
const generation = tls.createGeneration("preview-e2e");
const fixture = createDirectGatewayTestFixture({
  browserOrigin: origin,
  listenerPort: canonicalPort,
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
      appId: "naru",
      mode: "gateway-managed",
      routePrefix: "/",
      upstream: { kind: "loopback", origin: `http://127.0.0.1:${naruPort}` },
      includeCredentialRef: true,
      enabled: true,
      previewPorts,
    },
  ],
});
const gatewayLog: GatewayLogRecord[] = [];
const gateway = await WorkstationGateway.create(fixture.config, {
  logger: { write: (record) => gatewayLog.push(record) },
  browserListener: {
    directTlsBootstrap: {
      loadInitial: (ingress) => ({
        key: readFileSync(ingress.tls.privateKeyFile),
        cert: readFileSync(ingress.tls.certificateFile),
      }),
    },
  },
});
gateway.repository.createCredential({
  credentialRecordId: "credential-record-preview-e2e",
  credentialId: "raw-preview-e2e-credential",
  publicKey: new Uint8Array([1, 2, 3]),
  counter: 0,
  transports: [],
  deviceType: "multiDevice",
  backedUp: true,
  createdAt: gateway.nowMs(),
});
const session = gateway.sessions.create({
  subject: gateway.config.ownerSubject,
  credentialRecordId: "credential-record-preview-e2e",
  credentialId: "raw-preview-e2e-credential",
  authTime: Math.floor(gateway.nowMs() / 1_000),
});
// The fixture address is not on this computer, so the servers are bound by hand on loopback.
await gateway.browser.listen({ host: "127.0.0.1", port: canonicalPort });
for (const entrance of gateway.previewEntrances) {
  await entrance.server.listen({ host: "127.0.0.1", port: entrance.target.port });
  entrance.listening = true;
}

// 3. Naru behind the Gateway, with a project that already has a browser Pane.
const verifierKey = gatewayVerifierKey(gateway.keys);
const previewOrigins = gateway.previewEntrances.map((entrance) => entrance.target.origin);
const config: GatewayManagedConfig = {
  authMode: "gateway-managed",
  environment: "test",
  host: "127.0.0.1",
  port: naruPort,
  allowedOrigins: new Set([origin]),
  projectRoots: [projectRoot],
  dataDir: join(base, "naru"),
  webDist,
  secureCookie: false,
  appBasePath: "/",
  previewOrigins,
  gatewayAuth: {
    issuer: gateway.config.instanceId,
    audience: "naru",
    ownerSubject: gateway.config.ownerSubject,
    origin,
    verifierKeysFile: join(base, "verifier-keys.json"),
    verifierKeys: new Map([[verifierKey.keyId, createPublicKey(verifierKey.publicKeyPem)]]),
  },
  sessionRuntime: {
    owner: "durable-host",
    socketPath: join(base, "host.sock"),
    credentialFile: join(base, "host.credential"),
    appId: "naru",
    subject: gateway.config.ownerSubject,
    callerTtlMs: 60_000,
    idempotencyTtlMs: 600_000,
    profileIds: ["shell", "codex-main", "codex-quick"],
    roots: [{ rootId: "projects", path: projectRoot }],
  },
};

class IdleSessionFacade implements NaruSessionFacade {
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

const repository = new NaruRepository(":memory:", { sessionOwner: "durable-host" });
// With NARU_PREVIEW_E2E_AGENT=1 the Agent Platform is on, for the check arrangement and the
// result screen, which show an agent's address where it is checked.
const core =
  process.env.NARU_PREVIEW_E2E_AGENT === "1"
    ? new AgentPlatformCore(repository.agentPlatform)
    : undefined;
const naru = await buildApp(config, {
  repository,
  pathPolicy: await ProjectPathPolicy.create([projectRoot]),
  supervisor: new IdleSessionFacade(),
  ...(core === undefined ? {} : { agentPlatform: core }),
});
const project = repository.createProject(projectPath, "Preview Fixture");
if (core !== undefined) {
  seedAgentWork(core, repository, project.id, `http://127.0.0.1:${devPort}/`);
}
const workspace = repository.getWorkspace(project.id);
repository.createPane(project.id, {
  kind: "browser",
  url: `http://127.0.0.1:${devPort}/`,
  workspaceVersion: workspace.version,
  targetPaneId: workspace.activePaneId,
  direction: "horizontal",
});
await naru.listen({ host: "127.0.0.1", port: naruPort });

// 4. What the test needs to know and to look at afterwards.
const control = createServer((request, response) => {
  const body =
    request.url === "/seen"
      ? seen
      : request.url === "/gateway-log"
        ? gatewayLog
        : {
            origin,
            previewOrigins,
            cookie: { name: gateway.config.sessionCookieName, value: session.token },
            devUrl: `http://127.0.0.1:${devPort}/`,
            otherDevUrl: `http://127.0.0.1:${otherDevPort}/`,
            closedDevUrl: `http://127.0.0.1:${closedDevPort}/`,
            labelFile: join(devRoot, "label.js"),
          };
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
});
await new Promise<void>((resolvePromise) =>
  control.listen(controlPort, "127.0.0.1", resolvePromise),
);

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    void Promise.allSettled([
      naru.close(),
      gateway.close(),
      devServer.close(),
      new Promise((resolvePromise) => otherDev.close(resolvePromise)),
      new Promise((resolvePromise) => closedDev.close(resolvePromise)),
      new Promise((resolvePromise) => control.close(resolvePromise)),
    ]).finally(() => process.exit(0));
  });
}

/**
 * One finished job with a result report that names the development server, and one job in
 * progress whose worker asks the person to check the same address.
 */
function seedAgentWork(
  platform: AgentPlatformCore,
  repository: NaruRepository,
  projectId: string,
  address: string,
): void {
  const human: Actor = { kind: "human" };
  const system: Actor = { kind: "system" };
  const agent = (agentSessionId: string): Actor => ({ kind: "agent", agentSessionId });
  let ordinal = 0;
  const context = (actor: Actor) => ({
    actor,
    idempotencyKey: `75000000-0000-4000-8000-${String(++ordinal).padStart(12, "0")}`,
  });
  const register = (role: "project-orchestrator" | "worker" | "reviewer"): string => {
    const id = platform.registerAgentSession(context(human), {
      projectId,
      role,
      runtime: "claude",
      native: false,
      observation: "transcript",
      conversationWriter: "orchestrator",
    }).id;
    platform.updateAgentRuntimeState(system, { agentSessionId: id, status: "idle" });
    return id;
  };
  const orchestrator = register("project-orchestrator");
  const worker = register("worker");
  const reviewer = register("reviewer");
  const job = (verbatim: string, title: string) => {
    const goal = platform.createHumanInstruction(context(human), {
      scope: { kind: "project", projectId },
      verbatim,
    });
    const task = platform.createTask(context(agent(orchestrator)), {
      projectId,
      title,
      purpose: "",
      completionCriteria: ["tests pass"],
      originInstructionId: goal.id,
      assigneeAgentSessionId: worker,
    });
    return { goal, task };
  };

  const finished = job("태그 페이지를 만들어 줘", "태그 목록 화면");
  for (const kind of ["correctness", "intent"] as const) {
    platform.submitReview(context(agent(reviewer)), {
      taskId: finished.task.id,
      kind,
      verdict: "pass",
      findings: "ok",
    });
  }
  platform.updateTask(context(agent(orchestrator)), {
    taskId: finished.task.id,
    status: "done",
    expectedRevision: platform.getTaskDetail(human, finished.task.id).task.revision,
  });
  platform.reportJob(
    context(agent(orchestrator)),
    {
      goalId: finished.goal.id,
      summary: "태그 목록 화면을 만들었습니다.",
      check: { kind: "url", url: address, note: "개발 서버를 이 컴퓨터에 띄워 두었습니다." },
      testFlow: [{ action: "목록을 연다", expect: "태그가 보인다" }],
      changed: ["태그 목록 화면"],
      verified: ["단위 테스트"],
      notes: [],
      decisions: [],
    },
    { url: address, reach: "local", checkedAt: new Date().toISOString() },
  );

  const waiting = job("검색 화면을 만들어 줘", "검색 화면");
  // The requesting agent has a Pane, so the job gets a workspace and its check arrangement.
  const checker = platform.registerAgentSession(context(human), {
    projectId,
    role: "worker",
    runtime: "claude",
    native: false,
    observation: "transcript",
    conversationWriter: "orchestrator",
    taskId: waiting.task.id,
  }).id;
  platform.updateAgentRuntimeState(system, { agentSessionId: checker, status: "idle" });
  const agentPane = repository
    .getWorkspace(projectId)
    .panes.find((pane) => pane.title === "Quick Codex");
  if (agentPane === undefined) throw new Error("The fixture project has no Pane for the agent.");
  repository.agentPlatform.bindAgentPane(checker, agentPane.id, new Date().toISOString());
  repository.syncJobWorkspaceViews(projectId, platform.jobWorkspaceMembers(system, projectId));
  // The person checks a worker's piece once both its reviews passed (AP-D057).
  for (const kind of ["correctness", "intent"] as const) {
    platform.submitReview(context(agent(reviewer)), {
      taskId: waiting.task.id,
      kind,
      verdict: "pass",
      findings: "ok",
    });
  }
  platform.requestHandoff(context(agent(checker)), {
    projectId,
    kind: "manual-test",
    jobGoalId: waiting.goal.id,
    payload: {
      reason: "검색 화면이 의도대로 보이는지 확인해 주세요.",
      blockingTaskIds: [waiting.task.id],
      independentWorkToContinue: [],
      options: [],
      recommendation: "화면을 열어 확인",
      risks: [],
      preparedEnvironment: [],
      resumeCondition: "확인 뒤 진행",
      checklist: ["검색 결과가 보인다"],
      attachments: [{ kind: "url", url: address, label: "미리보기" }],
    },
  });
}

function port(name: string, fallback: number): number {
  const value = process.env[name];
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1_024 || parsed > 65_000) {
    throw new Error(`${name} must be an unprivileged TCP port.`);
  }
  return parsed;
}
