import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionView } from "@naru/contracts/durable-session/v0";
import {
  createIntegrationBootstrap,
  deriveIntegrationBootstrapKey,
} from "@naru/durable-session-integration";
import { describe, expect, it } from "vitest";
import { NaruRepository } from "../src/database.js";
import type { DurableHostConfig } from "../src/durable-session-host-client.js";
import type { PaneLaunchResolver } from "../src/launch-profiles.js";
import {
  ANTIGRAVITY_INTEGRATION_SPEC,
  CLAUDE_INTEGRATION_SPEC,
  type HookedAgentIntegrationSpec,
  NaruAntigravityIntegration,
  NaruClaudeIntegration,
} from "../src/integrations/claude/port.js";

const CREDENTIAL = "naru-claude-fixture-credential-0123456789abcdef";

describe("Naru-owned Claude Host integration", () => {
  it("projects a Host-signed current runtime through redacted hook activity", () => {
    const fixture = integrationFixture();
    try {
      const bindingId = randomUUID();
      const pending = fixture.repository.preparePaneSessionOperation(
        fixture.paneId,
        "create",
        null,
        bindingId,
      );
      const session = sessionView();
      const bootstrap = fixture.bootstrap(bindingId, session);
      expect(fixture.integration.launch(bootstrap)).toEqual({
        executable: "/fixture/claude",
        args: ["--settings", "fixture"],
      });
      expect(() => fixture.integration.launch(bootstrap)).toThrow(/consumed/);
      expect(
        fixture.integration.acceptHook(bootstrap, {
          type: "session-start",
          sessionId: "claude-session-1",
          cwd: "/safe/project",
        }),
      ).toBe(true);
      fixture.repository.completePaneSessionOperation(
        fixture.paneId,
        "create",
        pending.operationKey as string,
        session,
      );
      fixture.integration.bindRuntime(fixture.paneId, session);
      for (const [type, expected] of [
        ["turn-start", "running"],
        ["interaction-required", "interaction-required"],
        ["turn-running", "running"],
        ["turn-completed", "completed"],
      ] as const) {
        expect(
          fixture.integration.acceptHook(bootstrap, {
            type,
            sessionId: "claude-session-1",
            cwd: "/safe/project",
          }),
        ).toBe(true);
        expect(fixture.repository.getPaneContext(fixture.paneId)?.pane.activity.state).toBe(
          expected,
        );
      }
      expect(fixture.repository.getPaneContext(fixture.paneId)?.pane.activity.runtimeId).toBe(
        session.runtimeId,
      );
    } finally {
      fixture.repository.close();
    }
  });

  it("stores the conversation a Host-signed runtime reports before and after binding", () => {
    const fixture = integrationFixture();
    try {
      const bindingId = randomUUID();
      const pending = fixture.repository.preparePaneSessionOperation(
        fixture.paneId,
        "create",
        null,
        bindingId,
      );
      const session = sessionView();
      const bootstrap = fixture.bootstrap(bindingId, session);
      fixture.integration.launch(bootstrap);
      const started = "33333333-3333-4333-8333-333333333333";
      const cleared = "44444444-4444-4444-8444-444444444444";
      // SessionStart can arrive while the Host create is still pending; it is replayed on bind.
      expect(
        fixture.integration.acceptHook(bootstrap, {
          type: "session-start",
          sessionId: started,
          cwd: "/safe/project",
        }),
      ).toBe(true);
      expect(fixture.repository.getPaneContext(fixture.paneId)?.pane.claudeSessionId).toBeNull();
      fixture.repository.completePaneSessionOperation(
        fixture.paneId,
        "create",
        pending.operationKey as string,
        session,
      );
      fixture.integration.bindRuntime(fixture.paneId, session);
      expect(fixture.repository.getPaneContext(fixture.paneId)?.pane.claudeSessionId).toBe(started);
      expect(
        fixture.integration.acceptHook(bootstrap, {
          type: "session-start",
          sessionId: cleared,
          cwd: "/elsewhere",
        }),
      ).toBe(false);
      expect(
        fixture.integration.acceptHook(bootstrap, {
          type: "session-start",
          sessionId: cleared,
          cwd: "/safe/project",
        }),
      ).toBe(true);
      expect(fixture.repository.getPaneContext(fixture.paneId)?.pane.claudeSessionId).toBe(cleared);
    } finally {
      fixture.repository.close();
    }
  });

  it("rejects stale binding, wrong cwd, signature and session generation", () => {
    const fixture = integrationFixture();
    try {
      const bindingId = randomUUID();
      const pending = fixture.repository.preparePaneSessionOperation(
        fixture.paneId,
        "create",
        null,
        bindingId,
      );
      const session = sessionView();
      const bootstrap = fixture.bootstrap(bindingId, session);
      fixture.integration.launch(bootstrap);
      fixture.repository.completePaneSessionOperation(
        fixture.paneId,
        "create",
        pending.operationKey as string,
        session,
      );
      fixture.integration.bindRuntime(fixture.paneId, session);
      const event = {
        type: "turn-start" as const,
        sessionId: "claude-session-1",
        cwd: "/safe/project",
      };
      expect(fixture.integration.acceptHook(bootstrap, { ...event, cwd: "/safe/other" })).toBe(
        false,
      );
      expect(fixture.integration.acceptHook(`${bootstrap}x`, event)).toBe(false);
      expect(
        fixture.integration.acceptHook(
          fixture.bootstrap(bindingId, { ...session, runtimeId: randomUUID() }),
          event,
        ),
      ).toBe(false);
      fixture.integration.disposeRuntime(fixture.paneId, session.runtimeId as string);
      fixture.repository.deletePaneSessionLink(fixture.paneId);
      expect(fixture.integration.acceptHook(bootstrap, event)).toBe(false);
    } finally {
      fixture.repository.close();
    }
  });

  it("binds an Antigravity runtime and follows its resumed conversation", () => {
    const fixture = integrationFixture("antigravity");
    try {
      expect(fixture.integration.descriptor("binding")).toEqual({
        kind: "antigravity",
        config: { policyRef: "naru-antigravity-v0", bindingId: "binding" },
      });
      const bindingId = randomUUID();
      const pending = fixture.repository.preparePaneSessionOperation(
        fixture.paneId,
        "create",
        null,
        bindingId,
      );
      const session = sessionView();
      // A Claude-signed bootstrap for the same binding cannot launch or report for this Pane.
      expect(() =>
        fixture.integration.launch(fixture.bootstrap(bindingId, session, CLAUDE_INTEGRATION_SPEC)),
      ).toThrow(/binding mismatch/);
      const bootstrap = fixture.bootstrap(bindingId, session);
      expect(fixture.integration.launch(bootstrap)).toEqual({
        executable: "/fixture/claude",
        args: ["--settings", "fixture"],
      });
      const conversation = "88888888-8888-4888-8888-888888888888";
      // `agy --conversation` reports no SessionStart; the first turn arrives before binding.
      expect(
        fixture.integration.acceptHook(bootstrap, {
          type: "turn-start",
          sessionId: conversation,
          cwd: "/safe/project",
        }),
      ).toBe(true);
      fixture.repository.completePaneSessionOperation(
        fixture.paneId,
        "create",
        pending.operationKey as string,
        session,
      );
      fixture.integration.bindRuntime(fixture.paneId, session);
      const pane = () => fixture.repository.getPaneContext(fixture.paneId)?.pane;
      expect(pane()?.antigravitySessionId).toBe(conversation);
      expect(pane()?.activity.state).toBe("running");
      expect(
        fixture.integration.acceptHook(bootstrap, {
          type: "turn-completed",
          sessionId: conversation,
          cwd: "/safe/project",
        }),
      ).toBe(true);
      expect(pane()?.activity.state).toBe("completed");
      expect(
        fixture.integration.acceptHook(
          fixture.bootstrap(bindingId, session, CLAUDE_INTEGRATION_SPEC),
          { type: "turn-start", sessionId: conversation, cwd: "/safe/project" },
        ),
      ).toBe(false);
    } finally {
      fixture.repository.close();
    }
  });

  it("retains a Host runtime across Naru integration reinitialization", () => {
    const fixture = integrationFixture();
    try {
      const bindingId = randomUUID();
      const pending = fixture.repository.preparePaneSessionOperation(
        fixture.paneId,
        "create",
        null,
        bindingId,
      );
      const session = sessionView();
      const bootstrap = fixture.bootstrap(bindingId, session);
      fixture.integration.launch(bootstrap);
      fixture.repository.completePaneSessionOperation(
        fixture.paneId,
        "create",
        pending.operationKey as string,
        session,
      );
      fixture.integration.bindRuntime(fixture.paneId, session);
      fixture.integration.acceptHook(bootstrap, {
        type: "session-start",
        sessionId: "claude-session-1",
        cwd: "/safe/project",
      });
      fixture.integration.acceptHook(bootstrap, {
        type: "turn-start",
        sessionId: "claude-session-1",
        cwd: "/safe/project",
      });
      expect(fixture.repository.getPaneContext(fixture.paneId)?.pane.activity.state).toBe(
        "running",
      );
      const restarted = new NaruClaudeIntegration(
        fixture.repository,
        fixture.config,
        fixture.launchProfiles,
      );
      restarted.bindRuntime(fixture.paneId, session);
      expect(
        restarted.acceptHook(bootstrap, {
          type: "turn-completed",
          sessionId: "claude-session-1",
          cwd: "/safe/project",
        }),
      ).toBe(true);
      expect(fixture.repository.getPaneContext(fixture.paneId)?.pane.activity.state).toBe(
        "completed",
      );
    } finally {
      fixture.repository.close();
    }
  });
});

function integrationFixture(kind: "claude" | "antigravity" = "claude") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "naru-claude-port-")));
  const credentialDirectory = join(root, "credentials");
  mkdirSync(credentialDirectory, { mode: 0o700 });
  const credentialFile = join(credentialDirectory, "naru");
  writeFileSync(credentialFile, `${CREDENTIAL}\n`, { mode: 0o600 });
  chmodSync(credentialFile, 0o600);
  const repository = new NaruRepository(":memory:", {
    sessionOwner: "durable-host",
    defaultAgentPaneKind: "claude",
  });
  const project = repository.createProject("/safe/project", "project");
  const workspace = repository.getWorkspace(project.id);
  const pane =
    kind === "claude"
      ? workspace.panes.find((candidate) => candidate.kind === "claude")
      : repository.createPane(project.id, {
          kind: "antigravity",
          workspaceVersion: workspace.version,
          targetPaneId: workspace.activePaneId,
          direction: "horizontal",
        });
  if (pane === undefined) throw new Error("Fixture agent Pane is missing.");
  const spec = kind === "claude" ? CLAUDE_INTEGRATION_SPEC : ANTIGRAVITY_INTEGRATION_SPEC;
  const config: DurableHostConfig = {
    owner: "durable-host",
    socketPath: "/safe/host.sock",
    credentialFile,
    appId: "naru-claude",
    subject: "local-owner",
    callerTtlMs: 60_000,
    idempotencyTtlMs: 30_000,
    profileIds: [spec.profileId],
    roots: [{ rootId: "safe", path: "/safe" }],
  };
  const launchProfiles = {
    resolve: () => ({
      file: "/fixture/claude",
      args: ["--settings", "fixture"],
      environment: {},
    }),
  } satisfies PaneLaunchResolver;
  const integration =
    kind === "claude"
      ? new NaruClaudeIntegration(repository, config, launchProfiles, () => 1_000)
      : new NaruAntigravityIntegration(repository, config, launchProfiles, () => 1_000);
  return {
    repository,
    paneId: pane.id,
    config,
    launchProfiles,
    integration,
    bootstrap: (
      bindingId: string,
      session: SessionView,
      signed: HookedAgentIntegrationSpec = spec,
    ) =>
      createIntegrationBootstrap(
        {
          version: 0,
          appId: config.appId,
          subject: config.subject,
          sessionId: session.sessionId,
          runtimeId: session.runtimeId as string,
          profileId: signed.profileId,
          cwd: { rootId: "safe", relativePath: "project" },
          integration: {
            kind: signed.kind,
            config: { policyRef: signed.policyRef, bindingId },
          },
          issuedAtMs: 1_000,
        },
        deriveIntegrationBootstrapKey(CREDENTIAL),
      ),
  };
}

function sessionView(): SessionView {
  return {
    sessionId: randomUUID(),
    lifecycle: "running",
    sessionRevision: 1,
    runtimeId: randomUUID(),
    terminal: { cols: 100, rows: 30 },
    controllerAttachmentId: null,
    controllerGeneration: 0,
    nextSequence: 0,
    command: { kind: "profile", profileId: "claude-code", rootId: "safe" },
    createdAtMs: 1_000,
    updatedAtMs: 1_000,
  };
}
