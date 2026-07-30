import Database from 'better-sqlite3';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export const DB_PATH =
  process.env.DB_PATH ?? resolve(__dirname, '../../../data/logist-city.db');

export const SCHEMA_PATH = resolve(__dirname, 'schema.sql');

let _db: Database.Database | null = null;

export function db(): Database.Database {
  if (_db) return _db;
  mkdirSync(dirname(DB_PATH), { recursive: true });
  _db = new Database(DB_PATH);
  _db.pragma('journal_mode = WAL');
  _db.pragma('foreign_keys = ON');
  // Ждём до 5 с при конкурирующей записи вместо мгновенного SQLITE_BUSY.
  _db.pragma('busy_timeout = 5000');
  return _db;
}

export function applySchema(target: Database.Database): void {
  target.exec(readFileSync(SCHEMA_PATH, 'utf8'));
}

export function isInitialised(target: Database.Database): boolean {
  const row = target
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='nomenclature'`)
    .get();
  return Boolean(row);
}

/**
 * Транзакция с немедленным взятием блокировки записи.
 *
 * Используется там, где решение принимается по прочитанным данным
 * (подтверждение резерва читает свободный остаток и тут же его занимает).
 * BEGIN IMMEDIATE исключает состояние гонки между двумя подтверждениями.
 */
export function immediateTransaction<T>(fn: () => T): T {
  const d = db();
  d.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    d.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      d.exec('ROLLBACK');
    } catch {
      /* соединение уже откатилось */
    }
    throw err;
  }
}
