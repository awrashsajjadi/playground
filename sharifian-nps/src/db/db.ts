import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = Database.Database;

const SCHEMA = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
export const SCHEMA_VERSION = 2;

export function openDb(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  migrate(db);
  return db;
}

// v1 (first questionnaire) → v2 (master prompt v2): the answer tables are rebuilt, customers stay (D99).
const V1_TABLES = ['responses', 'duplicate_attempts', 'events'] as const;
const V1_INDEXES = [
  'ux_responses_mobile_live', 'ix_responses_created', 'ix_responses_customer', 'ix_responses_mobile',
  'ix_duplicate_mobile', 'ux_events_session_type', 'ix_events_type_created',
] as const;

/**
 * Old tables are renamed to *_v1 and the new ones created. If the old ones held no real (live) response —
 * the normal case, since v1 was never deployed — they are dropped; otherwise they stay, unread, so no
 * real answer is ever lost silently.
 */
function migrateV1toV2(db: DB): void {
  for (const index of V1_INDEXES) db.exec(`DROP INDEX IF EXISTS ${index}`);
  for (const table of V1_TABLES) db.exec(`ALTER TABLE ${table} RENAME TO ${table}_v1`);
  db.exec(SCHEMA);
  const live = (db.prepare("SELECT COUNT(*) AS n FROM responses_v1 WHERE kind = 'live'").get() as { n: number }).n;
  if (live === 0) for (const table of V1_TABLES) db.exec(`DROP TABLE ${table}_v1`);
}

/** Schema version lives in PRAGMA user_version. */
export function migrate(db: DB): void {
  const version = Number(db.pragma('user_version', { simple: true }));
  if (version >= SCHEMA_VERSION) return;
  db.transaction(() => {
    if (version === 1) migrateV1toV2(db);
    else db.exec(SCHEMA);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  })();
}
