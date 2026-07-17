/**
 * Minimal D1Database adapter backed by Node's experimental node:sqlite.
 * Enough of the D1 API for unit-testing worker DB helpers against real SQL.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const MIGRATION = readFileSync(join(root, "migrations/0001_init.sql"), "utf8");

type Stmt = {
  sql: string;
  binds: unknown[];
};

class TestD1PreparedStatement {
  #db: DatabaseSync;
  #sql: string;
  #binds: unknown[];

  constructor(db: DatabaseSync, sql: string, binds: unknown[] = []) {
    this.#db = db;
    this.#sql = sql;
    this.#binds = binds;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new TestD1PreparedStatement(this.#db, this.#sql, values) as unknown as D1PreparedStatement;
  }

  async first<T = unknown>(): Promise<T | null> {
    const row = this.#db.prepare(this.#sql).get(...this.#binds) as T | undefined;
    return row ?? null;
  }

  async all<T = unknown>(): Promise<D1Result<T>> {
    const results = this.#db.prepare(this.#sql).all(...this.#binds) as T[];
    return {
      results,
      success: true,
      meta: {} as D1Meta & Record<string, unknown>,
    };
  }

  async run(): Promise<D1Result> {
    this.#db.prepare(this.#sql).run(...this.#binds);
    return {
      results: [],
      success: true,
      meta: {} as D1Meta & Record<string, unknown>,
    };
  }

  async raw(): Promise<unknown[]> {
    return this.#db.prepare(this.#sql).all(...this.#binds);
  }
}

class TestD1Database {
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  prepare(query: string): D1PreparedStatement {
    return new TestD1PreparedStatement(this.#db, query) as unknown as D1PreparedStatement;
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const out: D1Result<T>[] = [];
    for (const s of statements) {
      out.push((await (s as unknown as TestD1PreparedStatement).all<T>()) as D1Result<T>);
    }
    return out;
  }

  async exec(query: string): Promise<D1ExecResult> {
    this.#db.exec(query);
    return { count: 0, duration: 0 };
  }

  withSession(): D1Database {
    return this as unknown as D1Database;
  }
}

export function createTestDb(): D1Database {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec(MIGRATION);
  return new TestD1Database(raw) as unknown as D1Database;
}

export type { Stmt };
