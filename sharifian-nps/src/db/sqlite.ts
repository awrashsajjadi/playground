// Opens a SQLite database. The default driver is better-sqlite3. Its prebuilt Linux binary needs glibc 2.34,
// which shared hosts on CloudLinux 8 (glibc 2.28) do not have. When it cannot load, the same small API used by
// this app is served by Node's built-in node:sqlite (Node 22.13+), which works wherever Node itself runs (D163).
// SQLITE_DRIVER=auto (default) | better-sqlite3 | node.
import Database from 'better-sqlite3';
import { createRequire } from 'node:module';
import type { DatabaseSync, StatementSync } from 'node:sqlite';

export type DB = Database.Database;

/** Why better-sqlite3 was given up for node:sqlite in this process (null while it is in use). */
let fallbackReason: string | null = null;

export function sqliteFallbackReason(): string | null {
  return fallbackReason;
}

function wantedDriver(): 'auto' | 'better-sqlite3' | 'node' {
  const v = (process.env.SQLITE_DRIVER ?? '').trim().toLowerCase();
  return v === 'node' || v === 'better-sqlite3' ? v : 'auto';
}

/** The native addon failed to load (wrong glibc, wrong platform, missing file), not a database error. */
function isAddonLoadError(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  if (e?.code === 'ERR_DLOPEN_FAILED' || e?.code === 'MODULE_NOT_FOUND') return true;
  return /GLIBC|GLIBCXX|ELF|dlopen|shared object|NODE_MODULE_VERSION|compiled against|\.node\b/i.test(e?.message ?? '');
}

export function openSqlite(path: string): DB {
  const wanted = wantedDriver();
  if (wanted === 'node' || (wanted === 'auto' && fallbackReason)) return openNodeSqlite(path);
  try {
    return new Database(path);
  } catch (err) {
    if (wanted === 'better-sqlite3' || !isAddonLoadError(err)) throw err;
    fallbackReason = (err as Error).message.split('\n')[0] ?? 'better-sqlite3 could not load';
    return openNodeSqlite(path);
  }
}

function openNodeSqlite(path: string): DB {
  let sqlite: typeof import('node:sqlite');
  try {
    sqlite = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  } catch {
    throw new Error(
      `SQLite could not be opened: better-sqlite3 did not load (${fallbackReason ?? 'SQLITE_DRIVER=node'}) ` +
        `and this Node.js ${process.version} has no node:sqlite. Use Node.js 22.13 or newer.`,
    );
  }
  return new NodeSqliteDatabase(new sqlite.DatabaseSync(path)) as unknown as DB;
}

type Params = unknown[];

/** The subset of better-sqlite3's Statement this app uses: run, get and all with named or positional values. */
class NodeSqliteStatement {
  readonly #stmt: StatementSync;
  /** Named parameters that appear in the SQL; better-sqlite3 ignores extra keys, node:sqlite rejects them. */
  readonly #names: Set<string>;

  constructor(stmt: StatementSync, sql: string) {
    this.#stmt = stmt;
    this.#names = new Set((sql.match(/[@:$][A-Za-z_]\w*/g) ?? []).map((n) => n.slice(1)));
  }

  #args(params: Params): never[] {
    const list = params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
    const first = list[0];
    if (list.length === 1 && first !== null && typeof first === 'object' && !ArrayBuffer.isView(first)) {
      const named: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(first)) if (this.#names.has(k)) named[k] = v;
      return [named] as never[];
    }
    return list as never[];
  }

  run(...params: Params): { changes: number; lastInsertRowid: number | bigint } {
    const r = this.#stmt.run(...this.#args(params));
    return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid };
  }

  get(...params: Params): Record<string, unknown> | undefined {
    const row = this.#stmt.get(...this.#args(params));
    return row === undefined ? undefined : { ...row }; // plain object, like better-sqlite3
  }

  all(...params: Params): Record<string, unknown>[] {
    return this.#stmt.all(...this.#args(params)).map((row) => ({ ...row }));
  }
}

/** The subset of better-sqlite3's Database this app uses. */
class NodeSqliteDatabase {
  readonly #db: DatabaseSync;
  #depth = 0;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  prepare(sql: string): NodeSqliteStatement {
    return new NodeSqliteStatement(this.#db.prepare(sql), sql);
  }

  exec(sql: string): this {
    this.#db.exec(sql);
    return this;
  }

  pragma(source: string, options?: { simple?: boolean }): unknown {
    const rows = this.#db.prepare(`PRAGMA ${source}`).all();
    if (!options?.simple) return rows.map((row) => ({ ...row }));
    const first = rows[0];
    return first === undefined ? undefined : Object.values(first)[0];
  }

  /** Like better-sqlite3: returns a function that runs `fn` in a transaction; nested calls use savepoints. */
  transaction<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    return (...args: A): R => {
      const savepoint = this.#depth > 0 ? `nps_tx_${this.#depth}` : null;
      this.#db.exec(savepoint ? `SAVEPOINT ${savepoint}` : 'BEGIN');
      this.#depth++;
      try {
        const result = fn(...args);
        this.#depth--;
        this.#db.exec(savepoint ? `RELEASE ${savepoint}` : 'COMMIT');
        return result;
      } catch (err) {
        this.#depth--;
        this.#db.exec(savepoint ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK');
        throw err;
      }
    };
  }

  /** A consistent copy of the whole database in one file (VACUUM INTO), like better-sqlite3's backup(). */
  async backup(destination: string): Promise<void> {
    this.#db.exec(`VACUUM INTO '${destination.replaceAll("'", "''")}'`);
  }

  close(): this {
    this.#db.close();
    return this;
  }
}
