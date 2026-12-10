import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** Корень проекта: сюда разрешаются относительные пути из конфига. */
export const appRoot = resolve(here, '..');

const DEFAULT_CONFIG = {
  storage: { driver: 'sqlite', path: 'data/inventory.db' },
  defaults: { currency: 'RUB', unit: 'шт' },
};

export function loadConfig() {
  const configPath = process.env.INVENTORY_CONFIG
    ? resolve(process.env.INVENTORY_CONFIG)
    : resolve(appRoot, 'inventory.config.json');

  let raw = {};
  try {
    raw = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw new Error(`не удалось прочитать конфиг ${configPath}: ${error.message}`);
    }
  }

  const storage = { ...DEFAULT_CONFIG.storage, ...(raw.storage ?? {}) };
  const defaults = { ...DEFAULT_CONFIG.defaults, ...(raw.defaults ?? {}) };

  if (process.env.INVENTORY_DRIVER) storage.driver = process.env.INVENTORY_DRIVER;
  if (process.env.INVENTORY_DB) storage.path = process.env.INVENTORY_DB;

  if (storage.driver === 'sqlite' && storage.path !== ':memory:' && !isAbsolute(storage.path)) {
    storage.path = resolve(appRoot, storage.path);
  }

  return { storage, defaults, configPath };
}
