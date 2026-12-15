// Opens a SQLite database with one of three drivers behind the same small API (the part of better-sqlite3 this
// app uses: prepare → run/get/all, exec, pragma, transaction, backup, close):
//   better-sqlite3  the default; native, fastest. Needs Node 22+ and, on Linux, glibc 2.34.
//   node            Node's built-in node:sqlite (Node 22.13+); works wherever Node runs (D163).
//   wasm            SQLite compiled to WebAssembly (node-sqlite3-wasm); any Node 20+, any Linux (D166).
// SQLITE_DRIVER=auto (default) picks the first that works: on Node 22+ better-sqlite3, then node, then wasm;
// on Node 20 straight to wasm (better-sqlite3 13 crashes the process there, which cannot be caught).
import Database from 'better-sqlite3';
import { createRequire } from 'node:module';
import type { DatabaseSync, StatementSync } from 'node:sqlite';

export type DB = Database.Database;
type Driver = 'better-sqlite3' | 'node' | 'wasm';

const require = createRequire(import.meta.url);
const NODE_MAJOR = Number(process.versions.node.split('.')[0]);

/** Why the default driver was not used in this process (null while better-sqlite3 is in use). */
let fallbackReason: string | null = null;
let activeDriver: Driver | null = null;

export function sqliteFallbackReason(): string | null {
  return fallbackReason;
}

export function sqliteDriver(): Driver | null {
  return activeDriver;
}

function wantedDriver(): Driver | 'auto' {
  const v = (process.env.SQLITE_DRIVER ?? '').trim().toLowerCase();
  return v === 'node' || v === 'better-sqlite3' || v === 'wasm' ? v : 'auto';
}

/** The native addon failed to load (wrong glibc, wrong platform, missing file), not a database error. */
function isAddonLoadError(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  if (e?.code === 'ERR_DLOPEN_FAILED' || e?.code === 'MODULE_NOT_FOUND') return true;
  return /GLIBC|GLIBCXX|ELF|dlopen|shared object|NODE_MODULE_VERSION|compiled against|\.node\b/i.test(e?.message ?? '');
}

function hasNodeSqlite(): boolean {
  try {
    require('node:sqlite');
    return true;
  } catch {
    return false;
  }
}

export function openSqlite(path: string): DB {
  const wanted = wantedDriver();
  if (wanted === 'node') return use('node', openNodeSqlite(path));
  if (wanted === 'wasm') return use('wasm', openWasmSqlite(path));
  if (wanted === 'auto' && NODE_MAJOR < 22) {
    fallbackReason ??= `Node.js ${process.version} is older than 22, which better-sqlite3 13 needs`;
    return use('wasm', openWasmSqlite(path));
  }
  if (wanted === 'auto' && fallbackReason) return openFallback(path);
  try {
    return use('better-sqlite3', new Database(path));
  } catch (err) {
    if (wanted === 'better-sqlite3' || !isAddonLoadError(err)) throw err;
    fallbackReason = (err as Error).message.split('\n')[0] ?? 'better-sqlite3 could not load';
    return openFallback(path);
  }
}

function openFallback(path: string): DB {
  return hasNodeSqlite() ? use('node', openNodeSqlite(path)) : use('wasm', openWasmSqlite(path));
}

function use(driver: Driver, db: DB): DB {
  activeDriver = driver;
  return db;
}

// ───────────────────────── the shared adapter ─────────────────────────

type Args = { named: Record<string, unknown> } | { positional: unknown[] };
type Row = Record<string, unknown>;

interface EngineStatement {
  run(args: Args): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(args: Args): Row | null | undefined;
  all(args: Args): Row[];
}

interface Engine {
  prepare(sql: string): EngineStatement;
  exec(sql: string): void;
  close(): void;
}

/** better-sqlite3's calling styles: run({ a: 1 }), run(1, 2), run([1, 2]), run(). */
function toArgs(params: unknown[]): Args {
  const list = params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
  const first = list[0];
  if (list.length === 1 && first !== null && typeof first === 'object' && !ArrayBuffer.isView(first)) {
    return { named: first as Record<string, unknown> };
  }
  return { positional: list };
}

/** Named parameters as they appear in the SQL: bare name → the token with its prefix (@name, :name, $name). */
function namedTokens(sql: string): Map<string, string> {
  return new Map((sql.match(/[@:$][A-Za-z_]\w*/g) ?? []).map((t) => [t.slice(1), t]));
}

class AdapterStatement {
  readonly #stmt: EngineStatement;

  constructor(stmt: EngineStatement) {
    this.#stmt = stmt;
  }

  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint } {
    const r = this.#stmt.run(toArgs(params));
    return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid };
  }

  get(...params: unknown[]): Row | undefined {
    const row = this.#stmt.get(toArgs(params));
    return row == null ? undefined : { ...row }; // a plain object, like better-sqlite3
  }

  all(...params: unknown[]): Row[] {
    return this.#stmt.all(toArgs(params)).map((row) => ({ ...row }));
  }
}

class AdapterDatabase {
  readonly #engine: Engine;
  #depth = 0;

  constructor(engine: Engine) {
    this.#engine = engine;
  }

  prepare(sql: string): AdapterStatement {
    return new AdapterStatement(this.#engine.prepare(sql));
  }

  exec(sql: string): this {
    this.#engine.exec(sql);
    return this;
  }

  pragma(source: string, options?: { simple?: boolean }): unknown {
    const rows = this.#engine.prepare(`PRAGMA ${source}`).all({ positional: [] });
    if (!options?.simple) return rows.map((row) => ({ ...row }));
    const first = rows[0];
    return first === undefined ? undefined : Object.values(first)[0];
  }

  /** Like better-sqlite3: returns a function that runs `fn` in a transaction; nested calls use savepoints. */
  transaction<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    return (...args: A): R => {
      const savepoint = this.#depth > 0 ? `nps_tx_${this.#depth}` : null;
      this.#engine.exec(savepoint ? `SAVEPOINT ${savepoint}` : 'BEGIN');
      this.#depth++;
      try {
        const result = fn(...args);
        this.#depth--;
        this.#engine.exec(savepoint ? `RELEASE ${savepoint}` : 'COMMIT');
        return result;
      } catch (err) {
        this.#depth--;
        this.#engine.exec(savepoint ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK');
        throw err;
      }
    };
  }

  /** A consistent copy of the whole database in one file (VACUUM INTO), like better-sqlite3's backup(). */
  async backup(destination: string): Promise<void> {
    this.#engine.exec(`VACUUM INTO '${destination.replaceAll("'", "''")}'`);
  }

  close(): this {
    this.#engine.close();
    return this;
  }
}

// ───────────────────────── node:sqlite ─────────────────────────

function openNodeSqlite(path: string): DB {
  let sqlite: typeof import('node:sqlite');
  try {
    sqlite = require('node:sqlite') as typeof import('node:sqlite');
  } catch {
    throw new Error(`node:sqlite is not available in Node.js ${process.version}; use SQLITE_DRIVER=wasm or Node.js 22.13+.`);
  }
  const db: DatabaseSync = new sqlite.DatabaseSync(path);
  const engine: Engine = {
    prepare(sql) {
      const stmt: StatementSync = db.prepare(sql);
      const names = namedTokens(sql);
      // node:sqlite takes bare names but rejects keys the SQL does not use; better-sqlite3 ignores them.
      const values = (a: Args): never[] =>
        ('named' in a
          ? [Object.fromEntries(Object.entries(a.named).filter(([k]) => names.has(k)))]
          : a.positional) as never[];
      return {
        run: (a) => stmt.run(...values(a)),
        get: (a) => stmt.get(...values(a)) as Row | undefined,
        all: (a) => stmt.all(...values(a)) as Row[],
      };
    },
    exec: (sql) => db.exec(sql),
    close: () => db.close(),
  };
  return new AdapterDatabase(engine) as unknown as DB;
}

// ───────────────────────── WebAssembly ─────────────────────────

interface WasmDatabase {
  run(sql: string, values?: unknown): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(sql: string, values?: unknown): Row | null;
  all(sql: string, values?: unknown): Row[];
  exec(sql: string): void;
  close(): void;
}

function openWasmSqlite(path: string): DB {
  const { Database: Wasm } = require('node-sqlite3-wasm') as { Database: new (path: string) => WasmDatabase };
  const db = new Wasm(path);
  const engine: Engine = {
    prepare(sql) {
      const names = namedTokens(sql);
      // node-sqlite3-wasm wants the prefix in the key ({ '@mobile': … }); unused keys are dropped.
      const values = (a: Args): unknown => {
        if ('positional' in a) return a.positional.length ? a.positional : undefined;
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(a.named)) {
          const token = names.get(k);
          if (token) out[token] = v;
        }
        return out;
      };
      // Each call prepares, runs and finalizes its own statement: a statement kept open between calls holds
      // table locks (DROP TABLE fails) and stays unusable after an error. Preparing is cheap next to the I/O.
      return {
        run: (a) => db.run(sql, values(a)),
        get: (a) => db.get(sql, values(a)),
        all: (a) => db.all(sql, values(a)),
      };
    },
    exec: (sql) => db.exec(sql),
    close: () => db.close(),
  };
  return new AdapterDatabase(engine) as unknown as DB;
}
