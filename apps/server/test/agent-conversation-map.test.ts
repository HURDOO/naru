import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Actor, AgentSession } from "@naru/contracts/naru-agent/v1";
import { AgentSocketServer } from "../src/agent-platform/agent-socket.js";
import { AgentPlatformCore } from "../src/agent-platform/core.js";
import { AGENT_TOOLS } from "../src/agent-platform/tools.js";
import { NaruRepository } from "../src/database.js";

const HUMAN: Actor = { kind: "human" };
const SYSTEM: Actor = { kind: "system" };

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/**
 * blog with an orchestrator (and its Pane), shop with a worker; the person's own Claude Pane in
 * shop and Codex Pane in blog, both with Naru's Pane tools; a plain terminal Pane.
 */
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "naru-conversation-map-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const repository = new NaruRepository(":memory:");
  cleanups.push(() => repository.close());
  const blog = repository.createProject("/tmp/naru-map-blog", "blog");
  const shop = repository.createProject("/tmp/naru-map-shop", "shop");
  const core = new AgentPlatformCore(repository.agentPlatform);
  let ordinal = 0;
  const key = () => `78000000-0000-4000-8000-${String(++ordinal).padStart(12, "0")}`;
  const register = (projectId: string, role: AgentSession["role"], roleLine?: string) => {
    const id = core.registerAgentSession(
      { actor: HUMAN, idempotencyKey: key() },
      {
        projectId,
        role,
        runtime: "claude",
        native: false,
        observation: "transcript",
        conversationWriter: "orchestrator",
        ...(roleLine === undefined ? {} : { roleLine }),
      },
    ).id;
    core.updateAgentRuntimeState(SYSTEM, { agentSessionId: id, status: "idle" });
    return id;
  };
  const pane = (projectId: string, kind: "claude" | "codex" | "terminal") => {
    const workspace = repository.getWorkspace(projectId);
    return repository.createPane(projectId, {
      kind,
      workspaceVersion: workspace.version,
      targetPaneId: workspace.panes[0]?.id ?? null,
      direction: "horizontal",
    });
  };
  const orchestrator = register(blog.id, "project-orchestrator");
  const worker = register(shop.id, "worker", "결제 화면 고치기");
  // The orchestrator runs in a Pane of its own: that Pane is not the person's conversation.
  const orchestratorPane = pane(blog.id, "claude");
  repository.agentPlatform.bindAgentPane(
    orchestrator,
    orchestratorPane.id,
    new Date().toISOString(),
  );
  repository.setPaneStatus(orchestratorPane.id, "running");
  const shopClaude = pane(shop.id, "claude");
  const blogCodex = pane(blog.id, "codex");
  // A Pane is a conversation once it has run; the projects' first Codex Panes never started.
  repository.setPaneStatus(shopClaude.id, "running");
  repository.setPaneStatus(blogCodex.id, "running");
  repository.setPaneStatus(pane(blog.id, "terminal").id, "running");
  const server = new AgentSocketServer(directory, core);
  const asPane = (paneId: string) => {
    const capability = core.issuePaneCapability(SYSTEM, paneId);
    return async (tool: string, args: Record<string, unknown>) =>
      JSON.parse(
        JSON.stringify(
          await server.handle(JSON.stringify({ version: 1, capability, tool, arguments: args })),
        ),
      ) as { ok: boolean; code?: string; message?: string; result?: Record<string, unknown> };
  };
  const tool = (name: string) => AGENT_TOOLS.find((candidate) => candidate.name === name)!;
  const asAgent = (agentSessionId: string) => ({
    actor: { kind: "agent" as const, agentSessionId },
    idempotencyKey: key(),
  });
  return {
    repository,
    core,
    blog,
    shop,
    orchestrator,
    worker,
    shopClaude,
    blogCodex,
    asPane,
    tool,
    asAgent,
    key,
  };
}

describe("the conversation map (AP-D080)", () => {
  it("names the person's own Claude and Codex Panes with words no agent has", () => {
    const f = fixture();
    const panes = f.core.listPaneConversations(HUMAN);
    // The projects' first Codex Panes never ran and the terminal is no agent: not conversations.
    expect(panes.map((pane) => [pane.paneId, pane.kind, pane.projectId])).toEqual([
      [f.shopClaude.id, "claude", f.shop.id],
      [f.blogCodex.id, "codex", f.blog.id],
    ]);
    expect(panes[0]!.title).toBe(f.shopClaude.title);
    const agentWords = [f.orchestrator, f.worker].map(
      (id) => f.core.getAgentSession(HUMAN, id).nameWord,
    );
    const words = [...agentWords, ...panes.map((pane) => pane.nameWord)];
    expect(new Set(words).size).toBe(4);
    // Names stay; a Pane that goes away gives its word back.
    expect(f.core.listPaneConversations(HUMAN).map((pane) => pane.nameWord)).toEqual(
      panes.map((pane) => pane.nameWord),
    );
    const workspace = f.repository.getWorkspace(f.blog.id);
    f.repository.deletePane(f.blogCodex.id, workspace.version);
    expect(f.core.listPaneConversations(HUMAN).map((pane) => pane.paneId)).toEqual([
      f.shopClaude.id,
    ]);
  });

  it("shows each conversation's role line, work place and state to agents and Panes", async () => {
    const f = fixture();
    const shop = f.asPane(f.shopClaude.id);
    // The agent in the person's Pane writes what it is for after their first request.
    expect(await shop("set_my_role", { role_line: "배포 준비" })).toMatchObject({
      ok: true,
      result: { role_line: "배포 준비" },
    });
    const map = (await shop("list_conversations", {})).result as {
      you: string;
      conversations: { name: string; kind: string; roleLine: string | null; workPlace: string }[];
    };
    const shopWord = f.core
      .listPaneConversations(HUMAN)
      .find((pane) => pane.paneId === f.shopClaude.id)!.nameWord;
    expect(map.you).toBe(`shop-${shopWord}`);
    expect(map.conversations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "person-pane", name: map.you, roleLine: "배포 준비" }),
        expect.objectContaining({ kind: "agent", roleLine: "결제 화면 고치기", workPlace: "shop" }),
        expect.objectContaining({ kind: "agent", role: "project-orchestrator", workPlace: "blog" }),
      ]),
    );
    expect(map.conversations).toHaveLength(4);

    // A managed agent reads its own project's map only.
    const seen = (await f
      .tool("list_conversations")
      .run(f.core, { kind: "agent", agentSessionId: f.worker }, {}, undefined)) as {
      name: string;
    }[];
    expect(seen.map((entry) => entry.name).sort()).toEqual(
      [`shop-${shopWord}`, `shop-${f.core.getAgentSession(HUMAN, f.worker).nameWord}`].sort(),
    );

    // The person edits any role line from the map.
    f.core.setRoleLine(HUMAN, { agentSessionId: f.orchestrator }, "blog 총괄");
    f.core.setRoleLine(HUMAN, { paneId: f.shopClaude.id }, null);
    expect(f.core.getAgentSession(HUMAN, f.orchestrator).roleLine).toBe("blog 총괄");
    expect(
      f.core.listPaneConversations(HUMAN).find((pane) => pane.paneId === f.shopClaude.id)!.roleLine,
    ).toBeNull();
    expect(() =>
      f.core.setRoleLine(
        { kind: "agent", agentSessionId: f.worker },
        { paneId: f.shopClaude.id },
        "x",
      ),
    ).toThrow();
  });

  it("lets conversations talk by name; what reaches a person's Pane waits for the person", async () => {
    const f = fixture();
    const [shopPane, blogPane] = f.core.listPaneConversations(HUMAN);
    const shop = f.asPane(f.shopClaude.id);

    // Pane to Pane: it waits over the other Pane, nothing else happens.
    const said = await shop("talk_to_agent", {
      agent: blogPane!.nameWord,
      text: "배포 주소 알려줘",
    });
    expect(said).toMatchObject({ ok: true, result: { status: "pending" } });
    const [waiting] = f.core.listPendingPaneMessages(HUMAN);
    expect(waiting).toMatchObject({
      paneId: f.blogCodex.id,
      fromName: `shop-${shopPane!.nameWord}`,
      fromPaneId: f.shopClaude.id,
      text: "배포 주소 알려줘",
    });
    expect(
      f.core.listPaneConversations(HUMAN).find((pane) => pane.paneId === f.blogCodex.id)!
        .waitingMessages,
    ).toBe(1);
    // Pane to a managed agent: still a handover the person sends (AP-D075).
    const workerWord = f.core.getAgentSession(HUMAN, f.worker).nameWord!;
    expect(await shop("talk_to_agent", { agent: workerWord, text: "진행 어때?" })).toMatchObject({
      ok: true,
      result: { status: "pending", handover_id: expect.any(String) as string },
    });
    expect(f.core.listPendingHandovers(HUMAN)).toHaveLength(1);
    expect((await shop("talk_to_agent", { agent: shopPane!.nameWord, text: "나" })).ok).toBe(false);
    expect((await shop("talk_to_agent", { agent: "nobody", text: "x" })).code).toBe(
      "AGENT_NOT_FOUND",
    );

    // A managed agent to a person's Pane in its project; the person puts it in once.
    const context = f.asAgent(f.worker);
    const message = f.core.talkToPane(context, {
      pane: `shop-${shopPane!.nameWord}`,
      text: "다 됐어요",
    });
    // A retry with the same key says it once; the word alone names the same Pane.
    expect(
      f.core.talkToPane(context, { pane: `shop-${shopPane!.nameWord}`, text: "다 됐어요" }).id,
    ).toBe(message.id);
    expect(
      f.core.talkToPane(f.asAgent(f.worker), { pane: shopPane!.nameWord, text: "하나 더" }).paneId,
    ).toBe(f.shopClaude.id);
    expect(message).toMatchObject({ paneId: f.shopClaude.id, fromAgentSessionId: f.worker });
    expect(() =>
      f.core.talkToPane(f.asAgent(f.worker), { pane: blogPane!.nameWord, text: "다른 프로젝트" }),
    ).toThrow(/outside/);
    expect(f.core.decidePaneMessage(HUMAN, message.id, "put").status).toBe("put");
    expect(() => f.core.decidePaneMessage(HUMAN, message.id, "dropped")).toThrow(/already/);
    expect(f.core.decidePaneMessage(HUMAN, waiting!.id, "dropped").status).toBe("dropped");
    expect(f.core.listPendingPaneMessages(HUMAN).map((item) => item.text)).toEqual(["하나 더"]);
    expect(() => f.core.decidePaneMessage(context.actor, waiting!.id, "put")).toThrow();
  });
});
