/**
 * Реестр драйверов хранения.
 *
 * Драйвер — объект с методами:
 *   driver: string                  — имя драйвера
 *   location: string                — человекочитаемое место хранения (для логов/отчётов)
 *   all(sql, params) -> rows[]      — список строк
 *   get(sql, params) -> row | null  — одна строка
 *   run(sql, params) -> { changes, lastId } — запись
 *   tx(fn) -> any                   — транзакция (fn вызывается синхронно)
 *   close()                         — закрыть соединение
 *
 * SQL используется общий (ANSI-подмножество). Диалектные отличия держим
 * в самом драйвере: DDL, подстановка автозначения id, выражения времени.
 */
const drivers = new Map();

export function registerDriver(name, factory) {
  drivers.set(name, factory);
}

export function createStorage(storageConfig) {
  const factory = drivers.get(storageConfig.driver);
  if (!factory) {
    throw new Error(
      `неизвестный драйвер хранения «${storageConfig.driver}»; доступны: ${[...drivers.keys()].join(', ')}`,
    );
  }
  return factory(storageConfig);
}
