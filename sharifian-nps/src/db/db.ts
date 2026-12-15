import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { openSqlite, type DB } from './sqlite.ts';

export type { DB };

const SCHEMA = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
export const SCHEMA_VERSION = 4;

export function openDb(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = openSqlite(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  migrate(db);
  return db;
}

// Older answer tables are rebuilt on each schema step, customers stay (D99):
// v1 (first questionnaire) → v2 (master prompt v2), v2 → v3 (the owner's form changes, D157).
const ANSWER_TABLES = ['responses', 'duplicate_attempts', 'events'] as const;
const ANSWER_INDEXES = [
  'ux_responses_mobile_live', 'ix_responses_created', 'ix_responses_customer', 'ix_responses_mobile',
  'ix_duplicate_mobile', 'ux_events_session_type', 'ix_events_type_created',
] as const;

/**
 * Old tables are renamed to *_v<old> and the new ones created. If the old ones held no real (live) response —
 * the normal case, since neither v1 nor v2 ran a campaign — they are dropped; otherwise they stay, unread, so no
 * real answer is ever lost silently.
 */
function rebuildAnswerTables(db: DB, from: number): void {
  for (const index of ANSWER_INDEXES) db.exec(`DROP INDEX IF EXISTS ${index}`);
  for (const table of ANSWER_TABLES) db.exec(`ALTER TABLE ${table} RENAME TO ${table}_v${from}`);
  db.exec(SCHEMA);
  const live = (db.prepare(`SELECT COUNT(*) AS n FROM responses_v${from} WHERE kind = 'live'`).get() as { n: number }).n;
  if (live === 0) for (const table of ANSWER_TABLES) db.exec(`DROP TABLE ${table}_v${from}`);
}

/**
 * v3 → v4 (D167) only adds two columns, in place: by now the campaign may hold real answers, and nothing is
 * rebuilt or dropped. Existing rows get NULL, which the new CHECK allows.
 */
function addLastPurchaseColumns(db: DB): void {
  db.exec(`ALTER TABLE responses ADD COLUMN last_purchase TEXT
    CHECK (last_purchase IS NULL OR last_purchase IN ('under_1m','m1_6','m6_12','over_1y'))`);
  db.exec('ALTER TABLE responses ADD COLUMN lapsed_reason TEXT');
}

/** Schema version lives in PRAGMA user_version. */
export function migrate(db: DB): void {
  const version = Number(db.pragma('user_version', { simple: true }));
  if (version >= SCHEMA_VERSION) return;
  db.transaction(() => {
    if (version === 3) addLastPurchaseColumns(db);
    else if (version >= 1) rebuildAnswerTables(db, version);
    else db.exec(SCHEMA);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  })();
}
