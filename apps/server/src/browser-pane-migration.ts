import type { DatabaseMigration } from "./database.js";

/**
 * v27 (AP-D054): `panes.kind` accepts `browser`. SQLite cannot widen a CHECK in place, so the
 * table is rebuilt with the same columns. Dropping the old table runs the foreign key actions of
 * the tables that point at it, so their rows are kept aside and put back: Pane session links
 * (CASCADE) and the Pane of an agent session or shared process (SET NULL).
 */
export const BROWSER_PANE_MIGRATION: DatabaseMigration = {
  version: 27,
  migrate(database) {
    database.exec(`
      CREATE TEMP TABLE retained_pane_session_links AS SELECT * FROM pane_session_links;
      CREATE TEMP TABLE retained_agent_session_panes AS
        SELECT id, pane_id FROM agent_sessions WHERE pane_id IS NOT NULL;
      CREATE TEMP TABLE retained_shared_process_panes AS
        SELECT id, pane_id FROM agent_shared_processes WHERE pane_id IS NOT NULL;

      CREATE TABLE panes_v27 (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (
          kind IN ('terminal', 'codex', 'claude', 'files', 'docs', 'tasks', 'browser')
        ),
        title TEXT NOT NULL,
        launch_profile TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('stopped', 'running', 'exited', 'error', 'ready')),
        exit_code INTEGER,
        codex_session_id TEXT,
        codex_session_resumable INTEGER NOT NULL DEFAULT 0
          CHECK (codex_session_resumable IN (0, 1)),
        last_error_code TEXT,
        last_exited_at TEXT,
        activity_state TEXT NOT NULL DEFAULT 'idle'
          CHECK (activity_state IN (
            'idle', 'running', 'interaction-required', 'completed', 'canceled',
            'server-stopped', 'failed'
          )),
        activity_event_id TEXT,
        activity_updated_at TEXT,
        view_state_json TEXT NOT NULL
          DEFAULT '{"selectedDocumentPath":null,"navigationOpen":true,"expandedDirectories":[]}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        activity_runtime_id TEXT,
        activity_revision INTEGER NOT NULL DEFAULT 0 CHECK (activity_revision >= 0),
        claude_session_id TEXT,
        custom_title TEXT
      );
      INSERT INTO panes_v27
        (id, project_id, kind, title, launch_profile, status, exit_code, codex_session_id,
         codex_session_resumable, last_error_code, last_exited_at, activity_state,
         activity_event_id, activity_updated_at, view_state_json, created_at, updated_at,
         activity_runtime_id, activity_revision, claude_session_id, custom_title)
      SELECT id, project_id, kind, title, launch_profile, status, exit_code, codex_session_id,
             codex_session_resumable, last_error_code, last_exited_at, activity_state,
             activity_event_id, activity_updated_at, view_state_json, created_at, updated_at,
             activity_runtime_id, activity_revision, claude_session_id, custom_title
        FROM panes ORDER BY rowid;
      DROP TABLE panes;
      ALTER TABLE panes_v27 RENAME TO panes;
      CREATE INDEX panes_project_id ON panes(project_id);

      INSERT INTO pane_session_links SELECT * FROM retained_pane_session_links;
      UPDATE agent_sessions
         SET pane_id = (
           SELECT pane_id FROM retained_agent_session_panes kept WHERE kept.id = agent_sessions.id
         )
       WHERE id IN (SELECT id FROM retained_agent_session_panes);
      UPDATE agent_shared_processes
         SET pane_id = (
           SELECT pane_id FROM retained_shared_process_panes kept
            WHERE kept.id = agent_shared_processes.id
         )
       WHERE id IN (SELECT id FROM retained_shared_process_panes);

      DROP TABLE retained_pane_session_links;
      DROP TABLE retained_agent_session_panes;
      DROP TABLE retained_shared_process_panes;
    `);
  },
};
