// L0. All tables. Integer ids are local join keys and never leave the machine;
// every row that can be named from outside also has a public uid. Composite
// (id, cause_id) foreign keys make the database itself refuse cross-cause
// links. Timestamps are integer milliseconds.
export const SCHEMA_VERSION = 7;

/** Added in version 7: a database of version 6 gets these and keeps what it has. */
export const DESIGN_TABLES = `
-- L5 allocation: designs that trusted people propose, attack and referee.
CREATE TABLE designs (
  id       INTEGER PRIMARY KEY,
  uid      TEXT NOT NULL UNIQUE,
  cause_id INTEGER NOT NULL REFERENCES causes (id),
  person   TEXT NOT NULL,
  body     TEXT NOT NULL,
  state    TEXT NOT NULL CHECK (state IN ('open', 'standing', 'broken')),
  at       INTEGER NOT NULL
) STRICT;

CREATE TABLE attacks (
  id        INTEGER PRIMARY KEY,
  uid       TEXT NOT NULL UNIQUE,
  design_id INTEGER NOT NULL REFERENCES designs (id),
  kind      TEXT NOT NULL,
  person    TEXT NOT NULL,
  body      TEXT NOT NULL,
  -- landed: people agree that it works. held: the design held against it. void: nobody could settle it.
  state     TEXT NOT NULL CHECK (state IN ('pending', 'landed', 'held', 'void')),
  at        INTEGER NOT NULL
) STRICT;

CREATE TABLE weighings (
  attack_id INTEGER NOT NULL REFERENCES attacks (id),
  person    TEXT NOT NULL,
  outcome   TEXT NOT NULL,
  PRIMARY KEY (attack_id, person)
) STRICT;
`;

export const SCHEMA = `
CREATE TABLE causes (
  id            INTEGER PRIMARY KEY,
  uid           TEXT NOT NULL UNIQUE,
  key           TEXT UNIQUE,
  charter       TEXT NOT NULL,
  set_by        TEXT NOT NULL,
  rules_version TEXT NOT NULL,
  charter_hash  TEXT,
  config        TEXT
) STRICT;

CREATE TABLE deliverables (
  id             INTEGER PRIMARY KEY,
  uid            TEXT NOT NULL UNIQUE,
  cause_id       INTEGER NOT NULL REFERENCES causes (id),
  key            TEXT,
  kind           TEXT NOT NULL,
  intended_users TEXT NOT NULL,
  done_condition TEXT NOT NULL,
  priority       INTEGER NOT NULL,
  depends_on     INTEGER,
  UNIQUE (id, cause_id),
  UNIQUE (cause_id, key),
  FOREIGN KEY (depends_on, cause_id) REFERENCES deliverables (id, cause_id)
) STRICT;

CREATE TABLE parts (
  id             INTEGER PRIMARY KEY,
  uid            TEXT NOT NULL UNIQUE,
  cause_id       INTEGER NOT NULL,
  deliverable_id INTEGER NOT NULL,
  key            TEXT,
  name           TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'open',
  is_exploration INTEGER NOT NULL DEFAULT 0 CHECK (is_exploration IN (0, 1)),
  UNIQUE (id, cause_id),
  UNIQUE (cause_id, key),
  FOREIGN KEY (deliverable_id, cause_id) REFERENCES deliverables (id, cause_id)
) STRICT;

-- Which person runs a key. Written once per key and never changed: independence,
-- scores and suspension are all decided by person.
CREATE TABLE key_people (
  node_id TEXT PRIMARY KEY,
  person  TEXT NOT NULL
) STRICT;
CREATE INDEX key_people_person ON key_people (person);

CREATE TABLE tasks (
  id            INTEGER PRIMARY KEY,
  uid           TEXT NOT NULL UNIQUE,
  cause_id      INTEGER NOT NULL REFERENCES causes (id),
  type          TEXT NOT NULL,
  branch        TEXT,
  state         TEXT NOT NULL DEFAULT 'open' CHECK (state IN
                  ('open', 'leased', 'submitted', 'parked', 'verified', 'rejected', 'cancelled')),
  priority      INTEGER NOT NULL DEFAULT 0,
  spec          TEXT,
  spec_hash     TEXT,
  replica_group TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0,
  max_attempts  INTEGER,
  -- Set for a task meant for one person only; nobody else is offered it.
  for_person    TEXT,
  UNIQUE (id, cause_id)
) STRICT;
CREATE INDEX tasks_queue ON tasks (state, priority DESC, id);
CREATE INDEX tasks_group ON tasks (replica_group) WHERE replica_group IS NOT NULL;
CREATE INDEX tasks_spec ON tasks (spec_hash) WHERE spec_hash IS NOT NULL;

CREATE TABLE task_parts (
  task_id  INTEGER NOT NULL,
  part_id  INTEGER NOT NULL,
  cause_id INTEGER NOT NULL,
  PRIMARY KEY (task_id, part_id),
  FOREIGN KEY (task_id, cause_id) REFERENCES tasks (id, cause_id),
  FOREIGN KEY (part_id, cause_id) REFERENCES parts (id, cause_id)
) STRICT;

CREATE TABLE leases (
  id            INTEGER PRIMARY KEY,
  uid           TEXT NOT NULL UNIQUE,
  cause_id      INTEGER NOT NULL,
  task_id       INTEGER NOT NULL,
  node_id       TEXT NOT NULL,
  person        TEXT NOT NULL,
  granted_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  hard_deadline INTEGER,
  heartbeat_at  INTEGER NOT NULL,
  state         TEXT NOT NULL DEFAULT 'active'
                CHECK (state IN ('active', 'expired', 'released', 'submitted', 'revoked')),
  UNIQUE (id, cause_id),
  FOREIGN KEY (task_id, cause_id) REFERENCES tasks (id, cause_id)
) STRICT;
-- Backstop: even buggy code cannot give one task two active leases.
CREATE UNIQUE INDEX leases_one_active ON leases (task_id) WHERE state = 'active';
CREATE INDEX leases_expiry ON leases (expires_at) WHERE state = 'active';
CREATE INDEX leases_node ON leases (node_id, task_id);
CREATE INDEX leases_person ON leases (person, task_id);

CREATE TABLE results (
  id            INTEGER PRIMARY KEY,
  uid           TEXT NOT NULL UNIQUE,
  cause_id      INTEGER NOT NULL,
  lease_id      INTEGER NOT NULL UNIQUE,
  payload       TEXT NOT NULL,
  payload_hash  TEXT NOT NULL,
  sig           TEXT,
  signed        TEXT,
  model         TEXT NOT NULL,
  model_version TEXT NOT NULL,
  submitted_at  INTEGER NOT NULL,
  FOREIGN KEY (lease_id, cause_id) REFERENCES leases (id, cause_id)
) STRICT;

-- cause_id is the local join key; the hash covers the cause's public uid.
CREATE TABLE events (
  seq       INTEGER PRIMARY KEY AUTOINCREMENT CHECK (seq > 0),
  at        INTEGER NOT NULL,
  cause_id  INTEGER,
  cause     TEXT,
  actor     TEXT NOT NULL,
  op        TEXT NOT NULL,
  object    TEXT NOT NULL,
  before    TEXT,
  after     TEXT,
  prev_hash TEXT NOT NULL,
  hash      TEXT NOT NULL UNIQUE
) STRICT;
CREATE INDEX events_op ON events (op, object);
CREATE TRIGGER events_no_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
-- INSERT OR REPLACE deletes the old row without firing the delete trigger.
CREATE TRIGGER events_no_replace BEFORE INSERT ON events
WHEN EXISTS (SELECT 1 FROM events WHERE seq = NEW.seq)
BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;

-- L3 evidence.
CREATE TABLE sources (
  id            INTEGER PRIMARY KEY,
  uid           TEXT NOT NULL,
  cause_id      INTEGER NOT NULL REFERENCES causes (id),
  key           TEXT NOT NULL,
  snapshot      TEXT NOT NULL,
  record        TEXT NOT NULL,
  rights_status TEXT NOT NULL,
  origin_hub    TEXT,
  UNIQUE (cause_id, key),
  UNIQUE (cause_id, snapshot)
) STRICT;

CREATE TABLE snapshot_texts (
  hash  TEXT PRIMARY KEY,
  bytes BLOB NOT NULL
) STRICT;

CREATE TABLE claims (
  id         INTEGER PRIMARY KEY,
  uid        TEXT NOT NULL,
  cause_id   INTEGER NOT NULL REFERENCES causes (id),
  body       TEXT NOT NULL,
  snapshot   TEXT NOT NULL,
  class      TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN
               ('proposed', 'checked', 'verified', 'rejected', 'disputed', 'imported')),
  origin_hub TEXT,
  node_id    TEXT,
  result_uid TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (cause_id, uid),
  UNIQUE (id, cause_id)
) STRICT;

CREATE TABLE part_claims (
  part_id  INTEGER NOT NULL,
  claim_id INTEGER NOT NULL,
  cause_id INTEGER NOT NULL,
  PRIMARY KEY (part_id, claim_id),
  FOREIGN KEY (part_id, cause_id) REFERENCES parts (id, cause_id),
  FOREIGN KEY (claim_id, cause_id) REFERENCES claims (id, cause_id)
) STRICT;

CREATE TABLE claim_links (
  id       INTEGER PRIMARY KEY,
  cause_id INTEGER NOT NULL REFERENCES causes (id),
  from_uid TEXT NOT NULL,
  to_uid   TEXT NOT NULL,
  kind     TEXT NOT NULL,
  UNIQUE (cause_id, from_uid, to_uid, kind)
) STRICT;

-- L4 checks.
CREATE TABLE checks (
  id        INTEGER PRIMARY KEY,
  uid       TEXT NOT NULL,
  cause_id  INTEGER NOT NULL REFERENCES causes (id),
  claim_uid TEXT NOT NULL,
  body      TEXT NOT NULL,
  outcome   TEXT NOT NULL CHECK (outcome IN ('pass', 'fail')),
  at        INTEGER NOT NULL,
  UNIQUE (cause_id, uid)
) STRICT;

CREATE TABLE review_packets (
  hash TEXT PRIMARY KEY,
  body TEXT NOT NULL
) STRICT;

CREATE TABLE review_tasks (
  task_uid    TEXT PRIMARY KEY,
  cause_id    INTEGER NOT NULL REFERENCES causes (id),
  subject     TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('claim', 'canary')),
  packet_hash TEXT NOT NULL REFERENCES review_packets (hash)
) STRICT;
CREATE INDEX review_tasks_subject ON review_tasks (subject);

CREATE TABLE reviews (
  id          INTEGER PRIMARY KEY,
  cause_id    INTEGER NOT NULL REFERENCES causes (id),
  task_uid    TEXT NOT NULL UNIQUE,
  subject     TEXT NOT NULL,
  kind        TEXT NOT NULL,
  packet_hash TEXT NOT NULL,
  node_id     TEXT NOT NULL,
  person      TEXT NOT NULL,
  answer      TEXT NOT NULL,
  reason      TEXT,
  -- Why the answer no longer counts, or null while it does.
  dropped     TEXT,
  -- The reviewer's signed answer, as a bundle publishes it.
  statement   TEXT,
  at          INTEGER NOT NULL
) STRICT;

CREATE TABLE canaries (
  id         INTEGER PRIMARY KEY,
  uid        TEXT NOT NULL UNIQUE,
  cause_id   INTEGER NOT NULL REFERENCES causes (id),
  body       TEXT NOT NULL,
  expected   TEXT NOT NULL,
  -- The claim it was made from, or the planted reading it is, by content id.
  base_claim TEXT,
  planted    TEXT,
  for_person TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

-- L5 allocation: follow-up questions the swarm proposes to itself.
CREATE TABLE proposals (
  id       INTEGER PRIMARY KEY,
  uid      TEXT NOT NULL UNIQUE,
  cause_id INTEGER NOT NULL REFERENCES causes (id),
  -- The verified claim it grew out of.
  parent   TEXT NOT NULL,
  person   TEXT NOT NULL,
  body     TEXT NOT NULL,
  state    TEXT NOT NULL CHECK (state IN ('screening', 'approved', 'refused', 'adopted')),
  -- The part it became once adopted.
  part_id  INTEGER,
  at       INTEGER NOT NULL,
  FOREIGN KEY (part_id, cause_id) REFERENCES parts (id, cause_id)
) STRICT;

CREATE TABLE screenings (
  task_uid    TEXT PRIMARY KEY,
  proposal_id INTEGER NOT NULL REFERENCES proposals (id),
  person      TEXT,
  outcome     TEXT
) STRICT;

-- Rounds in which people say whether the goal is reached.
CREATE TABLE goal_checks (
  id       INTEGER PRIMARY KEY,
  cause_id INTEGER NOT NULL REFERENCES causes (id),
  -- Verified readings at the time.
  answers  INTEGER NOT NULL,
  state    TEXT NOT NULL CHECK (state IN ('open', 'reached', 'short'))
) STRICT;

CREATE TABLE goal_answers (
  task_uid TEXT PRIMARY KEY,
  check_id INTEGER NOT NULL REFERENCES goal_checks (id),
  person   TEXT,
  reached  TEXT,
  missing  TEXT
) STRICT;

-- L7 api.
CREATE TABLE nodes (
  node_id       TEXT PRIMARY KEY,
  registered_at INTEGER NOT NULL,
  declared      TEXT NOT NULL,
  -- The rulebook version and hash the node says it follows, or null.
  follows       TEXT
) STRICT;

CREATE TABLE nonces (
  node_id TEXT NOT NULL,
  nonce   TEXT NOT NULL,
  ts      INTEGER NOT NULL,
  PRIMARY KEY (node_id, nonce)
) STRICT;
${DESIGN_TABLES}`;
