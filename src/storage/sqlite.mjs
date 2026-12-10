import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { registerDriver } from './index.mjs';
import { sqliteSchema } from './sqlite-schema.mjs';
import { normalizeKey, searchText } from '../util.mjs';

/**
 * node:sqlite принимает только null / number / bigint / string / Uint8Array,
 * поэтому приводим значения заранее: undefined -> null, boolean -> 0/1,
 * объекты -> JSON-строка.
 */
function bind(params) {
  return (params ?? []).map((value) => {
    if (value === undefined || value === null) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value === 'object') {
      if (value instanceof Uint8Array) return value;
      return JSON.stringify(value);
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new Error('в параметрах SQL встретилось нечисловое число');
    }
    return value;
  });
}

function safeParse(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/**
 * Минимальные миграции поверх CREATE TABLE IF NOT EXISTS:
 * добавляем колонки нормализованных ключей и заполняем их для старых строк.
 */
function migrate(db) {
  const columns = new Set(db.prepare('PRAGMA table_info(parts)').all().map((row) => row.name));
  const additions = [
    ['name_key', "TEXT NOT NULL DEFAULT ''"],
    ['mpn_key', 'TEXT'],
    ['search_text', "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [name, ddl] of additions) {
    if (!columns.has(name)) db.exec(`ALTER TABLE parts ADD COLUMN ${name} ${ddl}`);
  }
  db.exec('DROP INDEX IF EXISTS idx_parts_mpn');

  const stale = db
    .prepare(
      `SELECT id, name, mpn, description, category, package, location, notes, tags, specs
         FROM parts WHERE name_key = ''`,
    )
    .all();
  if (stale.length === 0) return;

  const update = db.prepare('UPDATE parts SET name_key = ?, mpn_key = ?, search_text = ? WHERE id = ?');
  for (const row of stale) {
    const part = {
      name: row.name,
      mpn: row.mpn,
      description: row.description,
      category: row.category,
      package: row.package,
      location: row.location,
      notes: row.notes,
      tags: safeParse(row.tags, []),
      specs: safeParse(row.specs, {}),
    };
    update.run(normalizeKey(part.name), part.mpn ? normalizeKey(part.mpn) : null, searchText(part), row.id);
  }
}

export function createSqliteStorage({ path }) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });

  const db = new DatabaseSync(path);
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  for (const statement of sqliteSchema) db.exec(statement);
  migrate(db);

  return {
    driver: 'sqlite',
    location: path,
    /** SQL-выражение текущего времени для этого диалекта. */
    now: "datetime('now')",
    all(sql, params) {
      return db.prepare(sql).all(...bind(params));
    },
    get(sql, params) {
      return db.prepare(sql).get(...bind(params)) ?? null;
    },
    run(sql, params) {
      const result = db.prepare(sql).run(...bind(params));
      return { changes: Number(result.changes ?? 0), lastId: Number(result.lastInsertRowid ?? 0) };
    },
    tx(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const value = fn();
        db.exec('COMMIT');
        return value;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close() {
      db.close();
    },
  };
}

registerDriver('sqlite', createSqliteStorage);
