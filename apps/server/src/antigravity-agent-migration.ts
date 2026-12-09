import type { DatabaseMigration } from "./database.js";

const BEFORE = "runtime IN ('codex', 'claude', 'opencode')";
const AFTER = "runtime IN ('codex', 'claude', 'opencode', 'antigravity')";
const TABLES = ["agent_sessions", "agent_runs"] as const;

/**
 * v37: an agent session and its runs may be `antigravity` (AP-D094). Both tables have kept their
 * v20 CHECK on `runtime`; rebuilding them would mean keeping aside and putting back the rows of the
 * 27 foreign keys that point at them, with foreign keys on during migrations. Allowing one more
 * value changes no stored row, so only the CHECK's text in the schema changes, as SQLite documents
 * for such changes (`writable_schema`, then a new `schema_version` so the schema is read again).
 * better-sqlite3's defensive mode forbids that write; it is lifted for these statements only.
 */
export const ANTIGRAVITY_AGENT_MIGRATION: DatabaseMigration = {
  version: 37,
  migrate(database) {
    const read = database.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
    );
    for (const table of TABLES) {
      const sql = (read.get(table) as { sql?: string } | undefined)?.sql ?? "";
      if (sql.includes(AFTER)) continue;
      if (sql.split(BEFORE).length !== 2) {
        throw new Error(`The ${table} runtime CHECK is not the one v37 widens.`);
      }
    }
    const version = database.pragma("schema_version", { simple: true }) as number;
    database.unsafeMode(true);
    try {
      database.pragma("writable_schema = ON");
      const widen = database.prepare(
        "UPDATE sqlite_master SET sql = replace(sql, ?, ?) WHERE type = 'table' AND name = ?",
      );
      for (const table of TABLES) widen.run(BEFORE, AFTER, table);
      database.pragma(`schema_version = ${version + 1}`);
    } finally {
      database.pragma("writable_schema = OFF");
      database.unsafeMode(false);
    }
    for (const table of TABLES) {
      const sql = (read.get(table) as { sql?: string } | undefined)?.sql ?? "";
      if (!sql.includes(AFTER)) throw new Error(`The ${table} runtime CHECK was not widened.`);
    }
    const problems = database.pragma("quick_check", { simple: true });
    if (problems !== "ok") throw new Error("The database failed its check after v37.");
  },
};
