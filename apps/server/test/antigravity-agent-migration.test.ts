import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { DATABASE_MIGRATIONS, runDatabaseMigrations } from "../src/database.js";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const WORKER = "44444444-4444-4444-8444-444444444444";
const AGY = "55555555-5555-4555-8555-555555555555";
const NOW = "2026-12-09T00:00:00.000Z";

function insertAgent(database: Database.Database, id: string, runtime: string): void {
  database
    .prepare(
      `INSERT INTO agent_sessions
        (id, project_id, role, runtime, native, observation, conversation_writer, status,
         created_at, updated_at)
       VALUES (?, ?, 'worker', ?, 0, 'transcript', 'orchestrator', 'idle', ?, ?)`,
    )
    .run(id, PROJECT, runtime, NOW, NOW);
}

describe("Antigravity agent migration (v37, AP-D094)", () => {
  it("lets agent sessions and runs be antigravity and keeps every row and foreign key", () => {
    const database = new Database(":memory:");
    database.pragma("foreign_keys = ON");
    try {
      runDatabaseMigrations(
        database,
        DATABASE_MIGRATIONS.filter((migration) => migration.version < 37),
      );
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
      insertAgent(database, WORKER, "claude");
      expect(() => insertAgent(database, AGY, "antigravity")).toThrow(/CHECK constraint failed/);
      const before = database.prepare("SELECT * FROM agent_sessions").all();

      runDatabaseMigrations(database);
      runDatabaseMigrations(database);

      expect(database.prepare("SELECT * FROM agent_sessions").all()).toEqual(before);
      insertAgent(database, AGY, "antigravity");
      const runColumns = (
        database.prepare("PRAGMA table_info(agent_runs)").all() as {
          name: string;
          notnull: number;
        }[]
      ).map((column) => column.name);
      expect(runColumns).toContain("runtime");
      const runsSql = (
        database
          .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_runs'")
          .get() as { sql: string }
      ).sql;
      expect(runsSql).toContain("'opencode', 'antigravity')");
      // Still a CHECK: anything else is refused.
      expect(() => insertAgent(database, "66666666-6666-4666-8666-666666666666", "other")).toThrow(
        /CHECK constraint failed/,
      );
      expect(database.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(database.pragma("foreign_key_check")).toEqual([]);

      // The foreign keys that point at agent sessions still act.
      database.prepare("DELETE FROM projects WHERE id = ?").run(PROJECT);
      expect(database.prepare("SELECT count(*) AS n FROM agent_sessions").get()).toEqual({ n: 0 });

      // Writing the schema is off again (better-sqlite3's defensive mode is back).
      expect(() => {
        database.pragma("writable_schema = ON");
        database.prepare("UPDATE sqlite_master SET sql = sql WHERE name = 'agent_runs'").run();
      }).toThrow(/may not be modified/);
    } finally {
      database.close();
    }
  });
});
