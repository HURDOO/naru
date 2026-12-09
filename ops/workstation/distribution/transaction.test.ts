import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { verifyDistributionArtifact } from "./artifact.js";
import { doctorDistribution } from "./doctor.js";
import { createInstanceLayout, parseInstallationIntent } from "./model.js";
import { statusDistribution } from "./status.js";
import {
  executeMaintenanceRequest,
  planDistribution,
  readCurrentReceipt,
  stageMaintenanceHandoff,
} from "./transaction.js";
import {
  createArtifactFixture,
  createDistributionFixture,
  createPrivateIngressDistributionFixture,
  FakeWorkstationRuntime,
} from "./test-support.js";

describe("T14 deterministic maintenance transactions", () => {
  it("blocks an external Gateway binding without private public keys or Claude Host entrypoints", async () => {
    const fixture = createDistributionFixture({ claudeEntrypoints: true });
    const verifierKeysFile = join(fixture.root, "gateway-verifier.json");
    const { publicKey } = generateKeyPairSync("ed25519");
    writeFileSync(
      verifierKeysFile,
      `${JSON.stringify({
        version: 1,
        keys: [
          {
            keyId: "fixture-key",
            algorithm: "Ed25519",
            publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
          },
        ],
      })}\n`,
      { mode: 0o600 },
    );
    const intent = parseInstallationIntent({
      ...fixture.intent,
      naruAppBasePath: "/claude-lab",
      claudeExecutable: fixture.codexExecutable,
      defaultAgentPaneKind: "claude",
      externalGateway: {
        instanceId: "primary-u501-123456789abc",
        appId: "claude-lab",
        ownerSubject: "owner-u501-123456789abc",
        verifierKeysFile,
      },
    });
    const runtime = new FakeWorkstationRuntime();
    const approved = await planDistribution(intent, "install", runtime, { probePorts: false });
    expect(
      approved.checks.find((check) => check.id === "credential.external-gateway-verifier-public")
        ?.status,
    ).toBe("ok");
    expect(
      approved.checks.find((check) => check.id === "artifact.claude-host-entrypoints")?.status,
    ).toBe("ok");
    chmodSync(verifierKeysFile, 0o644);
    const unsafe = await planDistribution(intent, "install", runtime, { probePorts: false });
    expect(
      unsafe.checks.find((check) => check.id === "credential.external-gateway-verifier-public")
        ?.status,
    ).toBe("blocked");
    const oldArtifact = createDistributionFixture();
    const noLauncher = parseInstallationIntent({
      ...oldArtifact.intent,
      claudeExecutable: oldArtifact.codexExecutable,
    });
    const missing = await planDistribution(noLauncher, "install", runtime, { probePorts: false });
    expect(
      missing.checks.find((check) => check.id === "artifact.claude-host-entrypoints")?.status,
    ).toBe("blocked");
  });

  it("blocks the Agent Platform until the user's Claude Agent SDK is a safe regular file", async () => {
    const fixture = createDistributionFixture({ claudeEntrypoints: true });
    const sdkDirectory = join(fixture.root, "claude-agent-sdk");
    mkdirSync(sdkDirectory, { recursive: true });
    const sdk = join(sdkDirectory, "sdk.mjs");
    const intent = parseInstallationIntent({
      ...fixture.intent,
      claudeExecutable: fixture.codexExecutable,
      agentPlatform: { claudeAgentSdkPath: sdk },
    });
    const runtime = new FakeWorkstationRuntime();
    const status = async () =>
      (await planDistribution(intent, "install", runtime, { probePorts: false })).checks.find(
        (check) => check.id === "agent-platform.claude-sdk",
      )?.status;

    expect(await status()).toBe("blocked");
    writeFileSync(sdk, "export function query() {}\n", { mode: 0o644 });
    chmodSync(sdk, 0o644);
    expect(await status()).toBe("ok");
    chmodSync(sdk, 0o666);
    expect(await status()).toBe("blocked");
  });

  it("blocks an Antigravity intent whose selected Host release lacks its launcher and hook", async () => {
    const runtime = new FakeWorkstationRuntime();
    const fixture = createDistributionFixture({ antigravityEntrypoints: true });
    const base = await planDistribution(fixture.intent, "install", runtime, { probePorts: false });
    expect(base.targetIntent).not.toHaveProperty("antigravityExecutable");
    expect(
      base.checks.find((check) => check.id === "artifact.antigravity-host-entrypoints"),
    ).toBeUndefined();
    const intent = parseInstallationIntent({
      ...fixture.intent,
      antigravityExecutable: fixture.codexExecutable,
    });
    const approved = await planDistribution(intent, "install", runtime, { probePorts: false });
    expect(
      approved.checks.find((check) => check.id === "artifact.antigravity-host-entrypoints")?.status,
    ).toBe("ok");
    expect(
      approved.checks.find((check) => check.id === "artifact.claude-host-entrypoints"),
    ).toBeUndefined();
    expect(approved.configurationDigests.settings).not.toBe(base.configurationDigests.settings);
    expect(approved.configurationDigests.host).not.toBe(base.configurationDigests.host);

    const claudeOnly = createDistributionFixture({ claudeEntrypoints: true });
    const noLauncher = parseInstallationIntent({
      ...claudeOnly.intent,
      antigravityExecutable: claudeOnly.codexExecutable,
    });
    const missing = await planDistribution(noLauncher, "install", runtime, { probePorts: false });
    expect(missing.status).toBe("blocked");
    expect(
      missing.checks.find((check) => check.id === "artifact.antigravity-host-entrypoints"),
    ).toMatchObject({ status: "blocked", actual: "missing Antigravity Host entrypoint" });
  });

  it("restarts the Host for Antigravity launcher changes only when Antigravity is configured", async () => {
    for (const configured of [false, true]) {
      const fixture = createDistributionFixture({
        packagedNodeRuntime: true,
        antigravityEntrypoints: true,
      });
      const intent = parseInstallationIntent({
        ...fixture.intent,
        ...(configured ? { antigravityExecutable: fixture.codexExecutable } : {}),
      });
      const runtime = new FakeWorkstationRuntime();
      const install = await planDistribution(intent, "install", runtime, { probePorts: false });
      await executeMaintenanceRequest(
        stageMaintenanceHandoff(install, install.planDigest, runtime),
        runtime,
        { inspectNative: () => [] },
      );
      const receipt = readCurrentReceipt(install.layout);
      if (receipt === undefined) throw new Error("Fixture install receipt is missing.");
      expect(receipt.intent.antigravityExecutable).toBe(
        configured ? fixture.codexExecutable : undefined,
      );
      const changedRoot = createArtifactFixture(fixture.root, "fixture-agy-0002", {
        packagedNodeRuntime: true,
        antigravityEntrypoints: true,
        fileOverrides: {
          "components/naru/dist/antigravity-hook-cli.js": "export const hookChanged = true;\n",
        },
      });
      const upgrade = await planDistribution(
        parseInstallationIntent({
          ...intent,
          artifactRoot: changedRoot,
          nodeExecutable: join(changedRoot, "runtime", "node", "bin", "node"),
        }),
        "upgrade",
        runtime,
        { probePorts: false },
      );
      expect(upgrade.restartServices).toEqual(configured ? ["host", "gateway", "naru"] : ["naru"]);
    }
  });

  it("installs the packaged Node runtime and normalizes the receipt to its immutable release path", async () => {
    const fixture = createDistributionFixture({ packagedNodeRuntime: true });
    const runtime = new FakeWorkstationRuntime();
    const plan = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });

    expect(plan.checks.find((check) => check.id === "runtime.target-user-node24")).toMatchObject({
      status: "ok",
      actual: `artifact:${fixture.nodeExecutable}; codesign=strict`,
    });
    const request = stageMaintenanceHandoff(plan, plan.planDigest, runtime);
    const maintenancePlist = readFileSync(plan.layout.launchAgentFiles.maintenance, "utf8");
    expect(maintenancePlist).toContain(plan.layout.runtime.nodeExecutable);
    expect(maintenancePlist).not.toContain(fixture.artifactRoot);
    expect(request.intent.artifactRoot).toBe(plan.layout.releaseRoot);
    expect(request.intent.nodeExecutable).toBe(plan.layout.runtime.nodeExecutable);
    const result = await executeMaintenanceRequest(request, runtime, {
      inspectNative: () => [],
    });

    expect(result.status).toBe("completed");
    const receipt = readCurrentReceipt(plan.layout);
    expect(receipt?.intent.nodeExecutable).toBe(plan.layout.runtime.nodeExecutable);
    expect(receipt?.artifact.nodeRuntime?.nodeVersion).toBe("v24.22.1");
    for (const service of ["host", "gateway", "naru", "maintenance"] as const) {
      expect(readFileSync(plan.layout.launchAgentFiles[service], "utf8")).toContain(
        plan.layout.runtime.nodeExecutable,
      );
    }
  });

  it("stages a Documents artifact before launchd and preserves the approved digest", async () => {
    const fixture = createDistributionFixture({ packagedNodeRuntime: true });
    const protectedParent = join(fixture.home, "Documents", "Codex");
    mkdirSync(protectedParent, { recursive: true, mode: 0o700 });
    const sourceArtifactRoot = createArtifactFixture(protectedParent, "fixture-build-documents", {
      packagedNodeRuntime: true,
    });
    const sourceIntent = parseInstallationIntent({
      ...fixture.intent,
      artifactRoot: sourceArtifactRoot,
      nodeExecutable: join(sourceArtifactRoot, "runtime", "node", "bin", "node"),
    });
    const runtime = new FakeWorkstationRuntime();
    const plan = await planDistribution(sourceIntent, "install", runtime, { probePorts: false });
    expect(plan.actions.slice(0, 2).map((action) => action.id)).toEqual([
      "artifact.bootstrap-stage",
      "maintenance.handoff",
    ]);

    const changedOriginPlan = await planDistribution(
      parseInstallationIntent({
        ...sourceIntent,
        canonicalBrowserOrigin: "https://changed.fixture.test:8443",
      }),
      "install",
      runtime,
      { probePorts: false },
    );
    expect(changedOriginPlan.planDigest).not.toBe(plan.planDigest);

    const changedArtifactRoot = createArtifactFixture(
      protectedParent,
      "fixture-build-documents-v2",
      { packagedNodeRuntime: true },
    );
    const changedArtifactPlan = await planDistribution(
      parseInstallationIntent({
        ...sourceIntent,
        artifactRoot: changedArtifactRoot,
        nodeExecutable: join(changedArtifactRoot, "runtime", "node", "bin", "node"),
      }),
      "install",
      runtime,
      { probePorts: false },
    );
    expect(changedArtifactPlan.planDigest).not.toBe(plan.planDigest);

    const request = stageMaintenanceHandoff(plan, plan.planDigest, runtime);
    const maintenancePlist = readFileSync(plan.layout.launchAgentFiles.maintenance, "utf8");
    const requestJson = readFileSync(plan.layout.files.maintenanceRequest, "utf8");
    expect(maintenancePlist).not.toContain(sourceArtifactRoot);
    expect(requestJson).not.toContain(sourceArtifactRoot);
    expect(verifyDistributionArtifact(plan.layout.releaseRoot).summary.manifestDigest).toBe(
      plan.artifact.manifestDigest,
    );

    const workerPlan = await planDistribution(request.intent, "install", runtime, {
      probePorts: false,
    });
    expect(workerPlan.planDigest).toBe(plan.planDigest);
  });

  it("rejects source artifact tampering before maintenance is handed to launchd", async () => {
    const fixture = createDistributionFixture({ packagedNodeRuntime: true });
    const runtime = new FakeWorkstationRuntime();
    const plan = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    writeFileSync(join(fixture.artifactRoot, "web-base", "LICENSE"), "tampered\n");

    expect(() => stageMaintenanceHandoff(plan, plan.planDigest, runtime)).toThrow(
      /payload does not match/,
    );
    expect(existsSync(plan.layout.releaseRoot)).toBe(false);
    expect(existsSync(plan.layout.launchAgentFiles.maintenance)).toBe(false);
    expect(existsSync(plan.layout.files.maintenanceRequest)).toBe(false);
    expect(runtime.operations).toHaveLength(0);
  });

  it("creates a missing target-user LaunchAgents directory before maintenance handoff", async () => {
    const fixture = createDistributionFixture();
    const runtime = new FakeWorkstationRuntime();
    const plan = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    rmSync(plan.layout.directories.launchAgents, { recursive: true });

    stageMaintenanceHandoff(plan, plan.planDigest, runtime);

    const metadata = lstatSync(plan.layout.directories.launchAgents);
    expect(metadata.isDirectory()).toBe(true);
    expect(metadata.uid).toBe(plan.layout.uid);
    expect(metadata.mode & 0o777).toBe(0o700);
    expect(existsSync(plan.layout.launchAgentFiles.maintenance)).toBe(true);
  });

  it("plans, hands off and installs through the independent maintenance job", async () => {
    const fixture = createDistributionFixture();
    const runtime = new FakeWorkstationRuntime();
    const plan = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });

    expect(plan.status).toBe("needs-input");
    expect(plan.checks.find((check) => check.id === "transaction.install")?.status).toBe("ok");
    expect(plan.layout.labels.maintenance).toMatch(
      /^kr\.hurdoo\.naru\.workstation\..*\.maintenance$/,
    );
    expect(JSON.stringify(plan.actions)).not.toMatch(/pnpm|npm install|source build/);
    expect(JSON.stringify(plan)).not.toContain("/Users/example/projects/my-app");

    const request = stageMaintenanceHandoff(plan, plan.planDigest, runtime);
    expect(runtime.operations.at(-1)).toBe(`kickstart:${plan.layout.labels.maintenance}`);
    expect(readFileSync(plan.layout.files.maintenanceRequest, "utf8")).not.toContain(
      "NARU_VAPID_PRIVATE_KEY",
    );

    const result = await executeMaintenanceRequest(request, runtime, {
      now: () => new Date("2026-08-25T10:00:00.000Z"),
      inspectNative: () => [],
    });
    expect(result).toMatchObject({ status: "completed", operation: "install" });

    const receipt = readCurrentReceipt(plan.layout);
    expect(receipt).toMatchObject({
      sequence: 1,
      operation: "install",
      planDigest: plan.planDigest,
      artifact: { buildId: "fixture-build-0001" },
    });
    expect(receipt?.supersedesReceiptId).toBeUndefined();
    expect(runtime.operations).toContain(`bootstrap:${plan.layout.labels.host}`);
    expect(runtime.operations).toContain(`bootstrap:${plan.layout.labels.gateway}`);
    expect(runtime.operations).toContain(`bootstrap:${plan.layout.labels.naru}`);

    const duplicate = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    expect(duplicate.status).toBe("blocked");
    expect(() => stageMaintenanceHandoff(duplicate, duplicate.planDigest, runtime)).toThrow(
      /Blocked/,
    );
  });

  it("upgrades to a verified new artifact while preserving approved settings", async () => {
    const fixture = createDistributionFixture();
    const runtime = new FakeWorkstationRuntime();
    const installPlan = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(installPlan, installPlan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    const first = readCurrentReceipt(installPlan.layout);
    if (first === undefined) throw new Error("Fixture install receipt is missing.");
    const firstNaruCredential = readFileSync(installPlan.layout.files.hostCredential, "utf8");
    const firstCliCredential = readFileSync(
      installPlan.layout.files.localSessionCliCredential,
      "utf8",
    );
    expect(firstCliCredential).not.toBe(firstNaruCredential);

    const upgradeIntent = parseInstallationIntent({
      ...fixture.intent,
      artifactRoot: createArtifactFixture(fixture.root, "fixture-build-0002"),
    });
    const plan = await planDistribution(upgradeIntent, "upgrade", runtime, {
      probePorts: false,
    });
    expect(plan.checks.find((check) => check.id === "transaction.upgrade")?.status).toBe("ok");
    const result = await executeMaintenanceRequest(
      stageMaintenanceHandoff(plan, plan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );

    expect(result.status).toBe("completed");
    expect(readCurrentReceipt(plan.layout)).toMatchObject({
      sequence: 2,
      operation: "upgrade",
      supersedesReceiptId: first.receiptId,
      artifact: { buildId: "fixture-build-0002" },
    });
    expect(readFileSync(plan.layout.files.hostCredential, "utf8")).toBe(firstNaruCredential);
    expect(readFileSync(plan.layout.files.localSessionCliCredential, "utf8")).toBe(
      firstCliCredential,
    );
  });

  it("reconciles a terminal pre-private-ingress v1 request before the next handoff", async () => {
    const fixture = createDistributionFixture();
    const runtime = new FakeWorkstationRuntime();
    const installPlan = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    const installRequest = stageMaintenanceHandoff(installPlan, installPlan.planDigest, runtime);
    await executeMaintenanceRequest(installRequest, runtime, { inspectNative: () => [] });

    const legacyRequest = JSON.parse(
      readFileSync(installPlan.layout.files.maintenanceRequest, "utf8"),
    ) as Record<string, unknown>;
    delete legacyRequest.listenerPreflight;
    writeFileSync(
      installPlan.layout.files.maintenanceRequest,
      `${JSON.stringify(legacyRequest)}\n`,
      { mode: 0o600 },
    );

    const upgradeIntent = parseInstallationIntent({
      ...fixture.intent,
      artifactRoot: createArtifactFixture(fixture.root, "fixture-build-legacy-request-upgrade"),
    });
    const plan = await planDistribution(upgradeIntent, "upgrade", runtime, {
      probePorts: false,
    });
    const request = stageMaintenanceHandoff(plan, plan.planDigest, runtime);

    expect(request.listenerPreflight).toBe("skipped-test");
    expect(JSON.parse(readFileSync(plan.layout.files.maintenanceRequest, "utf8"))).toMatchObject({
      requestId: request.requestId,
      listenerPreflight: "skipped-test",
    });
  });

  it("does not execute or replace an unterminated legacy v1 request", async () => {
    const fixture = createDistributionFixture();
    const runtime = new FakeWorkstationRuntime();
    const installPlan = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    const installRequest = stageMaintenanceHandoff(installPlan, installPlan.planDigest, runtime);
    await executeMaintenanceRequest(installRequest, runtime, { inspectNative: () => [] });

    const legacyRequest = JSON.parse(
      readFileSync(installPlan.layout.files.maintenanceRequest, "utf8"),
    ) as Record<string, unknown>;
    delete legacyRequest.listenerPreflight;
    writeFileSync(
      installPlan.layout.files.maintenanceRequest,
      `${JSON.stringify(legacyRequest)}\n`,
      { mode: 0o600 },
    );
    rmSync(installPlan.layout.files.maintenanceResult);

    const upgradeIntent = parseInstallationIntent({
      ...fixture.intent,
      artifactRoot: createArtifactFixture(fixture.root, "fixture-build-legacy-request-blocked"),
    });
    const plan = await planDistribution(upgradeIntent, "upgrade", runtime, {
      probePorts: false,
    });

    expect(() => stageMaintenanceHandoff(plan, plan.planDigest, runtime)).toThrow(
      /has no terminal result/,
    );
    await expect(
      executeMaintenanceRequest(legacyRequest as never, runtime, { inspectNative: () => [] }),
    ).rejects.toThrow(/Maintenance request metadata is invalid/);
  });

  it("upgrades packaged artifacts without treating their release-local Node paths as settings", async () => {
    const fixture = createDistributionFixture({ packagedNodeRuntime: true });
    const runtime = new FakeWorkstationRuntime();
    const installPlan = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(installPlan, installPlan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );

    const artifactRoot = createArtifactFixture(fixture.root, "fixture-packaged-build-0002", {
      packagedNodeRuntime: true,
    });
    const plan = await planDistribution(
      parseInstallationIntent({
        ...fixture.intent,
        artifactRoot,
        nodeExecutable: join(artifactRoot, "runtime", "node", "bin", "node"),
      }),
      "upgrade",
      runtime,
      { probePorts: false },
    );

    const upgradeCheck = plan.checks.find((check) => check.id === "transaction.upgrade");
    expect(upgradeCheck).toMatchObject({ status: "ok" });
    expect(upgradeCheck?.actual).toContain("approved settings unchanged");
  });

  it("keeps Host PTYs and Gateway running through a web-only upgrade and pins their releases", async () => {
    const fixture = createDistributionFixture({ packagedNodeRuntime: true });
    const runtime = new FakeWorkstationRuntime();
    const install = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(install, install.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    const first = readCurrentReceipt(install.layout);
    if (first === undefined) throw new Error("Fixture install receipt is missing.");
    const webIndex = readFileSync(join(fixture.artifactRoot, "web-base", "index.html"), "utf8");
    const artifactRoot = createArtifactFixture(fixture.root, "fixture-web-only-0002", {
      packagedNodeRuntime: true,
      fileOverrides: { "web-base/index.html": `${webIndex}<!-- web-only change -->\n` },
    });
    const intent = parseInstallationIntent({
      ...fixture.intent,
      artifactRoot,
      nodeExecutable: join(artifactRoot, "runtime", "node", "bin", "node"),
    });
    const plan = await planDistribution(intent, "upgrade", runtime, { probePorts: false });
    expect(plan.restartServices).toEqual(["naru"]);
    expect(plan.runtimeReleases.host.buildId).toBe(first.artifact.buildId);
    expect(plan.runtimeReleases.gateway.buildId).toBe(first.artifact.buildId);
    expect(plan.runtimeReleases.naru.buildId).toBe("fixture-web-only-0002");

    const before = runtime.operations.length;
    const request = stageMaintenanceHandoff(plan, plan.planDigest, runtime);
    const workerPlan = await planDistribution(request.intent, "upgrade", runtime, {
      probePorts: false,
    });
    expect(workerPlan.planDigest).toBe(plan.planDigest);
    const result = await executeMaintenanceRequest(request, runtime, { inspectNative: () => [] });
    expect(result.status).toBe("completed");
    const operations = runtime.operations.slice(before);
    expect(operations).toContain(`bootout:${plan.layout.labels.naru}`);
    expect(operations).toContain(`bootstrap:${plan.layout.labels.naru}`);
    for (const service of ["host", "gateway"] as const) {
      expect(operations).not.toContain(`bootout:${plan.layout.labels[service]}`);
      expect(operations).not.toContain(`bootstrap:${plan.layout.labels[service]}`);
      expect(readFileSync(plan.layout.launchAgentFiles[service], "utf8")).toContain(
        createInstanceLayout(first.intent, first.artifact).runtime.nodeExecutable,
      );
    }
    const receipt = readCurrentReceipt(plan.layout);
    expect(receipt?.runtimeReleases).toMatchObject({
      host: { buildId: first.artifact.buildId },
      gateway: { buildId: first.artifact.buildId },
      naru: { buildId: "fixture-web-only-0002" },
    });
    const doctor = await doctorDistribution(intent, runtime, {
      codexDoctorReport: {
        checks: {
          installation: { status: "ok" },
          "auth.credentials": { status: "ok" },
          "config.load": { status: "ok" },
        },
      },
    });
    expect(doctor.status).toBe("healthy");
    const status = await statusDistribution(intent, runtime);
    expect(status.status).toBe("healthy");
    expect(status.receipt?.runtimeBuilds).toEqual({
      host: first.artifact.buildId,
      gateway: first.artifact.buildId,
      naru: "fixture-web-only-0002",
    });
    const reconfigureIntent = parseInstallationIntent({
      ...intent,
      canonicalBrowserOrigin: "https://reconfigured.fixture.test:8443",
    });
    const reconfigurePlan = await planDistribution(reconfigureIntent, "reconfigure", runtime, {
      probePorts: false,
    });
    expect(reconfigurePlan.restartServices).toEqual(["gateway", "naru"]);
    expect(reconfigurePlan.runtimeReleases).toMatchObject({
      host: { buildId: first.artifact.buildId },
      gateway: { buildId: first.artifact.buildId },
      naru: { buildId: "fixture-web-only-0002" },
    });
    writeFileSync(join(first.artifact.root, "components", "host", "dist", "main.js"), "tampered\n");
    expect((await statusDistribution(intent, runtime)).status).toBe("degraded");
    await expect(doctorDistribution(intent, runtime)).rejects.toThrow(/manifest/);
  });

  it("reconfigures an additional Gateway app without restarting Host or Naru", async () => {
    const fixture = createPrivateIngressDistributionFixture();
    const runtime = new FakeWorkstationRuntime();
    const options = {
      probeListenerTargets: fixture.privateIngressListenerProbe,
      privateIngressPreflight: fixture.privateIngressPreflight,
    };
    const install = await planDistribution(fixture.intent, "install", runtime, options);
    const installed = await executeMaintenanceRequest(
      stageMaintenanceHandoff(install, install.planDigest, runtime),
      runtime,
      { inspectNative: () => [], ...options },
    );
    expect(installed.status).toBe("completed");
    const candidate = parseInstallationIntent({
      ...fixture.intent,
      additionalGatewayApps: [
        { appId: "claude-lab", routePrefix: "/claude-lab", upstreamPort: 45999 },
      ],
    });
    const plan = await planDistribution(candidate, "reconfigure", runtime, options);
    expect(plan.checks.find((check) => check.id === "transaction.reconfigure")?.status).toBe("ok");
    expect(plan.restartServices).toEqual(["gateway"]);
    const before = runtime.operations.length;
    const result = await executeMaintenanceRequest(
      stageMaintenanceHandoff(plan, plan.planDigest, runtime),
      runtime,
      { inspectNative: () => [], ...options },
    );
    expect(result.status).toBe("completed");
    const operations = runtime.operations.slice(before);
    expect(operations).not.toContain(`bootout:${plan.layout.labels.host}`);
    expect(operations).toContain(`bootout:${plan.layout.labels.gateway}`);
    expect(operations).not.toContain(`bootout:${plan.layout.labels.naru}`);
    const gateway = JSON.parse(readFileSync(plan.layout.files.gatewayConfig, "utf8")) as {
      appRegistrations: readonly { appId: string; routePrefix: string }[];
    };
    expect(gateway.appRegistrations.map((app) => [app.appId, app.routePrefix])).toEqual([
      ["naru", "/naru"],
      ["claude-lab", "/claude-lab"],
    ]);
    expect(readCurrentReceipt(plan.layout)?.intent.additionalGatewayApps).toEqual(
      candidate.additionalGatewayApps,
    );
  });

  it("binds exact Project root opt-in to a Naru-only reconfigure plan", async () => {
    const fixture = createDistributionFixture();
    const runtime = new FakeWorkstationRuntime();
    const options = { probePorts: false };
    const install = await planDistribution(fixture.intent, "install", runtime, options);
    const result = await executeMaintenanceRequest(
      stageMaintenanceHandoff(install, install.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    expect(result.status).toBe("completed");
    const candidate = parseInstallationIntent({
      ...fixture.intent,
      exactProjectRoots: [fixture.projectRoot],
    });
    const plan = await planDistribution(candidate, "reconfigure", runtime, options);
    expect(plan.status).toBe("needs-input");
    expect(plan.checks.find((check) => check.id === "transaction.reconfigure")?.status).toBe("ok");
    expect(plan.restartServices).toEqual(["naru"]);
    expect(plan.planDigest).not.toBe(install.planDigest);
  });

  it("restarts Host only when the Host-owned Codex module graph changes", async () => {
    const fixture = createDistributionFixture({ packagedNodeRuntime: true });
    const runtime = new FakeWorkstationRuntime();
    const install = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(install, install.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    const first = readCurrentReceipt(install.layout);
    if (first === undefined) throw new Error("Fixture install receipt is missing.");

    const naruRoot = createArtifactFixture(fixture.root, "fixture-naru-0002", {
      packagedNodeRuntime: true,
      fileOverrides: {
        "components/naru/dist/index.js": "export const serverChanged = true;\n",
      },
    });
    const naruIntent = parseInstallationIntent({
      ...fixture.intent,
      artifactRoot: naruRoot,
      nodeExecutable: join(naruRoot, "runtime", "node", "bin", "node"),
    });
    const naruPlan = await planDistribution(naruIntent, "upgrade", runtime, {
      probePorts: false,
    });
    expect(naruPlan.restartServices).toEqual(["naru"]);
    expect(naruPlan.runtimeReleases.host.buildId).toBe(first.artifact.buildId);
    expect(naruPlan.runtimeReleases.gateway.buildId).toBe(first.artifact.buildId);

    const integrationRoot = createArtifactFixture(fixture.root, "fixture-codex-0003", {
      packagedNodeRuntime: true,
      fileOverrides: {
        "components/naru/dist/chunk-codex-shared.js": "export const integrationChanged = true;\n",
      },
    });
    const integrationIntent = parseInstallationIntent({
      ...fixture.intent,
      artifactRoot: integrationRoot,
      nodeExecutable: join(integrationRoot, "runtime", "node", "bin", "node"),
    });
    const integrationPlan = await planDistribution(integrationIntent, "upgrade", runtime, {
      probePorts: false,
    });
    expect(integrationPlan.restartServices).toEqual(["host", "gateway", "naru"]);
  });

  it("promotes Gateway and then Host only when their verified runtime payload changes", async () => {
    const fixture = createDistributionFixture({ packagedNodeRuntime: true });
    const runtime = new FakeWorkstationRuntime();
    const install = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(install, install.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    const first = readCurrentReceipt(install.layout);
    if (first === undefined) throw new Error("Fixture install receipt is missing.");
    const gatewayRoot = createArtifactFixture(fixture.root, "fixture-gateway-0002", {
      packagedNodeRuntime: true,
      fileOverrides: { "components/gateway/dist/main.js": "export const changed = true;\n" },
    });
    const gatewayIntent = parseInstallationIntent({
      ...fixture.intent,
      artifactRoot: gatewayRoot,
      nodeExecutable: join(gatewayRoot, "runtime", "node", "bin", "node"),
    });
    const gatewayPlan = await planDistribution(gatewayIntent, "upgrade", runtime, {
      probePorts: false,
    });
    expect(gatewayPlan.restartServices).toEqual(["gateway"]);
    const beforeGateway = runtime.operations.length;
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(gatewayPlan, gatewayPlan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    expect(runtime.operations.slice(beforeGateway)).not.toContain(
      `bootout:${gatewayPlan.layout.labels.host}`,
    );
    expect(readCurrentReceipt(gatewayPlan.layout)?.runtimeReleases?.host.buildId).toBe(
      first.artifact.buildId,
    );
    const gatewayReceipt = readCurrentReceipt(gatewayPlan.layout);
    if (gatewayReceipt === undefined) throw new Error("Gateway upgrade receipt is missing.");

    const hostRoot = createArtifactFixture(fixture.root, "fixture-host-0003", {
      packagedNodeRuntime: true,
      fileOverrides: { "components/host/dist/main.js": "export const changed = true;\n" },
    });
    const hostIntent = parseInstallationIntent({
      ...fixture.intent,
      artifactRoot: hostRoot,
      nodeExecutable: join(hostRoot, "runtime", "node", "bin", "node"),
    });
    const hostPlan = await planDistribution(hostIntent, "upgrade", runtime, {
      probePorts: false,
    });
    expect(hostPlan.restartServices).toEqual(["host", "gateway", "naru"]);
    const beforeHost = runtime.operations.length;
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(hostPlan, hostPlan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    expect(runtime.operations.slice(beforeHost)).toContain(
      `bootout:${hostPlan.layout.labels.host}`,
    );
    expect(readCurrentReceipt(hostPlan.layout)?.runtimeReleases).toBeUndefined();

    const rollback = await planDistribution(hostIntent, "rollback", runtime, {
      targetReceiptId: gatewayReceipt.receiptId,
      probePorts: false,
    });
    expect(rollback.restartServices).toEqual(["host", "gateway", "naru"]);
    expect(rollback.runtimeReleases.host.buildId).toBe(first.artifact.buildId);
    expect(rollback.runtimeReleases.gateway.buildId).toBe("fixture-gateway-0002");
    const result = await executeMaintenanceRequest(
      stageMaintenanceHandoff(rollback, rollback.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    expect(result.status).toBe("completed");
    expect(readCurrentReceipt(rollback.layout)?.runtimeReleases).toMatchObject({
      host: { buildId: first.artifact.buildId },
      gateway: { buildId: "fixture-gateway-0002" },
      naru: { buildId: first.artifact.buildId },
    });
    expect(
      (
        await doctorDistribution(gatewayIntent, runtime, {
          codexDoctorReport: {
            checks: {
              installation: { status: "ok" },
              "auth.credentials": { status: "ok" },
              "config.load": { status: "ok" },
            },
          },
        })
      ).status,
    ).toBe("healthy");
  });

  it("restores a web-only upgrade failure without restarting the unaffected Host or Gateway", async () => {
    const fixture = createDistributionFixture({ packagedNodeRuntime: true });
    const runtime = new RecoveringFailureRuntime();
    const install = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(install, install.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    const first = readCurrentReceipt(install.layout);
    if (first === undefined) throw new Error("Fixture install receipt is missing.");
    const artifactRoot = createArtifactFixture(fixture.root, "fixture-web-fail-0002", {
      packagedNodeRuntime: true,
      fileOverrides: {
        "web-base/index.html": `${readFileSync(join(fixture.artifactRoot, "web-base/index.html"), "utf8")}<!-- web change -->\n`,
      },
    });
    const intent = parseInstallationIntent({
      ...fixture.intent,
      artifactRoot,
      nodeExecutable: join(artifactRoot, "runtime", "node", "bin", "node"),
    });
    const plan = await planDistribution(intent, "upgrade", runtime, { probePorts: false });
    expect(plan.restartServices).toEqual(["naru"]);
    runtime.failNextNaruReadiness();
    const before = runtime.operations.length;
    const result = await executeMaintenanceRequest(
      stageMaintenanceHandoff(plan, plan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    expect(result).toMatchObject({ status: "failed", recovery: "restored-previous" });
    expect(readCurrentReceipt(plan.layout)?.receiptId).toBe(first.receiptId);
    for (const service of ["host", "gateway"] as const) {
      expect(runtime.operations.slice(before)).not.toContain(
        `bootout:${plan.layout.labels[service]}`,
      );
      expect(runtime.operations.slice(before)).not.toContain(
        `bootstrap:${plan.layout.labels[service]}`,
      );
    }
    expect(runtime.operations.slice(before)).toContain(`bootstrap:${plan.layout.labels.naru}`);
  });

  it("permits only a settings-preserving legacy external-to-packaged runtime upgrade", async () => {
    const fixture = createDistributionFixture({ localSessionCliFeature: false });
    const runtime = new FakeWorkstationRuntime();
    const installPlan = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(installPlan, installPlan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    expect(existsSync(installPlan.layout.files.localSessionCliCredential)).toBe(false);

    const artifactRoot = createArtifactFixture(fixture.root, "fixture-packaged-migration", {
      packagedNodeRuntime: true,
    });
    const packagedIntent = parseInstallationIntent({
      ...fixture.intent,
      artifactRoot,
      nodeExecutable: join(artifactRoot, "runtime", "node", "bin", "node"),
    });
    const plan = await planDistribution(packagedIntent, "upgrade", runtime, {
      probePorts: false,
    });
    const migrationCheck = plan.checks.find((check) => check.id === "transaction.upgrade");
    expect(migrationCheck).toMatchObject({ status: "ok" });
    expect(migrationCheck?.actual).toContain("runtime external -> artifact");

    const changedSettingsPlan = await planDistribution(
      parseInstallationIntent({
        ...packagedIntent,
        canonicalBrowserOrigin: "https://changed.fixture.test:8443",
      }),
      "upgrade",
      runtime,
      { probePorts: false },
    );
    const blockedCheck = changedSettingsPlan.checks.find(
      (check) => check.id === "transaction.upgrade",
    );
    expect(blockedCheck).toMatchObject({ status: "blocked" });
    expect(blockedCheck?.actual).toContain("approved settings changed");

    const result = await executeMaintenanceRequest(
      stageMaintenanceHandoff(plan, plan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    expect(result).toMatchObject({ status: "completed", buildId: "fixture-packaged-migration" });
    expect(readCurrentReceipt(plan.layout)).toMatchObject({
      sequence: 2,
      operation: "upgrade",
      artifact: {
        buildId: "fixture-packaged-migration",
        nodeRuntime: { nodeVersion: "v24.22.1" },
      },
      intent: { nodeExecutable: plan.layout.runtime.nodeExecutable },
    });
    expect(existsSync(plan.layout.files.localSessionCliCredential)).toBe(true);
  });

  it("reconfigures Origin with an immutable superseding receipt and preserved VAPID keypair", async () => {
    const fixture = createDistributionFixture();
    const runtime = new FakeWorkstationRuntime();
    const installPlan = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    const installRequest = stageMaintenanceHandoff(installPlan, installPlan.planDigest, runtime);
    await executeMaintenanceRequest(installRequest, runtime, { inspectNative: () => [] });
    const first = readCurrentReceipt(installPlan.layout);
    if (first === undefined) throw new Error("Fixture install receipt is missing.");
    const firstVapid = parseEnv(
      readFileSync(installPlan.layout.files.naruEnvironment, "utf8"),
    ).NARU_VAPID_PUBLIC_KEY;
    const operationStart = runtime.operations.length;

    const changedIntent = parseInstallationIntent({
      ...fixture.intent,
      canonicalBrowserOrigin: "https://naru.fixture.test:9443",
    });
    const plan = await planDistribution(changedIntent, "reconfigure", runtime, {
      probePorts: false,
    });
    expect(plan.originTransition).toMatchObject({
      changed: true,
      portChanged: true,
      hostnameChanged: false,
      passkeyBootstrapRequired: false,
      pushResubscribeRequired: true,
    });
    expect(plan.checks.find((check) => check.id === "transaction.reconfigure")?.status).toBe("ok");
    const request = stageMaintenanceHandoff(plan, plan.planDigest, runtime);
    const result = await executeMaintenanceRequest(request, runtime, { inspectNative: () => [] });
    expect(result.status).toBe("completed");

    const current = readCurrentReceipt(plan.layout);
    expect(current).toMatchObject({
      sequence: 2,
      operation: "reconfigure",
      supersedesReceiptId: first.receiptId,
      intent: { canonicalBrowserOrigin: "https://naru.fixture.test:9443" },
    });
    expect(
      parseEnv(readFileSync(plan.layout.files.naruEnvironment, "utf8")).NARU_VAPID_PUBLIC_KEY,
    ).toBe(firstVapid);
    expect(readdirSync(plan.layout.directories.receipts)).toHaveLength(2);
    const reconfigureOperations = runtime.operations.slice(operationStart);
    expect(reconfigureOperations).not.toContain(`bootout:${plan.layout.labels.host}`);
    expect(reconfigureOperations).toContain(`bootout:${plan.layout.labels.maintenance}`);
    expect(reconfigureOperations).toContain(`bootstrap:${plan.layout.labels.maintenance}`);
    expect(reconfigureOperations).toContain(`bootout:${plan.layout.labels.gateway}`);
    expect(reconfigureOperations).toContain(`bootout:${plan.layout.labels.naru}`);
  });

  it("cleans fresh runtime jobs and RunAtLoad plists after a readiness failure", async () => {
    const fixture = createDistributionFixture();
    const runtime = new FailingNaruRuntime();
    const plan = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    const result = await executeMaintenanceRequest(
      stageMaintenanceHandoff(plan, plan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );

    expect(result).toMatchObject({
      status: "failed",
      recovery: "cleaned-fresh-install",
    });
    expect(readCurrentReceipt(plan.layout)).toBeUndefined();
    for (const service of ["host", "gateway", "naru"] as const) {
      expect(runtime.operations).toContain(`bootout:${plan.layout.labels[service]}`);
      expect(existsSync(plan.layout.launchAgentFiles[service])).toBe(false);
    }
  });

  it("restores the previous receipt configuration after a reconfigure readiness failure", async () => {
    const fixture = createDistributionFixture();
    const runtime = new RecoveringFailureRuntime();
    const installPlan = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(installPlan, installPlan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    const first = readCurrentReceipt(installPlan.layout);
    if (first === undefined) throw new Error("Fixture install receipt is missing.");

    const changedIntent = parseInstallationIntent({
      ...fixture.intent,
      canonicalBrowserOrigin: "https://recovery.fixture.test:9443",
    });
    const plan = await planDistribution(changedIntent, "reconfigure", runtime, {
      probePorts: false,
    });
    runtime.failNextNaruReadiness();
    const result = await executeMaintenanceRequest(
      stageMaintenanceHandoff(plan, plan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );

    expect(result).toMatchObject({ status: "failed", recovery: "restored-previous" });
    expect(readCurrentReceipt(plan.layout)?.receiptId).toBe(first.receiptId);
    expect(
      parseEnv(readFileSync(plan.layout.files.naruEnvironment, "utf8")).NARU_ALLOWED_ORIGINS,
    ).toBe(fixture.intent.canonicalBrowserOrigin);
  });

  it.each(["host", "gateway", "naru"] as const)(
    "does not bootstrap any recovery runtime after %s unloads but its PID stop is unconfirmed",
    async (service) => {
      const fixture = createDistributionFixture({ packagedNodeRuntime: true });
      class UnconfirmedStopRuntime extends FakeWorkstationRuntime {
        armed = false;
        override async stopAndWait(uid: number, label: string): Promise<void> {
          await super.stopAndWait(uid, label);
          if (this.armed && label.endsWith(`.${service}`)) {
            this.armed = false;
            throw new Error("Fixture label unloaded but prior PID is still alive.");
          }
        }
      }
      const runtime = new UnconfirmedStopRuntime();
      const install = await planDistribution(fixture.intent, "install", runtime, {
        probePorts: false,
      });
      expect(
        (
          await executeMaintenanceRequest(
            stageMaintenanceHandoff(install, install.planDigest, runtime),
            runtime,
            { inspectNative: () => [] },
          )
        ).status,
      ).toBe("completed");
      const previous = readCurrentReceipt(install.layout);
      const previousConfig = readFileSync(install.layout.files.hostConfig, "utf8");
      const root = createArtifactFixture(fixture.root, "fixture-unconfirmed-stop", {
        packagedNodeRuntime: true,
        fileOverrides: { "components/host/dist/main.js": "export const changed = true;\n" },
      });
      const intent = parseInstallationIntent({
        ...fixture.intent,
        artifactRoot: root,
        nodeExecutable: join(root, "runtime/node/bin/node"),
      });
      const plan = await planDistribution(intent, "upgrade", runtime, { probePorts: false });
      const request = stageMaintenanceHandoff(plan, plan.planDigest, runtime);
      const before = runtime.operations.length;
      runtime.armed = true;
      const result = await executeMaintenanceRequest(request, runtime, { inspectNative: () => [] });
      expect(result).toMatchObject({ status: "failed", recovery: "manual-required" });
      expect(runtime.serviceState(plan.layout.uid, plan.layout.labels[service])).toBe("unloaded");
      expect(
        runtime.operations
          .slice(before)
          .some(
            (operation) => operation.startsWith("bootstrap:") || operation.startsWith("kickstart:"),
          ),
      ).toBe(false);
      expect(readCurrentReceipt(plan.layout)?.receiptId).toBe(previous?.receiptId);
      expect(readFileSync(plan.layout.files.hostConfig, "utf8")).toBe(previousConfig);
    },
  );

  it("rolls back by superseding current state with an earlier immutable receipt", async () => {
    const fixture = createDistributionFixture();
    const runtime = new FakeWorkstationRuntime();
    const installPlan = await planDistribution(fixture.intent, "install", runtime, {
      probePorts: false,
    });
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(installPlan, installPlan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    const first = readCurrentReceipt(installPlan.layout);
    if (first === undefined) throw new Error("Fixture install receipt is missing.");

    const changedIntent = parseInstallationIntent({
      ...fixture.intent,
      canonicalBrowserOrigin: "https://other.fixture.test:9443",
    });
    const reconfigurePlan = await planDistribution(changedIntent, "reconfigure", runtime, {
      probePorts: false,
    });
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(reconfigurePlan, reconfigurePlan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    const second = readCurrentReceipt(reconfigurePlan.layout);
    if (second === undefined) throw new Error("Fixture reconfigure receipt is missing.");

    const rollbackPlan = await planDistribution(changedIntent, "rollback", runtime, {
      targetReceiptId: first.receiptId,
      probePorts: false,
    });
    expect(rollbackPlan.targetIntent.canonicalBrowserOrigin).toBe(
      fixture.intent.canonicalBrowserOrigin,
    );
    expect(rollbackPlan.checks.find((check) => check.id === "transaction.rollback")?.status).toBe(
      "ok",
    );
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(rollbackPlan, rollbackPlan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );

    const artifact = verifyDistributionArtifact(fixture.artifactRoot);
    const originalLayout = createInstanceLayout(fixture.intent, artifact.summary);
    expect(readCurrentReceipt(originalLayout)).toMatchObject({
      sequence: 3,
      operation: "rollback",
      supersedesReceiptId: second.receiptId,
      intent: { canonicalBrowserOrigin: fixture.intent.canonicalBrowserOrigin },
    });
    expect(readdirSync(originalLayout.directories.receipts)).toHaveLength(3);
  });

  it("migrates a legacy root Naru receipt to /naru and rolls back to root deterministically", async () => {
    const fixture = createDistributionFixture();
    const legacyRaw: Record<string, unknown> = { ...fixture.intent };
    delete legacyRaw.naruAppBasePath;
    const legacyIntent = parseInstallationIntent(legacyRaw);
    const runtime = new FakeWorkstationRuntime();

    const installPlan = await planDistribution(legacyIntent, "install", runtime, {
      probePorts: false,
    });
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(installPlan, installPlan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    const legacyReceipt = readCurrentReceipt(installPlan.layout);
    if (legacyReceipt === undefined) throw new Error("Legacy root receipt is missing.");
    expect(legacyReceipt.intent.naruAppBasePath).toBeUndefined();
    expect(legacyReceipt.webRelease.appBasePath).toBe("/");
    expect(parseEnv(readFileSync(installPlan.layout.files.naruEnvironment, "utf8"))).toMatchObject({
      NARU_APP_BASE_PATH: "/",
    });

    const migrationPlan = await planDistribution(fixture.intent, "reconfigure", runtime, {
      probePorts: false,
    });
    expect(migrationPlan.layout.appBasePath).toBe("/naru");
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(migrationPlan, migrationPlan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    expect(
      JSON.parse(readFileSync(migrationPlan.layout.files.gatewayConfig, "utf8")),
    ).toMatchObject({ appRegistrations: [{ appId: "naru", routePrefix: "/naru" }] });
    expect(
      parseEnv(readFileSync(migrationPlan.layout.files.naruEnvironment, "utf8")),
    ).toMatchObject({ NARU_APP_BASE_PATH: "/naru" });

    const migratedReceipt = readCurrentReceipt(migrationPlan.layout);
    if (migratedReceipt === undefined) throw new Error("Migrated receipt is missing.");
    expect(migratedReceipt.webRelease.appBasePath).toBe("/naru");
    const rollbackPlan = await planDistribution(fixture.intent, "rollback", runtime, {
      targetReceiptId: legacyReceipt.receiptId,
      probePorts: false,
    });
    expect(rollbackPlan.layout.appBasePath).toBe("/");
    await executeMaintenanceRequest(
      stageMaintenanceHandoff(rollbackPlan, rollbackPlan.planDigest, runtime),
      runtime,
      { inspectNative: () => [] },
    );
    expect(JSON.parse(readFileSync(rollbackPlan.layout.files.gatewayConfig, "utf8"))).toMatchObject(
      { appRegistrations: [{ appId: "naru", routePrefix: "/" }] },
    );
    expect(parseEnv(readFileSync(rollbackPlan.layout.files.naruEnvironment, "utf8"))).toMatchObject(
      { NARU_APP_BASE_PATH: "/" },
    );
    expect(readCurrentReceipt(rollbackPlan.layout)).toMatchObject({
      operation: "rollback",
      supersedesReceiptId: migratedReceipt.receiptId,
      intent: { canonicalBrowserOrigin: fixture.intent.canonicalBrowserOrigin },
    });
    expect(readCurrentReceipt(rollbackPlan.layout)?.intent.naruAppBasePath).toBeUndefined();
  });
});

class FailingNaruRuntime extends FakeWorkstationRuntime {
  override async waitForHttpReady(): Promise<void> {
    await Promise.resolve();
    throw new Error("fixture Naru readiness failure");
  }
}

class RecoveringFailureRuntime extends FakeWorkstationRuntime {
  #failNext = false;

  failNextNaruReadiness(): void {
    this.#failNext = true;
  }

  override async waitForHttpReady(): Promise<void> {
    await Promise.resolve();
    if (!this.#failNext) return;
    this.#failNext = false;
    throw new Error("fixture one-shot Naru readiness failure");
  }
}
