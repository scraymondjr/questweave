// Composite (id, cause_id) foreign keys make the database itself refuse
// cross-cause links. Timestamps are integer milliseconds.
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS causes (
  id            INTEGER PRIMARY KEY,
  charter       TEXT NOT NULL,
  set_by        TEXT NOT NULL,
  rules_version TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS deliverables (
  id             INTEGER PRIMARY KEY,
  cause_id       INTEGER NOT NULL REFERENCES causes (id),
  kind           TEXT NOT NULL,
  intended_users TEXT NOT NULL,
  done_condition TEXT NOT NULL,
  priority       INTEGER NOT NULL,
  depends_on     INTEGER,
  UNIQUE (id, cause_id),
  FOREIGN KEY (depends_on, cause_id) REFERENCES deliverables (id, cause_id)
) STRICT;

CREATE TABLE IF NOT EXISTS parts (
  id             INTEGER PRIMARY KEY,
  cause_id       INTEGER NOT NULL,
  deliverable_id INTEGER NOT NULL,
  name           TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'open',
  is_exploration INTEGER NOT NULL DEFAULT 0 CHECK (is_exploration IN (0, 1)),
  UNIQUE (id, cause_id),
  FOREIGN KEY (deliverable_id, cause_id) REFERENCES deliverables (id, cause_id)
) STRICT;

CREATE TABLE IF NOT EXISTS tasks (
  id       INTEGER PRIMARY KEY,
  cause_id INTEGER NOT NULL REFERENCES causes (id),
  type     TEXT NOT NULL,
  branch   TEXT,
  state    TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'leased', 'submitted')),
  priority INTEGER NOT NULL DEFAULT 0,
  UNIQUE (id, cause_id)
) STRICT;
CREATE INDEX IF NOT EXISTS tasks_queue ON tasks (state, priority DESC, id);

CREATE TABLE IF NOT EXISTS task_parts (
  task_id  INTEGER NOT NULL,
  part_id  INTEGER NOT NULL,
  cause_id INTEGER NOT NULL,
  PRIMARY KEY (task_id, part_id),
  FOREIGN KEY (task_id, cause_id) REFERENCES tasks (id, cause_id),
  FOREIGN KEY (part_id, cause_id) REFERENCES parts (id, cause_id)
) STRICT;

CREATE TABLE IF NOT EXISTS leases (
  id           INTEGER PRIMARY KEY,
  cause_id     INTEGER NOT NULL,
  task_id      INTEGER NOT NULL,
  node_id      TEXT NOT NULL,
  expires_at   INTEGER NOT NULL,
  heartbeat_at INTEGER NOT NULL,
  state        TEXT NOT NULL DEFAULT 'active'
               CHECK (state IN ('active', 'expired', 'released', 'submitted')),
  UNIQUE (id, cause_id),
  FOREIGN KEY (task_id, cause_id) REFERENCES tasks (id, cause_id)
) STRICT;
-- Backstop: even buggy code cannot give one task two active leases.
CREATE UNIQUE INDEX IF NOT EXISTS leases_one_active ON leases (task_id) WHERE state = 'active';
CREATE INDEX IF NOT EXISTS leases_expiry ON leases (expires_at) WHERE state = 'active';

CREATE TABLE IF NOT EXISTS results (
  id            INTEGER PRIMARY KEY,
  cause_id      INTEGER NOT NULL,
  lease_id      INTEGER NOT NULL UNIQUE,
  payload       TEXT NOT NULL,
  model         TEXT NOT NULL,
  model_version TEXT NOT NULL,
  submitted_at  INTEGER NOT NULL,
  FOREIGN KEY (lease_id, cause_id) REFERENCES leases (id, cause_id)
) STRICT;

CREATE TABLE IF NOT EXISTS events (
  seq      INTEGER PRIMARY KEY AUTOINCREMENT CHECK (seq > 0),
  at       INTEGER NOT NULL,
  cause_id INTEGER,
  actor    TEXT NOT NULL,
  op       TEXT NOT NULL,
  object   TEXT NOT NULL,
  before   TEXT,
  after    TEXT
) STRICT;
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
-- INSERT OR REPLACE deletes the old row without firing the delete trigger.
CREATE TRIGGER IF NOT EXISTS events_no_replace BEFORE INSERT ON events
WHEN EXISTS (SELECT 1 FROM events WHERE seq = NEW.seq)
BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
`;
