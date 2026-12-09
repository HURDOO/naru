import type { DatabaseMigration } from "./database.js";

/**
 * v36: main's Antigravity Pane (T76, D026) on this line. On main it is v20, which this line had
 * already used for the Agent Platform, so it comes after the rooms (AP-D093). `panes.kind` accepts
 * `antigravity` and a Pane keeps its latest Antigravity conversation. SQLite cannot widen a CHECK
 * in place, so the table is rebuilt as v27 did (BROWSER_PANE_MIGRATION). Foreign keys are on
 * during migrations, so dropping the old table would cascade: the rows of every table that points
 * at a Pane are kept aside and put back, and the Pane of an agent session or shared process
 * (SET NULL) is set again.
 */
export const ANTIGRAVITY_PANE_MIGRATION: DatabaseMigration = {
  version: 36,
  migrate(database) {
    database.exec(`
      CREATE TEMP TABLE retained_pane_session_links AS SELECT * FROM pane_session_links;
      CREATE TEMP TABLE retained_agent_pane_conversations AS SELECT * FROM agent_pane_conversations;
      CREATE TEMP TABLE retained_agent_pane_messages AS SELECT * FROM agent_pane_messages;
      CREATE TEMP TABLE retained_agent_pane_capabilities AS SELECT * FROM agent_pane_capabilities;
      CREATE TEMP TABLE retained_agent_pane_handovers AS SELECT * FROM agent_pane_handovers;
      CREATE TEMP TABLE retained_agent_session_panes AS
        SELECT id, pane_id FROM agent_sessions WHERE pane_id IS NOT NULL;
      CREATE TEMP TABLE retained_shared_process_panes AS
        SELECT id, pane_id FROM agent_shared_processes WHERE pane_id IS NOT NULL;

      CREATE TABLE panes_v36 (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (
          kind IN ('terminal', 'codex', 'claude', 'antigravity', 'files', 'docs', 'tasks', 'browser')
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
        custom_title TEXT,
        antigravity_session_id TEXT
      );
      INSERT INTO panes_v36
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
      ALTER TABLE panes_v36 RENAME TO panes;
      CREATE INDEX panes_project_id ON panes(project_id);

      DELETE FROM pane_session_links;
      INSERT INTO pane_session_links SELECT * FROM retained_pane_session_links;
      DELETE FROM agent_pane_conversations;
      INSERT INTO agent_pane_conversations SELECT * FROM retained_agent_pane_conversations;
      DELETE FROM agent_pane_messages;
      INSERT INTO agent_pane_messages SELECT * FROM retained_agent_pane_messages;
      DELETE FROM agent_pane_capabilities;
      INSERT INTO agent_pane_capabilities SELECT * FROM retained_agent_pane_capabilities;
      DELETE FROM agent_pane_handovers;
      INSERT INTO agent_pane_handovers SELECT * FROM retained_agent_pane_handovers;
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
      DROP TABLE retained_agent_pane_conversations;
      DROP TABLE retained_agent_pane_messages;
      DROP TABLE retained_agent_pane_capabilities;
      DROP TABLE retained_agent_pane_handovers;
      DROP TABLE retained_agent_session_panes;
      DROP TABLE retained_shared_process_panes;
    `);
  },
};
