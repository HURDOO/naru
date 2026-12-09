import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { DATABASE_MIGRATIONS, runDatabaseMigrations } from "../src/database.js";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const CODEX = "22222222-2222-4222-8222-222222222222";
const TERMINAL = "33333333-3333-4333-8333-333333333333";
const AGENT = "44444444-4444-4444-8444-444444444444";
const PROCESS = "55555555-5555-4555-8555-555555555555";
const NOW = "2026-12-06T00:00:00.000Z";

describe("browser Pane migration (v27, AP-D054)", () => {
  it("accepts a browser Pane and keeps every row that points at a Pane", () => {
    const database = new Database(":memory:");
    database.pragma("foreign_keys = ON");
    try {
      runDatabaseMigrations(
        database,
        DATABASE_MIGRATIONS.filter((migration) => migration.version < 27),
      );
      seedVersion26(database);
      expect(() => insertBrowserPane(database)).toThrow(/CHECK constraint failed/);
      const panesBefore = database.prepare("SELECT * FROM panes ORDER BY id").all();
      const linksBefore = database.prepare("SELECT * FROM pane_session_links").all();

      runDatabaseMigrations(database);
      runDatabaseMigrations(database);

      // Later migrations keep the rows; v36 only adds an empty Antigravity column.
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
      expect(database.prepare("SELECT * FROM pane_session_links").all()).toEqual(linksBefore);
      expect(linksBefore).toHaveLength(1);
      expect(
        database.prepare("SELECT pane_id FROM agent_sessions WHERE id = ?").get(AGENT),
      ).toEqual({ pane_id: CODEX });
      expect(
        database.prepare("SELECT pane_id FROM agent_shared_processes WHERE id = ?").get(PROCESS),
      ).toEqual({ pane_id: TERMINAL });
      expect(
        database
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'panes'")
          .all()
          .map((row) => (row as { name: string }).name),
      ).toContain("panes_project_id");
      expect(database.pragma("foreign_key_check")).toEqual([]);
      expect(
        database.prepare("SELECT name FROM sqlite_temp_master WHERE name LIKE 'retained_%'").all(),
      ).toEqual([]);

      insertBrowserPane(database);
      expect(database.prepare("SELECT kind FROM panes WHERE id = 'browser-pane'").get()).toEqual({
        kind: "browser",
      });

      // The foreign keys still act on the rebuilt table.
      database.prepare("DELETE FROM panes WHERE id = ?").run(CODEX);
      expect(database.prepare("SELECT * FROM pane_session_links").all()).toEqual([]);
      expect(
        database.prepare("SELECT pane_id FROM agent_sessions WHERE id = ?").get(AGENT),
      ).toEqual({ pane_id: null });
    } finally {
      database.close();
    }
  });
});

function insertBrowserPane(database: Database.Database): void {
  database
    .prepare(
      `INSERT INTO panes
        (id, project_id, kind, title, launch_profile, status, created_at, updated_at)
       VALUES ('browser-pane', ?, 'browser', 'Browser', 'browser-preview', 'ready', ?, ?)`,
    )
    .run(PROJECT, NOW, NOW);
}

function seedVersion26(database: Database.Database): void {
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
    '{"selectedDocumentPath":null,"navigationOpen":true,"expandedDirectories":[]}',
    NOW,
    NOW,
  );
  insertPane.run(
    TERMINAL,
    PROJECT,
    "terminal",
    "Dev Terminal",
    "shell",
    null,
    null,
    '{"selectedDocumentPath":null,"navigationOpen":false,"expandedDirectories":[]}',
    NOW,
    NOW,
  );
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
    .run(PROCESS, PROJECT, TERMINAL, NOW, NOW);
}
