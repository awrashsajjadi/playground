// D163: where better-sqlite3's native binary cannot load (older glibc on shared hosting), the app falls back to
// Node's built-in node:sqlite behind the same API. The whole suite also runs with SQLITE_DRIVER=node.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('better-sqlite3', () => ({
  default: class {
    constructor() {
      const err = new Error("/lib64/libc.so.6: version `GLIBC_2.34' not found (required by linux-x64.node)") as Error & { code: string };
      err.code = 'ERR_DLOPEN_FAILED';
      throw err;
    }
  },
}));

// This file tests the automatic fallback, whatever SQLITE_DRIVER the suite runs with.
const driverBefore = process.env.SQLITE_DRIVER;
process.env.SQLITE_DRIVER = 'auto';
const { openDb } = await import('../../src/db/db.ts');
const { sqliteDriver, sqliteFallbackReason } = await import('../../src/db/sqlite.ts');

const dir = mkdtempSync(join(tmpdir(), 'nps-sqlite-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  if (driverBefore === undefined) delete process.env.SQLITE_DRIVER;
  else process.env.SQLITE_DRIVER = driverBefore;
});

describe('SQLite fallback to node:sqlite (D163)', () => {
  it('opens and migrates the database when the native addon fails to load, and says why', () => {
    const db = openDb(join(dir, 'a.db'));
    // Node 22+: the addon failed to load; Node 20: better-sqlite3 13 is not even tried (D166).
    expect(sqliteFallbackReason()).toMatch(Number(process.versions.node.split('.')[0]) < 22 ? /older than 22/ : /GLIBC_2\.34/);
    expect(db.pragma('user_version', { simple: true })).toBe(3);
    // The WebAssembly build has no shared memory for WAL and keeps the rollback journal; fine for one process.
    expect(db.pragma('journal_mode', { simple: true })).toBe(sqliteDriver() === 'wasm' ? 'delete' : 'wal');
    db.close();
  });

  it('statements: named values (extra keys ignored), positional values, plain row objects', () => {
    const db = openDb(':memory:');
    const add = db.prepare('INSERT INTO customers (mobile, name, imported_at) VALUES (@mobile, @name, @at)');
    expect(add.run({ mobile: '09121234567', name: 'علی', at: 'x', unused: 1 }).changes).toBe(1);
    const row = db.prepare('SELECT mobile, name FROM customers WHERE mobile = ?').get('09121234567');
    expect(row).toEqual({ mobile: '09121234567', name: 'علی' });
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
    expect(db.prepare('SELECT COUNT(*) n FROM customers').all()).toEqual([{ n: 1 }]);
    db.close();
  });

  it('transactions commit, roll back on error, and nest with savepoints', () => {
    const db = openDb(':memory:');
    const add = db.prepare("INSERT INTO customers (mobile, imported_at) VALUES (?, 'x')");
    const count = () => (db.prepare('SELECT COUNT(*) n FROM customers').get() as { n: number }).n;
    db.transaction(() => add.run('09120000001'))();
    expect(count()).toBe(1);
    expect(() => db.transaction(() => { add.run('09120000002'); throw new Error('stop'); })()).toThrow('stop');
    expect(count()).toBe(1);
    db.transaction(() => {
      add.run('09120000003');
      expect(() => db.transaction(() => { add.run('09120000004'); throw new Error('inner'); })()).toThrow('inner');
    })();
    expect(count()).toBe(2);
    db.close();
  });

  it('backup writes one consistent SQLite file', async () => {
    const db = openDb(join(dir, 'b.db'));
    db.prepare("INSERT INTO customers (mobile, imported_at) VALUES ('09121111111', 'x')").run();
    const file = join(dir, 'copy.db');
    await db.backup(file);
    expect(readFileSync(file).subarray(0, 15).toString()).toBe('SQLite format 3');
    const copy = openDb(file);
    expect(copy.prepare('SELECT COUNT(*) n FROM customers').get()).toEqual({ n: 1 });
    copy.close();
    db.close();
  });
});
