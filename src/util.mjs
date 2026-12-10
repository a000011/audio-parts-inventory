export function parseJson(text, fallback) {
  if (text == null || text === '') return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function round(n, digits = 3) {
  const factor = 10 ** digits;
  return Math.round((Number(n) + Number.EPSILON) * factor) / factor;
}

export function toBool(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

/** Стабильный JSON: ключи отсортированы, значения нормализованы — для сравнения спецификаций. */
export function jsonText(value) {
  if (value == null) return '{}';
  if (typeof value !== 'object' || Array.isArray(value)) return JSON.stringify(value);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    const v = value[key];
    if (v === undefined) continue;
    out[key.toLowerCase().trim()] = typeof v === 'string' ? v.trim().toLowerCase() : v;
  }
  return JSON.stringify(out);
}

export function normalizeSpecs(specs) {
  if (specs == null) return {};
  if (typeof specs === 'string') return parseJson(specs, {});
  if (typeof specs !== 'object' || Array.isArray(specs)) return {};
  const out = {};
  for (const [key, value] of Object.entries(specs)) {
    if (value === undefined || value === '') continue;
    out[String(key)] = value;
  }
  return out;
}

export function requireText(value, field) {
  const text = value == null ? '' : String(value).trim();
  if (!text) throw new Error(`поле «${field}» обязательно`);
  return text;
}

export function optionalText(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

export function asNumber(value, field) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`поле «${field}» должно быть числом`);
  return n;
}

/**
 * Ключ для сравнения и поиска: SQLite'шные lower()/NOCASE не знают кириллицы,
 * поэтому нормализуем строки в JS (в нижний регистр, ё -> е, схлопнутые пробелы)
 * и храним их в отдельных колонках name_key / mpn_key / search_text.
 */
export function normalizeKey(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Одна строка, по которой ищется деталь: название, MPN, описание, теги, specs. */
export function searchText(part) {
  const tags = Array.isArray(part.tags) ? part.tags.join(' ') : '';
  const specs = part.specs && typeof part.specs === 'object' ? Object.values(part.specs).join(' ') : '';
  return [part.name, part.mpn, part.description, part.category, part.package, part.location, part.notes, tags, specs]
    .filter((value) => value != null && value !== '')
    .map(normalizeKey)
    .join(' | ');
}

