import {
  asNumber,
  jsonText,
  normalizeKey,
  normalizeSpecs,
  optionalText,
  parseJson,
  requireText,
  round,
  searchText,
  toBool,
} from './util.mjs';

export const PROJECT_STATUSES = ['idea', 'planned', 'in_progress', 'paused', 'done', 'abandoned'];
export const USAGE_STATES = ['planned', 'installed', 'used_up', 'removed'];
export const ARCHIVED_PROJECT_STATUSES = ['done', 'abandoned'];

const ACTIVE_PROJECTS = `pr.status IN ('idea','planned','in_progress','paused')`;
const LIVE_USAGES = `pp.state IN ('planned','installed')`;

export function createRepo(storage, defaults = {}) {
  const all = (sql, params) => storage.all(sql, params);
  const get = (sql, params) => storage.get(sql, params);
  const run = (sql, params) => storage.run(sql, params);
  // Диалектное выражение «сейчас»: SQLite datetime('now'), Postgres now().
  const NOW = storage.now ?? "datetime('now')";

  // ── строки БД -> доменные объекты ──────────────────────────────────────────

  function toPart(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      name: row.name,
      category: row.category ?? null,
      mpn: row.mpn ?? null,
      manufacturer: row.manufacturer ?? null,
      description: row.description ?? null,
      specs: parseJson(row.specs, {}),
      package: row.package ?? null,
      quantity: round(row.quantity),
      unit: row.unit ?? 'шт',
      location: row.location ?? null,
      price: row.price == null ? null : Number(row.price),
      currency: row.currency ?? null,
      supplier: row.supplier ?? null,
      purchasedAt: row.purchased_at ?? null,
      datasheetUrl: row.datasheet_url ?? null,
      tags: parseJson(row.tags, []),
      notes: row.notes ?? null,
      archived: toBool(row.archived),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function toProject(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      name: row.name,
      description: row.description ?? null,
      goal: row.goal ?? null,
      status: row.status,
      notes: row.notes ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  // ── занятость и свободный остаток ─────────────────────────────────────────

  function usageRows(partIds, excludeProjectId = null) {
    const ids = [...new Set(partIds)].filter((id) => id != null);
    if (ids.length === 0) return [];

    let sql = `SELECT pp.part_id, pp.quantity, pp.role, pp.state, pp.notes,
                      pp.project_id, pr.name AS project_name, pr.status AS project_status
                 FROM project_parts pp
                 JOIN projects pr ON pr.id = pp.project_id
                WHERE pp.part_id IN (${ids.map(() => '?').join(',')})
                  AND ${LIVE_USAGES}
                  AND ${ACTIVE_PROJECTS}`;
    const params = [...ids];
    if (excludeProjectId != null) {
      sql += ' AND pp.project_id <> ?';
      params.push(excludeProjectId);
    }
    return all(sql, params);
  }

  function decorate(part, rows) {
    const mine = rows.filter((row) => Number(row.part_id) === part.id);
    const reserved = mine.reduce((sum, row) => sum + Number(row.quantity), 0);
    return {
      ...part,
      reserved: round(reserved),
      free: round(part.quantity - reserved),
      usages: mine.map((row) => ({
        projectId: Number(row.project_id),
        project: row.project_name,
        projectStatus: row.project_status,
        state: row.state,
        quantity: round(row.quantity),
        role: row.role ?? null,
      })),
    };
  }

  function getPartRow(id) {
    return get('SELECT * FROM parts WHERE id = ?', [id]);
  }

  function getPart(id) {
    const part = toPart(getPartRow(id));
    if (!part) return null;
    return decorate(part, usageRows([part.id]));
  }

  function partById(id) {
    const part = toPart(getPartRow(id));
    if (!part) return null;
    return decorate(part, usageRows([part.id]));
  }

  // ── поиск / разрешение ссылок ─────────────────────────────────────────────

  function searchParts(options = {}) {
    const limit = Math.min(Math.max(Number(options.limit ?? 25), 1), 200);
    const where = ['archived = 0'];
    const params = [];

    // Поиск идёт по нормализованной строке: SQLite lower()/LIKE не умеют кириллицу.
    if (options.query) {
      where.push('search_text LIKE ?');
      params.push(`%${normalizeKey(options.query)}%`);
    }

    // Фильтры по категории/месту/тегу применяем в JS — кириллица и регистр не важны.
    const rows = all(
      `SELECT * FROM parts WHERE ${where.join(' AND ')} ORDER BY name_key LIMIT 1000`,
      params,
    );
    let parts = rows.map(toPart);

    if (options.category) {
      const needle = normalizeKey(options.category);
      parts = parts.filter((part) => normalizeKey(part.category) === needle);
    }
    if (options.location) {
      const needle = normalizeKey(options.location);
      parts = parts.filter((part) => normalizeKey(part.location).includes(needle));
    }
    if (options.tag) {
      const needle = normalizeKey(options.tag);
      parts = parts.filter((part) => (part.tags ?? []).some((tag) => normalizeKey(tag).includes(needle)));
    }

    const usages = usageRows(parts.map((part) => part.id));
    let decorated = parts.map((part) => decorate(part, usages));
    if (options.onlyAvailable) decorated = decorated.filter((part) => part.free > 0);
    return decorated.slice(0, limit);
  }

  function resolvePart(ref) {
    if (ref == null || ref === '') throw new Error('не указана деталь: нужен id, mpn или название');
    const text = String(ref).trim();

    if (/^\d+$/.test(text)) {
      const byId = getPart(Number(text));
      if (byId) return byId;
    }

    const key = normalizeKey(text);
    const exact = get(
      `SELECT * FROM parts WHERE archived = 0
        AND (name_key = ? OR mpn_key = ?)
        ORDER BY id LIMIT 1`,
      [key, key],
    );
    if (exact) return decorate(toPart(exact), usageRows([Number(exact.id)]));

    const similar = searchParts({ query: text, limit: 6 });
    if (similar.length === 1) return similar[0];
    if (similar.length > 1) {
      const list = similar.map((part) => `#${part.id} ${part.name}${part.mpn ? ` (${part.mpn})` : ''}`).join('; ');
      throw new Error(`неоднозначная ссылка «${text}», подходит несколько деталей: ${list}. Уточни id или mpn.`);
    }
    throw new Error(`деталь «${text}» не найдена в базе`);
  }

  // ── приход и движение остатков ────────────────────────────────────────────

  function findMergeCandidate({ name, mpn, pkg, specs }) {
    const nameKey = normalizeKey(name);
    const mpnKey = mpn ? normalizeKey(mpn) : null;
    const rows = all(
      `SELECT * FROM parts WHERE archived = 0 AND (name_key = ? OR (? IS NOT NULL AND mpn_key = ?))`,
      [nameKey, mpnKey, mpnKey],
    );
    return rows
      .map(toPart)
      .find(
        (part) =>
          normalizeKey(part.package) === normalizeKey(pkg) &&
          jsonText(part.specs) === jsonText(specs),
      ) ?? null;
  }

  /** Пересчитать нормализованные ключи детали (после вставки или правки полей). */
  function refreshKeys(id) {
    const part = toPart(getPartRow(id));
    if (!part) return;
    run('UPDATE parts SET name_key = ?, mpn_key = ?, search_text = ? WHERE id = ?', [
      normalizeKey(part.name),
      part.mpn ? normalizeKey(part.mpn) : null,
      searchText(part),
      id,
    ]);
  }

  function logStock(partId, delta, reason, projectId = null, note = null) {
    if (!delta) return;
    run(
      'INSERT INTO stock_events (part_id, delta, reason, project_id, note) VALUES (?, ?, ?, ?, ?)',
      [partId, delta, reason, projectId, note],
    );
  }

  function addPart(input, { mergeExisting = true } = {}) {
    const name = requireText(input.name, 'name');
    const quantity = asNumber(input.quantity ?? 0, 'quantity') ?? 0;
    const specs = normalizeSpecs(input.specs);
    const pkg = optionalText(input.package);
    const mpn = optionalText(input.mpn);

    const merged = findMergeCandidate({ name, mpn, pkg, specs });
    if (merged && mergeExisting) {
      run(
        `UPDATE parts SET quantity = quantity + ?,
           price = COALESCE(?, price), currency = COALESCE(?, currency),
           supplier = COALESCE(?, supplier), purchased_at = COALESCE(?, purchased_at),
           location = COALESCE(?, location), updated_at = ${NOW}
         WHERE id = ?`,
        [
          quantity,
          asNumber(input.price, 'price'),
          optionalText(input.currency),
          optionalText(input.supplier),
          optionalText(input.purchasedAt),
          optionalText(input.location),
          merged.id,
        ],
      );
      logStock(merged.id, quantity, 'purchase', null, optionalText(input.notes) ?? 'докупка');
      refreshKeys(merged.id);
      return { part: partById(merged.id), merged: true };
    }

    const tags = Array.isArray(input.tags) ? input.tags : [];
    const search = searchText({
      name,
      mpn,
      description: input.description,
      category: input.category,
      package: pkg,
      location: input.location,
      notes: input.notes,
      tags,
      specs,
    });

    const result = run(
      `INSERT INTO parts (name, name_key, category, mpn, mpn_key, search_text, manufacturer,
                          description, specs, package, quantity, unit, location, price, currency,
                          supplier, purchased_at, datasheet_url, tags, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name,
        normalizeKey(name),
        optionalText(input.category),
        mpn,
        mpn ? normalizeKey(mpn) : null,
        search,
        optionalText(input.manufacturer),
        optionalText(input.description),
        JSON.stringify(specs),
        pkg,
        quantity,
        optionalText(input.unit) ?? defaults.unit ?? 'шт',
        optionalText(input.location),
        asNumber(input.price, 'price'),
        optionalText(input.currency) ?? defaults.currency ?? 'RUB',
        optionalText(input.supplier),
        optionalText(input.purchasedAt),
        optionalText(input.datasheetUrl),
        JSON.stringify(tags),
        optionalText(input.notes),
      ],
    );
    logStock(result.lastId, quantity, 'purchase', null, optionalText(input.notes));
    return { part: partById(result.lastId), merged: false };
  }

  const PART_COLUMNS = {
    name: 'name',
    category: 'category',
    mpn: 'mpn',
    manufacturer: 'manufacturer',
    description: 'description',
    package: 'package',
    unit: 'unit',
    location: 'location',
    price: 'price',
    currency: 'currency',
    supplier: 'supplier',
    purchasedAt: 'purchased_at',
    datasheetUrl: 'datasheet_url',
    notes: 'notes',
  };

  function updatePart(id, patch = {}) {
    const current = getPartRow(id);
    if (!current) throw new Error(`деталь #${id} не найдена`);

    const sets = [];
    const params = [];
    for (const [key, column] of Object.entries(PART_COLUMNS)) {
      if (patch[key] === undefined) continue;
      sets.push(`${column} = ?`);
      if (key === 'name') params.push(requireText(patch.name, 'name'));
      else if (key === 'price') params.push(asNumber(patch[key], key));
      else params.push(optionalText(patch[key]));
    }
    if (patch.specs !== undefined) {
      sets.push('specs = ?');
      params.push(JSON.stringify(normalizeSpecs(patch.specs)));
    }
    if (patch.tags !== undefined) {
      sets.push('tags = ?');
      params.push(JSON.stringify(Array.isArray(patch.tags) ? patch.tags : []));
    }
    if (patch.archived !== undefined) {
      sets.push('archived = ?');
      params.push(patch.archived ? 1 : 0);
    }

    let delta = null;
    if (patch.quantity !== undefined) {
      const next = asNumber(patch.quantity, 'quantity');
      if (next == null || next < 0) throw new Error('quantity должно быть неотрицательным числом');
      delta = round(next - Number(current.quantity));
      sets.push('quantity = ?');
      params.push(next);
    }

    if (sets.length === 0) return partById(id);
    sets.push(`updated_at = ${NOW}`);
    params.push(id);
    run(`UPDATE parts SET ${sets.join(', ')} WHERE id = ?`, params);
    refreshKeys(id);

    if (delta) logStock(id, delta, 'correction', null, optionalText(patch.note) ?? 'ручная корректировка');
    return partById(id);
  }

  function adjustStock({ partId, delta, reason, projectId = null, note = null, allowNegative = false }) {
    const current = getPartRow(partId);
    if (!current) throw new Error(`деталь #${partId} не найдена`);
    const amount = asNumber(delta, 'delta');
    if (amount == null || amount === 0) throw new Error('delta должна быть отличным от нуля числом');

    const next = Number(current.quantity) + amount;
    if (next < 0 && !allowNegative) {
      throw new Error(
        `остаток детали #${partId} (${current.name}) равен ${current.quantity}, списать ${Math.abs(amount)} нельзя`,
      );
    }
    if (!reason) throw new Error('нужна причина движения: purchase, install, consume, loss, return, correction');
    run(`UPDATE parts SET quantity = ?, updated_at = ${NOW} WHERE id = ?`, [round(next), partId]);
    logStock(partId, amount, reason, projectId, note);
    return partById(partId);
  }

  function archivePart(id, archived = true) {
    const part = getPartRow(id);
    if (!part) throw new Error(`деталь #${id} не найдена`);
    run(`UPDATE parts SET archived = ?, updated_at = ${NOW} WHERE id = ?`, [archived ? 1 : 0, id]);
    return partById(id);
  }

  function partHistory(partId, limit = 20) {
    return all(
      `SELECT e.delta, e.reason, e.note, e.created_at, pr.name AS project
         FROM stock_events e LEFT JOIN projects pr ON pr.id = e.project_id
        WHERE e.part_id = ? ORDER BY e.id DESC LIMIT ?`,
      [partId, limit],
    ).map((row) => ({
      delta: round(row.delta),
      reason: row.reason,
      project: row.project ?? null,
      note: row.note ?? null,
      at: row.created_at,
    }));
  }

  // ── проекты ───────────────────────────────────────────────────────────────

  function projectById(id) {
    return toProject(get('SELECT * FROM projects WHERE id = ?', [id]));
  }

  /** Поиск проекта по имени без учёта регистра — в JS, потому что SQLite не знает кириллицу. */
  function projectByName(name) {
    const key = normalizeKey(name);
    return all('SELECT * FROM projects').find((row) => normalizeKey(row.name) === key) ?? null;
  }

  function resolveProject(ref) {
    if (ref == null || ref === '') throw new Error('не указан проект: нужен id или название');
    const text = String(ref).trim();
    if (/^\d+$/.test(text)) {
      const byId = projectById(Number(text));
      if (byId) return byId;
    }
    const exact = projectByName(text);
    if (exact) return toProject(exact);

    const key = normalizeKey(text);
    const similar = all('SELECT * FROM projects')
      .filter((row) => normalizeKey(row.name).includes(key))
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
      .slice(0, 6);
    if (similar.length === 1) return toProject(similar[0]);
    if (similar.length > 1) {
      throw new Error(
        `неоднозначное название проекта «${text}»: ${similar.map((row) => `#${row.id} ${row.name}`).join('; ')}`,
      );
    }
    throw new Error(`проект «${text}» не найден`);
  }

  function createProject(input) {
    const name = requireText(input.name, 'name');
    const status = input.status ?? 'idea';
    if (!PROJECT_STATUSES.includes(status)) {
      throw new Error(`недопустимый статус «${status}»; допустимы: ${PROJECT_STATUSES.join(', ')}`);
    }
    const duplicate = projectByName(name);
    if (duplicate) throw new Error(`проект «${duplicate.name}» уже есть (id ${duplicate.id})`);

    const result = run(
      'INSERT INTO projects (name, description, goal, status, notes) VALUES (?, ?, ?, ?, ?)',
      [name, optionalText(input.description), optionalText(input.goal), status, optionalText(input.notes)],
    );
    return projectById(result.lastId);
  }

  function updateProject(id, patch = {}) {
    if (!get('SELECT id FROM projects WHERE id = ?', [id])) throw new Error(`проект #${id} не найден`);
    const sets = [];
    const params = [];
    for (const key of ['name', 'description', 'goal', 'notes']) {
      if (patch[key] === undefined) continue;
      const column = key === 'name' ? 'name' : key;
      const value = key === 'name' ? requireText(patch[key], 'name') : optionalText(patch[key]);
      if (key === 'name') {
        const duplicate = projectByName(value);
        if (duplicate && duplicate.id !== id) {
          throw new Error(`проект «${duplicate.name}» уже есть (id ${duplicate.id})`);
        }
      }
      sets.push(`${column} = ?`);
      params.push(value);
    }
    if (patch.status !== undefined) {
      if (!PROJECT_STATUSES.includes(patch.status)) {
        throw new Error(`недопустимый статус «${patch.status}»; допустимы: ${PROJECT_STATUSES.join(', ')}`);
      }
      sets.push('status = ?');
      params.push(patch.status);
    }
    if (sets.length === 0) return projectById(id);
    sets.push(`updated_at = ${NOW}`);
    params.push(id);
    run(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`, params);
    return projectById(id);
  }

  function listProjects(options = {}) {
    const where = [];
    const params = [];
    if (options.status) {
      where.push('status = ?');
      params.push(options.status);
    }
    if (options.query) {
      where.push("(lower(name) LIKE lower(?) OR lower(coalesce(description, '')) LIKE lower(?) OR lower(coalesce(goal, '')) LIKE lower(?))");
      const needle = `%${options.query}%`;
      params.push(needle, needle, needle);
    }
    const rows = all(
      `SELECT * FROM projects ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC LIMIT ?`,
      [...params, Math.min(Number(options.limit ?? 50), 200)],
    );
    return rows.map((row) => {
      const project = toProject(row);
      const stats = get(
        `SELECT COUNT(*) AS lines, COALESCE(SUM(quantity), 0) AS qty
           FROM project_parts WHERE project_id = ? AND state IN ('planned','installed')`,
        [project.id],
      );
      return { ...project, lines: Number(stats.lines), quantity: round(stats.qty) };
    });
  }

  // ── связь «деталь в проекте» ──────────────────────────────────────────────

  function linkPart({ projectId, partId, quantity = 1, role = null, state = 'planned', notes = null }) {
    if (!USAGE_STATES.includes(state)) {
      throw new Error(`недопустимое состояние «${state}»; допустимы: ${USAGE_STATES.join(', ')}`);
    }
    const project = projectById(projectId);
    if (!project) throw new Error(`проект #${projectId} не найден`);
    if (!getPartRow(partId)) throw new Error(`деталь #${partId} не найдена`);
    const amount = asNumber(quantity, 'quantity');
    if (amount == null || amount <= 0) throw new Error('quantity должно быть положительным числом');

    const existing = get(
      `SELECT id FROM project_parts
        WHERE project_id = ? AND part_id = ? AND lower(coalesce(role, '')) = lower(coalesce(?, ''))`,
      [projectId, partId, role],
    );
    if (existing) {
      run(
        `UPDATE project_parts SET quantity = ?, state = ?, notes = COALESCE(?, notes), updated_at = ${NOW} WHERE id = ?`,
        [amount, state, optionalText(notes), Number(existing.id)],
      );
    } else {
      run(
        'INSERT INTO project_parts (project_id, part_id, quantity, role, state, notes) VALUES (?, ?, ?, ?, ?, ?)',
        [projectId, partId, amount, optionalText(role), state, optionalText(notes)],
      );
    }
    run(`UPDATE projects SET updated_at = ${NOW} WHERE id = ?`, [projectId]);
    return { project: projectById(projectId), part: partById(partId) };
  }

  function unlinkPart({ projectId, partId = null, role = null }) {
    const project = projectById(projectId);
    if (!project) throw new Error(`проект #${projectId} не найден`);
    const where = ['project_id = ?'];
    const params = [projectId];
    if (partId != null) {
      where.push('part_id = ?');
      params.push(partId);
    }
    if (role != null) {
      where.push("lower(coalesce(role, '')) = lower(?)");
      params.push(role);
    }
    if (where.length === 1) throw new Error('нужно указать деталь (part) или роль (role), чтобы было что убирать');
    const result = run(`DELETE FROM project_parts WHERE ${where.join(' AND ')}`, params);
    if (!result.changes) throw new Error('такая позиция в проекте не найдена');
    run(`UPDATE projects SET updated_at = ${NOW} WHERE id = ?`, [projectId]);
    return { removed: result.changes, project: projectById(projectId) };
  }

  // ── состав проекта и проверка наличия ─────────────────────────────────────

  function bomLines(projectId) {
    const rows = all(
      `SELECT pp.id AS line_id, pp.quantity AS line_quantity, pp.role AS line_role,
              pp.state AS line_state, pp.notes AS line_notes, p.*
         FROM project_parts pp JOIN parts p ON p.id = pp.part_id
        WHERE pp.project_id = ?
        ORDER BY CASE pp.state WHEN 'installed' THEN 0 WHEN 'planned' THEN 1 ELSE 2 END, p.name COLLATE NOCASE`,
      [projectId],
    );
    if (rows.length === 0) return [];

    // После алиасов p.* даёт поля детали (id — это parts.id), а строки связки — line_*.
    const partIds = rows.map((row) => Number(row.id));
    const usages = usageRows(partIds, projectId);
    const usagesByPart = new Map();
    for (const row of usages) {
      const list = usagesByPart.get(Number(row.part_id)) ?? [];
      list.push(row);
      usagesByPart.set(Number(row.part_id), list);
    }

    return rows.map((row) => {
      const part = toPart(row);
      const need = round(row.line_quantity);
      const state = row.line_state;
      const foreign = (usagesByPart.get(part.id) ?? []).map((usage) => ({
        projectId: Number(usage.project_id),
        project: usage.project_name,
        state: usage.state,
        quantity: round(usage.quantity),
        role: usage.role ?? null,
      }));
      const committedElsewhere = foreign.reduce((sum, usage) => sum + usage.quantity, 0);
      const free = round(part.quantity - committedElsewhere);
      const shortage = state === 'planned' ? round(Math.max(0, need - free)) : 0;

      const options = [];
      if (state === 'planned') {
        if (shortage === 0) {
          options.push('use_stock');
        } else {
          for (const usage of foreign.filter((item) => item.state === 'installed')) {
            options.push(`desolder_from:${usage.project}`);
          }
          options.push('order');
        }
      }

      return {
        lineId: Number(row.line_id),
        part: {
          id: part.id,
          name: part.name,
          mpn: part.mpn,
          package: part.package,
          category: part.category,
          specs: part.specs,
          quantity: part.quantity,
          location: part.location,
        },
        need,
        role: row.line_role ?? null,
        state,
        notes: row.line_notes ?? null,
        freeForThisProject: free,
        shortage,
        status: state === 'planned' ? (shortage === 0 ? 'available' : free > 0 ? 'partial' : 'missing') : state,
        installedElsewhere: foreign.filter((usage) => usage.state === 'installed'),
        options,
      };
    });
  }

  function checkProject(projectId) {
    const project = projectById(projectId);
    if (!project) throw new Error(`проект #${projectId} не найден`);
    const lines = bomLines(projectId);
    const planned = lines.filter((line) => line.state === 'planned');
    const missing = planned.filter((line) => line.shortage > 0);

    return {
      project,
      verdict: planned.length === 0 ? 'empty' : missing.length === 0 ? 'ready' : 'short',
      totals: {
        lines: lines.length,
        planned: planned.length,
        installed: lines.filter((line) => line.state === 'installed').length,
        readyLines: planned.length - missing.length,
        missingLines: missing.length,
        missingPositions: round(missing.reduce((sum, line) => sum + line.shortage, 0)),
      },
      bom: lines,
    };
  }

  /**
   * Проверка гипотетического состава: детали ещё не привязаны к проекту.
   * items: [{ part?: ref, name?: string, quantity?: number }]
   */
  function checkItems(items, { projectId = null } = {}) {
    if (!Array.isArray(items) || items.length === 0) throw new Error('нужен непустой список items');

    const project = projectId == null ? null : projectById(projectId);
    const results = [];
    let unknown = 0;
    let short = 0;

    for (const item of items) {
      const need = asNumber(item.quantity ?? 1, 'quantity');
      const label = item.part ?? item.name ?? '(без названия)';
      let part = null;
      let candidates = [];

      try {
        part = resolvePart(item.part ?? item.name);
        if (item.name && !item.part) {
          // разрешили по имени — покажем, что именно нашли
          candidates = searchParts({ query: item.name, limit: 3 }).map((candidate) => ({
            id: candidate.id,
            name: candidate.name,
            mpn: candidate.mpn,
            free: candidate.free,
          }));
        }
      } catch (error) {
        const similar = item.name ? searchParts({ query: item.name, limit: 5 }) : [];
        if (similar.length === 1) {
          part = similar[0];
          candidates = similar.map((candidate) => ({ id: candidate.id, name: candidate.name, mpn: candidate.mpn, free: candidate.free }));
        } else {
          unknown += 1;
          results.push({
            request: label,
            need: round(need),
            status: 'unknown',
            reason: error.message,
            suggestions: similar.map((candidate) => ({ id: candidate.id, name: candidate.name, mpn: candidate.mpn })),
          });
          continue;
        }
      }

      const usages = usageRows([part.id], project?.id ?? null);
      const committed = usages.reduce((sum, usage) => sum + Number(usage.quantity), 0);
      const free = round(part.quantity - committed);
      const shortage = round(Math.max(0, need - free));
      const installedElsewhere = usages
        .filter((usage) => usage.state === 'installed')
        .map((usage) => ({
          projectId: Number(usage.project_id),
          project: usage.project_name,
          quantity: round(usage.quantity),
          role: usage.role ?? null,
        }));

      const options = [];
      if (shortage === 0) options.push('use_stock');
      else {
        for (const usage of installedElsewhere) options.push(`desolder_from:${usage.project}`);
        options.push('order');
      }
      if (shortage > 0) short += 1;

      results.push({
        request: label,
        need: round(need),
        part: {
          id: part.id,
          name: part.name,
          mpn: part.mpn,
          package: part.package,
          category: part.category,
          specs: part.specs,
          quantity: part.quantity,
          location: part.location,
        },
        matchedBy: item.part ? 'reference' : 'name',
        candidates,
        free,
        shortage,
        status: shortage === 0 ? 'available' : free > 0 ? 'partial' : 'missing',
        installedElsewhere,
        options,
      });
    }

    return {
      project,
      verdict: unknown === results.length ? 'unknown' : short === 0 && unknown === 0 ? 'ready' : 'short',
      totals: { items: results.length, short, unknown },
      items: results,
    };
  }

  // ── сводка ────────────────────────────────────────────────────────────────

  function summary() {
    const totals = get(
      `SELECT COUNT(*) AS parts, COALESCE(SUM(quantity), 0) AS units,
              COALESCE(SUM(CASE WHEN price IS NULL THEN 0 ELSE price * quantity END), 0) AS value
         FROM parts WHERE archived = 0`,
    );
    const categories = all(
      `SELECT COALESCE(NULLIF(TRIM(category), ''), 'без категории') AS category,
              COUNT(*) AS parts, COALESCE(SUM(quantity), 0) AS units
         FROM parts WHERE archived = 0
        GROUP BY COALESCE(NULLIF(TRIM(category), ''), 'без категории')
        ORDER BY parts DESC LIMIT 20`,
    ).map((row) => ({ category: row.category, parts: Number(row.parts), units: round(row.units) }));

    const projects = all(
      `SELECT pr.id, pr.name, pr.status,
              (SELECT COUNT(*) FROM project_parts pp WHERE pp.project_id = pr.id) AS lines
         FROM projects pr ORDER BY pr.updated_at DESC LIMIT 20`,
    ).map((row) => ({ id: Number(row.id), name: row.name, status: row.status, lines: Number(row.lines) }));

    const outOfStock = all(
      'SELECT id, name FROM parts WHERE archived = 0 AND quantity <= 0 ORDER BY name LIMIT 15',
    ).map((row) => ({ id: Number(row.id), name: row.name }));

    const locations = all(
      `SELECT location, COUNT(*) AS parts FROM parts
        WHERE archived = 0 AND location IS NOT NULL AND TRIM(location) <> ''
        GROUP BY location ORDER BY parts DESC LIMIT 15`,
    ).map((row) => ({ location: row.location, parts: Number(row.parts) }));

    return {
      storage: storage.location,
      parts: Number(totals.parts),
      units: round(totals.units),
      value: round(totals.value),
      categories,
      projects,
      outOfStock,
      locations,
    };
  }

  return {
    storage,
    // части
    addPart,
    updatePart,
    archivePart,
    adjustStock,
    getPart,
    partById,
    searchParts,
    resolvePart,
    partHistory,
    // проекты
    createProject,
    updateProject,
    getProject: projectById,
    listProjects,
    resolveProject,
    // связи
    linkPart,
    unlinkPart,
    bomLines,
    checkProject,
    checkItems,
    summary,
  };
}
