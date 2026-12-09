import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { DATABASE_MIGRATIONS, runDatabaseMigrations } from "../src/database.js";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const CODEX = "22222222-2222-4222-8222-222222222222";
const MINE = "33333333-3333-4333-8333-333333333333";
const AGENT = "44444444-4444-4444-8444-444444444444";
const PROCESS = "55555555-5555-4555-8555-555555555555";
const NOW = "2026-12-09T00:00:00.000Z";
const VIEW = '{"selectedDocumentPath":null,"navigationOpen":true,"expandedDirectories":[]}';

/** Every table whose rows point at a Pane, as the v36 rebuild must keep them. */
const POINTING = [
  "pane_session_links",
  "agent_pane_conversations",
  "agent_pane_messages",
  "agent_pane_capabilities",
  "agent_pane_handovers",
] as const;

describe("Antigravity Pane migration (v36, main's T76 on this line, AP-D093)", () => {
  it("accepts an Antigravity Pane and keeps every row that points at a Pane", () => {
    const database = new Database(":memory:");
    database.pragma("foreign_keys = ON");
    try {
      runDatabaseMigrations(
        database,
        DATABASE_MIGRATIONS.filter((migration) => migration.version < 36),
      );
      seedVersion35(database);
      expect(() => insertAntigravityPane(database)).toThrow(/CHECK constraint failed/);
      const panesBefore = database.prepare("SELECT * FROM panes ORDER BY id").all();
      const before = Object.fromEntries(
        POINTING.map((table) => [table, database.prepare(`SELECT * FROM ${table}`).all()]),
      );
      for (const table of POINTING) expect(before[table]).toHaveLength(1);

      runDatabaseMigrations(database);
      runDatabaseMigrations(database);

      expect(
        database
          .prepare("SELECT * FROM panes ORDER BY id")
          .all()
          .map((row) => {
            const { antigravity_session_id: antigravity, ...rest } = row as Record<string, unknown>;
            expect(antigravity).toBeNull();
            return rest;
          }),
      ).toEqual(panesBefore);
      for (const table of POINTING) {
        expect(database.prepare(`SELECT * FROM ${table}`).all()).toEqual(before[table]);
      }
      expect(
        database.prepare("SELECT pane_id FROM agent_sessions WHERE id = ?").get(AGENT),
      ).toEqual({ pane_id: CODEX });
      expect(
        database.prepare("SELECT pane_id FROM agent_shared_processes WHERE id = ?").get(PROCESS),
      ).toEqual({ pane_id: MINE });
      expect(database.pragma("foreign_key_check")).toEqual([]);
      expect(
        database.prepare("SELECT name FROM sqlite_temp_master WHERE name LIKE 'retained_%'").all(),
      ).toEqual([]);

      insertAntigravityPane(database);
      database
        .prepare("UPDATE panes SET antigravity_session_id = 'conversation-1' WHERE id = ?")
        .run("agy-pane");
      expect(
        database
          .prepare("SELECT kind, antigravity_session_id FROM panes WHERE id = ?")
          .get("agy-pane"),
      ).toEqual({ kind: "antigravity", antigravity_session_id: "conversation-1" });

      // The foreign keys still act on the rebuilt table.
      database.prepare("DELETE FROM panes WHERE id = ?").run(MINE);
      for (const table of POINTING.filter((name) => name !== "pane_session_links")) {
        expect(database.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
      }
      expect(
        database.prepare("SELECT pane_id FROM agent_shared_processes WHERE id = ?").get(PROCESS),
      ).toEqual({ pane_id: null });
    } finally {
      database.close();
    }
  });
});

function insertAntigravityPane(database: Database.Database): void {
  database
    .prepare(
      `INSERT INTO panes
        (id, project_id, kind, title, launch_profile, status, created_at, updated_at)
       VALUES ('agy-pane', ?, 'antigravity', 'Antigravity', 'antigravity', 'stopped', ?, ?)`,
    )
    .run(PROJECT, NOW, NOW);
}

function seedVersion35(database: Database.Database): void {
  database
    .prepare(
      `INSERT INTO project_groups (id, name, kind, created_at, updated_at)
       VALUES (?, 'fixture', 'standalone', ?, ?)`,
    )
    .run(PROJECT, NOW, NOW);
  database
    .prepare(
      `INSERT INTO projects (id, name, real_path, group_id, created_at, updated_at)
       VALUES (?, 'fixture', '/tmp/fixture', ?, ?, ?)`,
    )
    .run(PROJECT, PROJECT, NOW, NOW);
  const insertPane = database.prepare(
    `INSERT INTO panes
      (id, project_id, kind, title, launch_profile, status, claude_session_id, custom_title,
       view_state_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'stopped', ?, ?, ?, ?, ?)`,
  );
  insertPane.run(
    CODEX,
    PROJECT,
    "codex",
    "Main Codex",
    "codex-main",
    null,
    "내 Codex",
    VIEW,
    NOW,
    NOW,
  );
  insertPane.run(MINE, PROJECT, "claude", "My Claude", "claude-code", "c1", null, VIEW, NOW, NOW);
  database
    .prepare(
      `INSERT INTO pane_session_links (pane_id, session_id, state, created_at, updated_at)
       VALUES (?, 'session-fixture', 'linked', ?, ?)`,
    )
    .run(CODEX, NOW, NOW);
  database
    .prepare(
      `INSERT INTO agent_sessions
        (id, project_id, role, runtime, native, observation, conversation_writer, status,
         pane_id, created_at, updated_at)
       VALUES (?, ?, 'worker', 'codex', 0, 'pty', 'tui', 'idle', ?, ?, ?)`,
    )
    .run(AGENT, PROJECT, CODEX, NOW, NOW);
  database
    .prepare(
      `INSERT INTO agent_shared_processes
        (id, project_id, purpose, command, ports_json, keep, pane_id, status, created_at,
         updated_at)
       VALUES (?, ?, 'dev server', 'pnpm dev', '[5173]', 'keep', ?, 'running', ?, ?)`,
    )
    .run(PROCESS, PROJECT, MINE, NOW, NOW);
  database
    .prepare(
      `INSERT INTO agent_pane_conversations (pane_id, name_word, role_line, created_at, updated_at)
       VALUES (?, 'maple', 'my own Claude', ?, ?)`,
    )
    .run(MINE, NOW, NOW);
  database
    .prepare(
      `INSERT INTO agent_pane_messages
        (id, pane_id, from_name, from_agent_session_id, from_pane_id, text, status, created_at)
       VALUES ('message-1', ?, 'river', ?, ?, 'preview on :43108', 'pending', ?)`,
    )
    .run(MINE, AGENT, CODEX, NOW);
  database
    .prepare(
      `INSERT INTO agent_pane_capabilities (digest, pane_id, created_at)
       VALUES ('digest-fixture', ?, ?)`,
    )
    .run(MINE, NOW);
  database
    .prepare(
      `INSERT INTO agent_pane_handovers (id, pane_id, kind, project_id, text, status, created_at)
       VALUES ('handover-1', ?, 'say', ?, 'hand this over', 'pending', ?)`,
    )
    .run(MINE, PROJECT, NOW);
}
