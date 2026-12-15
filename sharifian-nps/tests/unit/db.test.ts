import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, SCHEMA_VERSION, type DB } from '../../src/db/db.ts';

// The v1 schema exactly as it shipped in phase 5 (commit d2aa85d), to test the v1 → v2 migration (D99).
const V1_SCHEMA = readFileSync(new URL('../fixtures/schema-v1.sql', import.meta.url), 'utf8');
// The v2 schema as it stood before the owner's form changes (D157), for the v2 → v3 migration.
const V2_SCHEMA = readFileSync(new URL('../fixtures/schema-v2.sql', import.meta.url), 'utf8');
// The v3 schema as it was before «آخرین خرید» (D167), for the in-place v3 → v4 migration.
const V3_SCHEMA = readFileSync(new URL('../fixtures/schema-v3.sql', import.meta.url), 'utf8');

let dir: string;
const opened: DB[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'nps-db-'));
});
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
  rmSync(dir, { recursive: true, force: true });
});

function open(path: string): DB {
  const db = openDb(path);
  opened.push(db);
  return db;
}

/** A v1 database with one customer and one response of each given kind. */
function v1Database(kinds: string[]): string {
  const path = join(dir, 'nps.db');
  const db = new Database(path);
  db.exec(V1_SCHEMA);
  db.pragma('user_version = 1');
  db.prepare("INSERT INTO customers (mobile, name, value_tier, imported_at, is_demo) VALUES ('09121111111', 'علی', 'A', 'x', 0)").run();
  kinds.forEach((kind, i) => {
    db.prepare(`INSERT INTO responses (mobile, customer_id, score, category, drivers, comment, created_at, kind)
      VALUES (?, 1, 3, 'detractor', '["price"]', 'گران', '2026-11-09T06:00:00Z', ?)`).run(`0912000000${i}`, kind);
  });
  db.prepare("INSERT INTO events (session_id, type, created_at) VALUES ('s1', 'score_selected', 'x')").run();
  db.prepare("INSERT INTO duplicate_attempts (mobile, score, created_at) VALUES ('09120000000', 2, 'x')").run();
  db.close();
  return path;
}

const tables = (db: DB) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
const columns = (db: DB, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

describe('schema', () => {
  it('a new database gets the current schema', () => {
    const db = open(join(dir, 'new.db'));
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    expect(tables(db)).toEqual(['customers', 'duplicate_attempts', 'events', 'responses']);
    expect(columns(db, 'responses')).toEqual(expect.arrayContaining([
      'nps', 'reason', 'r_quality', 'r_consistency', 'r_ordering', 'r_sales_team', 'r_packaging', 'last_order', 'heard_from',
      'missing_product', 'free_comment', 'followup_answers',
    ]));
    expect(columns(db, 'events')).toContain('nps');
  });

  it('the database itself rejects impossible answers', () => {
    const db = open(join(dir, 'checks.db'));
    const insert = (extra: Record<string, unknown>) =>
      db.prepare(`INSERT INTO responses (mobile, nps, category, created_at, ${Object.keys(extra).join(', ')})
        VALUES ('09121234567', 9, 'promoter', 'x', ${Object.keys(extra).map((k) => `@${k}`).join(', ')})`).run(extra);
    expect(() => insert({ r_packaging: 6 })).toThrow(/CHECK/);
    expect(() => insert({ r_packaging: 0 })).toThrow(/CHECK/);
    expect(() => insert({ heard_from: 'cash' })).toThrow(/CHECK/);
    expect(() => insert({ last_order: 'not json' })).toThrow(/CHECK/);
    expect(() => insert({ followup_answers: '{' })).toThrow(/CHECK/);
    expect(() => db.prepare("INSERT INTO events (session_id, type, nps, created_at) VALUES ('s', 'nps_selected', 11, 'x')").run()).toThrow(/CHECK/);
    expect(insert({ r_packaging: 5, heard_from: 'friends', last_order: '["bit_late"]' }).changes).toBe(1);
  });
});

describe('migration v1 → current (D99)', () => {
  it('without real answers: the old answer tables are dropped, customers stay', () => {
    const db = open(v1Database(['demo', 'test']));
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    expect(tables(db)).toEqual(['customers', 'duplicate_attempts', 'events', 'responses']);
    expect(db.prepare('SELECT mobile, name, value_tier FROM customers').all()).toEqual([
      { mobile: '09121111111', name: 'علی', value_tier: 'A' },
    ]);
    expect(db.prepare('SELECT COUNT(*) n FROM responses').get()).toEqual({ n: 0 });
    expect(columns(db, 'responses')).toContain('nps');
    expect(columns(db, 'responses')).not.toContain('score');
    // The new tables work, including the unique indexes.
    db.prepare("INSERT INTO events (session_id, type, nps, created_at) VALUES ('s1', 'nps_selected', 7, 'x')").run();
    db.prepare("INSERT INTO responses (mobile, customer_id, nps, category, created_at) VALUES ('09121111111', 1, 9, 'promoter', 'x')").run();
    expect(() => db.prepare("INSERT INTO responses (mobile, nps, category, created_at) VALUES ('09121111111', 2, 'detractor', 'x')").run()).toThrow(/UNIQUE/);
  });

  it('with real answers: they are kept untouched in *_v1 tables, never lost', () => {
    const db = open(v1Database(['live', 'demo']));
    expect(tables(db)).toEqual([
      'customers', 'duplicate_attempts', 'duplicate_attempts_v1', 'events', 'events_v1', 'responses', 'responses_v1',
    ]);
    expect(db.prepare('SELECT kind, score, comment FROM responses_v1 ORDER BY id').all()).toEqual([
      { kind: 'live', score: 3, comment: 'گران' },
      { kind: 'demo', score: 3, comment: 'گران' },
    ]);
    expect(db.prepare('SELECT COUNT(*) n FROM responses').get()).toEqual({ n: 0 });
  });

  it('opening an up-to-date database again changes nothing', () => {
    const path = v1Database([]);
    open(path).prepare("INSERT INTO responses (mobile, nps, category, created_at) VALUES ('09121234567', 9, 'promoter', 'x')").run();
    opened.pop()?.close();
    const again = open(path);
    expect(again.prepare('SELECT COUNT(*) n FROM responses').get()).toEqual({ n: 1 });
  });
});

/** A v2 database with one customer and one response of each given kind. */
function v2Database(kinds: string[]): string {
  const path = join(dir, 'nps-v2.db');
  const db = new Database(path);
  db.exec(V2_SCHEMA);
  db.pragma('user_version = 2');
  db.prepare("INSERT INTO customers (mobile, name, value_tier, imported_at, is_demo) VALUES ('09121111111', 'علی', 'A', 'x', 0)").run();
  kinds.forEach((kind, i) => {
    db.prepare(`INSERT INTO responses (mobile, customer_id, nps, category, r_price, payment_fit, created_at, kind)
      VALUES (?, 1, 3, 'detractor', 2, 'needs_flex', 'x', ?)`).run(`0912000000${i}`, kind);
  });
  db.prepare("INSERT INTO events (session_id, type, created_at) VALUES ('s1', 'page2_done', 'x')").run();
  db.close();
  return path;
}

describe('migration v2 → v3: packaging instead of price, source instead of payment (D157)', () => {
  it('without real answers: demo answers go, customers stay, the new columns exist', () => {
    const db = open(v2Database(['demo', 'test']));
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    expect(tables(db)).toEqual(['customers', 'duplicate_attempts', 'events', 'responses']);
    expect(db.prepare('SELECT COUNT(*) n FROM customers').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT COUNT(*) n FROM responses').get()).toEqual({ n: 0 });
    expect(columns(db, 'responses')).toEqual(expect.arrayContaining(['r_packaging', 'heard_from']));
    expect(columns(db, 'responses')).not.toEqual(expect.arrayContaining(['r_price']));
    expect(columns(db, 'responses')).not.toEqual(expect.arrayContaining(['payment_fit']));
    db.prepare("INSERT INTO events (session_id, type, created_at) VALUES ('s1', 'started', 'x')").run();
  });

  it('with real answers: they are kept untouched in *_v2 tables, never lost', () => {
    const db = open(v2Database(['live']));
    expect(tables(db)).toEqual([
      'customers', 'duplicate_attempts', 'duplicate_attempts_v2', 'events', 'events_v2', 'responses', 'responses_v2',
    ]);
    expect(db.prepare('SELECT kind, r_price, payment_fit FROM responses_v2').all()).toEqual([
      { kind: 'live', r_price: 2, payment_fit: 'needs_flex' },
    ]);
  });
});

describe('migration v3 → v4: «آخرین خرید», in place, real answers kept (D167)', () => {
  it('adds the two columns to the existing table; every answer and customer stays', () => {
    const path = join(dir, 'nps-v3.db');
    const raw = new Database(path);
    raw.exec(V3_SCHEMA);
    raw.pragma('user_version = 3');
    raw.prepare("INSERT INTO customers (mobile, name, imported_at) VALUES ('09121111111', 'علی', 'x')").run();
    raw.prepare(`INSERT INTO responses (mobile, customer_id, nps, category, heard_from, created_at, kind)
      VALUES ('09121111111', 1, 9, 'promoter', 'friends', 'x', 'live')`).run();
    raw.close();
    const db = open(path);
    expect(db.pragma('user_version', { simple: true })).toBe(4);
    expect(tables(db)).toEqual(['customers', 'duplicate_attempts', 'events', 'responses']);
    expect(db.prepare('SELECT nps, heard_from, last_purchase, lapsed_reason, kind FROM responses').all()).toEqual([
      { nps: 9, heard_from: 'friends', last_purchase: null, lapsed_reason: null, kind: 'live' },
    ]);
    const insert = (lp: string) => () => db.prepare(`INSERT INTO responses (mobile, nps, category, created_at, last_purchase)
      VALUES ('09122222222', 3, 'detractor', 'x', ?)`).run(lp);
    expect(insert('yesterday')).toThrow(/CHECK/);
    expect(insert('over_1y')().changes).toBe(1);
  });
});
