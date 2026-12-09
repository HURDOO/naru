import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Pane } from "@naru/contracts";
import type { PaneControlPolicy } from "../src/agent-runtime/shared-processes.js";
import { buildApp } from "../src/app.js";
import type { AppConfig } from "../src/config.js";
import { NaruRepository } from "../src/database.js";
import { ProjectPathPolicy } from "../src/path-policy.js";
import { hashPassword } from "../src/password.js";
import type { NaruSessionFacade, SessionAttachmentOptions } from "../src/session-facade.js";

const origin = "http://127.0.0.1:5173";
const DESKTOP = "11111111-1111-4111-8111-111111111111";
const PHONE = "22222222-2222-4222-8222-222222222222";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Records what the WebSocket surface asks of the session facade. */
class RecordingFacade implements NaruSessionFacade {
  readonly attaches: { paneId: string; control: string | undefined }[] = [];
  readonly controlDesired: { paneId: string; desired: boolean }[] = [];
  readonly preempts: string[] = [];
  readonly writes: string[] = [];
  readiness(): boolean {
    return true;
  }
  count(): number {
    return 0;
  }
  isRunning(): boolean {
    return true;
  }
  onActivity(): () => void {
    return () => undefined;
  }
  onCodexIdentity(): () => void {
    return () => undefined;
  }
  acknowledgeCompleted(): void {}
  start(): void {}
  attach(
    paneId: string,
    _columns: number,
    _rows: number,
    _listener: unknown,
    _restoreProtocol?: unknown,
    _restoreId?: string,
    options?: SessionAttachmentOptions,
  ): Promise<() => void> {
    this.attaches.push({ paneId, control: options?.control });
    return Promise.resolve(() => undefined);
  }
  write(paneId: string): void {
    this.writes.push(paneId);
  }
  resize(): void {}
  updateViewport(): void {}
  setControlDesired(paneId: string, desired: boolean): void {
    this.controlDesired.push({ paneId, desired });
  }
  preemptControl(paneId: string): void {
    this.preempts.push(paneId);
  }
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

interface Device {
  readonly frames: Record<string, unknown>[];
  /** Sends a frame at the lease generation this device got when it connected. */
  send(frame: Record<string, unknown>): void;
  waitFor(check: () => boolean, label: string): Promise<void>;
}

/** An app whose first Pane an agent runs; `hold` and `release` stand in for 끼어들기 and 놓기. */
async function setup() {
  const base = await mkdtemp(join(tmpdir(), "naru-pane-control-"));
  cleanups.push(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "coding");
  await mkdir(join(root, "project"), { recursive: true });
  const realRoot = await realpath(root);
  const repository = new NaruRepository(":memory:");
  const project = repository.createProject(join(realRoot, "project"), "project");
  const [agentPane, userPane] = repository.getWorkspace(project.id).panes as [Pane, Pane];
  const held = new Set<string>();
  const listeners = new Set<(paneId: string, takenOver?: boolean) => void>();
  const policy: PaneControlPolicy = {
    humanMayControl: (paneId) => paneId !== agentPane.id || held.has(paneId),
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const facade = new RecordingFacade();
  const noted: unknown[] = [];
  const config: AppConfig = {
    authMode: "app-managed",
    environment: "test",
    host: "127.0.0.1",
    port: 4174,
    allowedOrigins: new Set([origin]),
    projectRoots: [realRoot],
    passwordHash: await hashPassword("naru-test-password", {
      N: 1024,
      salt: Buffer.alloc(16, 4),
    }),
    sessionSecret: "naru-test-session-secret-that-is-long-enough",
    sessionCookieName: "naru_test_session",
    appBasePath: "/",
    dataDir: base,
    secureCookie: false,
    sessionRuntime: { owner: "legacy" },
  };
  const app = await buildApp(config, {
    repository,
    pathPolicy: await ProjectPathPolicy.create([realRoot]),
    supervisor: facade,
    paneControlPolicy: policy,
    noteHumanInput: (target) => noted.push(target),
  });
  cleanups.push(async () => {
    await app.close();
    repository.close();
  });

  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: { origin },
    payload: { password: "naru-test-password" },
  });
  const header = login.headers["set-cookie"];
  const cookie = (Array.isArray(header) ? header[0] : header)?.split(";")[0] ?? "";

  const connect = async (clientId: string, role: "controller" | "observer"): Promise<Device> => {
    const socket = await app.injectWS("/api/terminal", { headers: { cookie, origin } });
    cleanups.push(() => {
      socket.terminate();
      return Promise.resolve();
    });
    const frames: Record<string, unknown>[] = [];
    socket.on("message", (data: { toString(): string }) => {
      frames.push(JSON.parse(data.toString()) as Record<string, unknown>);
    });
    const waitFor = async (check: () => boolean, label: string): Promise<void> => {
      const deadline = Date.now() + 5_000;
      while (!check()) {
        if (Date.now() > deadline) {
          throw new Error(`timed out: ${label} ${JSON.stringify(frames.map((f) => f.type))}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };
    socket.send(JSON.stringify({ type: "lease.acquire", clientId }));
    await waitFor(
      () => frames.some((frame) => frame.type === "surface.state" && frame.role === role),
      `${role} lease`,
    );
    const generation = frames.find((frame) => frame.type === "surface.state")?.generation;
    if (typeof generation !== "number") throw new Error("No lease generation.");
    return {
      frames,
      send: (frame) => socket.send(JSON.stringify({ leaseGeneration: generation, ...frame })),
      waitFor,
    };
  };

  const changed = (paneId: string, takenOver?: boolean): void => {
    for (const listener of listeners) listener(paneId, takenOver);
  };
  return {
    agentPane,
    userPane,
    facade,
    noted,
    connect,
    hold: () => {
      held.add(agentPane.id);
      changed(agentPane.id, true);
    },
    release: () => {
      held.delete(agentPane.id);
      changed(agentPane.id);
    },
  };
}

async function attachBoth(
  device: Device,
  facade: RecordingFacade,
  panes: readonly Pane[],
): Promise<void> {
  for (const pane of panes) {
    device.send({ type: "pane.attach", paneId: pane.id, cols: 80, rows: 24 });
  }
  await device.waitFor(() => facade.attaches.length === panes.length, "attaches");
}

const tookSurface = (device: Device) => (): boolean =>
  device.frames.some((frame) => frame.type === "surface.state" && frame.role === "controller");

describe("Pane control for agent-run Panes (AP-D005, AP-D086)", () => {
  it("observes an agent's Pane until a person takes it over, then takes it, and notes input", async () => {
    const { agentPane, userPane, facade, noted, connect, hold, release } = await setup();
    const device = await connect(DESKTOP, "controller");
    await attachBoth(device, facade, [agentPane, userPane]);
    expect(facade.attaches).toEqual([
      { paneId: agentPane.id, control: "observer" },
      { paneId: userPane.id, control: "controller" },
    ]);

    // 끼어들기 on this device: it takes the Pane even if something else still holds it.
    hold();
    await device.waitFor(() => facade.preempts.includes(agentPane.id), "control after takeover");
    device.send({ type: "terminal.input", paneId: agentPane.id, data: "y\r" });
    await device.waitFor(() => facade.writes.length === 1, "input");
    expect(noted).toEqual([{ paneId: agentPane.id }]);
    // Secure input (AP-D003) reaches the PTY; Naru notes only that a person typed.
    device.send({
      type: "terminal.input",
      paneId: agentPane.id,
      data: "not-a-real-secret\r",
      secure: true,
    });
    await device.waitFor(() => facade.writes.length === 2, "secure input");
    expect(JSON.stringify(noted)).not.toContain("not-a-real-secret");

    // 놓기: the device lets go, so the agent takes it back.
    release();
    await device.waitFor(
      () => facade.controlDesired.at(-1)?.desired === false,
      "control released after return",
    );
    expect(facade.preempts).toEqual([agentPane.id]);
  }, 20_000);

  it("refuses taking an agent's Pane without 끼어들기, and allows it once held", async () => {
    const { agentPane, userPane, facade, connect, hold } = await setup();
    const device = await connect(DESKTOP, "controller");
    await attachBoth(device, facade, [agentPane, userPane]);

    device.send({ type: "pane.control.preempt", paneId: agentPane.id, cols: 80, rows: 24 });
    await device.waitFor(
      () => device.frames.some((frame) => frame.type === "protocol.error"),
      "refusal",
    );
    expect(device.frames.find((frame) => frame.type === "protocol.error")).toMatchObject({
      code: "AGENT_INVALID_STATE",
      message: expect.stringContaining("끼어들기") as unknown,
    });
    expect(facade.preempts).toEqual([]);

    // The person's own Pane moves between their attachments as before.
    device.send({ type: "pane.control.preempt", paneId: userPane.id, cols: 80, rows: 24 });
    await device.waitFor(() => facade.preempts.includes(userPane.id), "own Pane");

    hold();
    await device.waitFor(() => facade.preempts.includes(agentPane.id), "takeover");
    device.send({ type: "pane.control.preempt", paneId: agentPane.id, cols: 80, rows: 24 });
    await device.waitFor(
      () => facade.preempts.filter((paneId) => paneId === agentPane.id).length === 2,
      "held Pane",
    );
  }, 20_000);

  it("moves the surface to another device without taking an agent's Pane", async () => {
    const first = await setup();
    await first.connect(DESKTOP, "controller");
    const phone = await first.connect(PHONE, "observer");
    await attachBoth(phone, first.facade, [first.agentPane, first.userPane]);
    phone.send({
      type: "surface.takeover",
      target: { paneId: first.agentPane.id, cols: 40, rows: 20 },
    });
    await phone.waitFor(tookSurface(phone), "surface taken");
    expect(first.facade.preempts).toEqual([]);

    // Taking the surface onto the person's own Pane brings that Pane along, as before.
    const second = await setup();
    await second.connect(DESKTOP, "controller");
    const tablet = await second.connect(PHONE, "observer");
    await attachBoth(tablet, second.facade, [second.agentPane, second.userPane]);
    tablet.send({
      type: "surface.takeover",
      target: { paneId: second.userPane.id, cols: 40, rows: 20 },
    });
    await tablet.waitFor(tookSurface(tablet), "surface taken");
    expect(second.facade.preempts).toEqual([second.userPane.id]);
  }, 20_000);
});
