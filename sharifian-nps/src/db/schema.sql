-- Sharifian NPS — schema v4 (v2 plus the owner's form changes, D157 and D167). Applied by db.ts; older databases are migrated there (D99).
-- All timestamps are UTC ISO-8601 strings. [+] marks columns that are not in the spec's §4 (see DECISIONS.md D100).

CREATE TABLE IF NOT EXISTS customers (
  id                  INTEGER PRIMARY KEY,
  mobile              TEXT NOT NULL UNIQUE,              -- 09xxxxxxxxx (normalized)
  name                TEXT,
  company             TEXT,
  city                TEXT,
  province            TEXT,
  customer_type       TEXT,                              -- عطاری، سوپرمارکت، رستوران، پخش‌کننده…
  value_tier          TEXT CHECK (value_tier IN ('A','B','C')),
  sales_rep           TEXT,
  first_purchase_date TEXT,                              -- stored as given in the CSV
  imported_at         TEXT NOT NULL,
  is_demo             INTEGER NOT NULL DEFAULT 0         -- [+] created by seed:demo
);

CREATE TABLE responses (
  id               INTEGER PRIMARY KEY,
  mobile           TEXT NOT NULL,
  customer_id      INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  nps              INTEGER NOT NULL CHECK (nps BETWEEN 0 AND 10),
  category         TEXT NOT NULL CHECK (category IN ('promoter','passive','detractor')),
  reason           TEXT,                                 -- question 2
  r_quality        INTEGER CHECK (r_quality     BETWEEN 1 AND 5),
  r_consistency    INTEGER CHECK (r_consistency BETWEEN 1 AND 5),
  r_ordering       INTEGER CHECK (r_ordering    BETWEEN 1 AND 5),
  r_sales_team     INTEGER CHECK (r_sales_team  BETWEEN 1 AND 5),
  r_packaging      INTEGER CHECK (r_packaging   BETWEEN 1 AND 5),
  last_order       TEXT CHECK (last_order IS NULL OR json_valid(last_order)),
                                                         -- JSON array of option ids: on_time_ok | bit_late | very_late | damaged_incomplete
  heard_from       TEXT CHECK (heard_from IS NULL OR heard_from IN ('instagram','google','friends','other')),
  last_purchase    TEXT CHECK (last_purchase IS NULL OR last_purchase IN ('under_1m','m1_6','m6_12','over_1y')),  -- D167
  lapsed_reason    TEXT,                                 -- «چرا این مدت طولانی از ما خرید نکردی؟!» (D167)
  missing_product  TEXT,
  free_comment     TEXT,
  contact_ok       INTEGER NOT NULL DEFAULT 0,
  src              TEXT NOT NULL DEFAULT 'direct',
  rep              TEXT,
  duration_ms      INTEGER,
  ip_hash          TEXT,
  user_agent       TEXT,
  created_at       TEXT NOT NULL,
  -- Close the loop (spec §5):
  followup_status  TEXT NOT NULL DEFAULT 'none'
                   CHECK (followup_status IN ('none','todo','called','resolved','unreachable')),
  followup_note    TEXT,
  followup_by      TEXT,
  followup_at      TEXT,
  followup_answers TEXT CHECK (followup_answers IS NULL OR json_valid(followup_answers)),
  theme_tags       TEXT NOT NULL DEFAULT '[]',           -- JSON array of theme ids (reason + free_comment)
  featured         INTEGER NOT NULL DEFAULT 0,           -- [+] starred quote for the printed report
  kind             TEXT NOT NULL DEFAULT 'live'          -- [+] live | test | demo
                   CHECK (kind IN ('live','test','demo'))
);
-- One response per mobile for real responses; test and demo rows are exempt.
CREATE UNIQUE INDEX ux_responses_mobile_live ON responses(mobile) WHERE kind = 'live';
CREATE INDEX ix_responses_created  ON responses(created_at);
CREATE INDEX ix_responses_customer ON responses(customer_id);
CREATE INDEX ix_responses_mobile   ON responses(mobile);

CREATE TABLE duplicate_attempts (
  id         INTEGER PRIMARY KEY,
  mobile     TEXT NOT NULL,
  nps        INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX ix_duplicate_mobile ON duplicate_attempts(mobile);

CREATE TABLE events (
  id         INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL,                              -- random, no personal data
  type       TEXT NOT NULL CHECK (type IN ('view','started','page2_done','nps_selected','page3_done','page4_done','submitted')),
  nps        INTEGER CHECK (nps IS NULL OR nps BETWEEN 0 AND 10),   -- only on nps_selected: the latest choice
  src        TEXT NOT NULL DEFAULT 'direct',
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX ux_events_session_type ON events(session_id, type);
CREATE INDEX ix_events_type_created ON events(type, created_at);
