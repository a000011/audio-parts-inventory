const partRef = {
  type: ['string', 'number'],
  description: 'Ссылка на деталь: id, MPN или название',
};

const projectRef = {
  type: ['string', 'number'],
  description: 'Ссылка на проект: id или название',
};

const partFields = {
  name: { type: 'string', description: 'Название, например «Резистор 10 кОм 1% 0.25 Вт» или «Лампа 12AX7 EH»' },
  quantity: { type: 'number', description: 'Количество в unit (по умолчанию штуки)' },
  category: {
    type: 'string',
    description: 'Категория: resistor, capacitor, tube, transformer, opamp, ic, diode, transistor, connector, socket, potentiometer, switch, relay, wire, chassis, pcb, knob, meter, other',
  },
  mpn: { type: 'string', description: 'Part number производителя — нужен для поиска замены и заказа' },
  manufacturer: { type: 'string' },
  description: { type: 'string' },
  specs: {
    type: 'object',
    additionalProperties: true,
    description: 'Ключевые параметры объектом: {"resistance":"10k","tolerance":"1%","power":"0.25W"}',
  },
  package: { type: 'string', description: 'Корпус/исполнение: 0805, DIP-8, TO-92, панелька octal, шасси...' },
  unit: { type: 'string', description: 'Единица измерения: шт, м, пара' },
  location: { type: 'string', description: 'Место хранения: «коробка A3», «ящик лампы», «полка 2»' },
  price: { type: 'number', description: 'Цена за единицу' },
  currency: { type: 'string' },
  supplier: { type: 'string', description: 'Магазин/продавец' },
  purchasedAt: { type: 'string', description: 'Дата покупки, ISO (2026-12-10)' },
  datasheetUrl: { type: 'string' },
  tags: { type: 'array', items: { type: 'string' } },
  notes: { type: 'string' },
};

export function createTools(repo) {
  return [
    {
      name: 'add_parts',
      description:
        'Записать приход деталей: пользователь купил, получил посылку или нашёл детали. Одна позиция на элемент списка. ' +
        'Дубликаты не создаются: если название (или MPN), корпус и specs совпадают с существующей деталью, количество суммируется. ' +
        'Сначала имеет смысл вызвать search_parts, чтобы не завести второй экземпляр той же детали.',
      inputSchema: {
        type: 'object',
        properties: {
          parts: {
            type: 'array',
            minItems: 1,
            description: 'Список купленных/полученных деталей',
            items: { type: 'object', properties: partFields, required: ['name'] },
          },
          mergeExisting: { type: 'boolean', description: 'Сливать с существующей деталью (по умолчанию true)' },
        },
        required: ['parts'],
      },
      handler(args) {
        if (!Array.isArray(args?.parts) || args.parts.length === 0) {
          throw new Error('parts должен быть непустым списком');
        }
        const added = [];
        const merged = [];
        for (const input of args.parts) {
          const result = repo.addPart(input, { mergeExisting: args.mergeExisting !== false });
          const row = {
            id: result.part.id,
            name: result.part.name,
            quantity: result.part.quantity,
            unit: result.part.unit,
            free: result.part.free,
            location: result.part.location,
          };
          (result.merged ? merged : added).push(row);
        }
        return { added, merged, totalPositions: args.parts.length };
      },
    },

    {
      name: 'search_parts',
      description:
        'Найти детали в базе: по названию, MPN, описанию, категории, тегу или месту хранения. ' +
        'Возвращает остаток и свободное количество (free = остаток минус занятое в активных проектах), а также где деталь уже используется. ' +
        'Вызывай перед добавлением новой детали и когда нужно понять, есть ли что-то на складе.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Подстрока для поиска по названию/MPN/описанию/тегам' },
          category: { type: 'string' },
          tag: { type: 'string' },
          location: { type: 'string' },
          onlyAvailable: { type: 'boolean', description: 'Только детали со свободным остатком > 0' },
          limit: { type: 'number', description: 'Сколько вернуть, по умолчанию 25' },
        },
      },
      handler(args) {
        const parts = repo.searchParts(args ?? {});
        return {
          count: parts.length,
          parts: parts.map((part) => ({
            id: part.id,
            name: part.name,
            category: part.category,
            mpn: part.mpn,
            package: part.package,
            quantity: part.quantity,
            unit: part.unit,
            free: part.free,
            location: part.location,
            specs: part.specs,
            tags: part.tags,
            usages: part.usages,
          })),
        };
      },
    },

    {
      name: 'get_part',
      description: 'Карточка одной детали: все поля, свободный остаток, история движений и в каких проектах она используется.',
      inputSchema: {
        type: 'object',
        properties: { part: partRef },
        required: ['part'],
      },
      handler(args) {
        const part = repo.resolvePart(args?.part);
        return { part, history: repo.partHistory(part.id, 20) };
      },
    },

    {
      name: 'update_part',
      description:
        'Изменить поля детали (название, MPN, specs, место хранения, цену и т.д.). quantity здесь — абсолютная корректировка остатка, ' +
        'она пишется в историю как correction; для обычного прихода/расхода используй add_parts или adjust_stock.',
      inputSchema: {
        type: 'object',
        properties: {
          part: partRef,
          ...partFields,
          quantity: { type: 'number', description: 'Новый абсолютный остаток (корректировка)' },
          archived: { type: 'boolean', description: 'Скрыть деталь из поиска (не удаляет историю)' },
        },
        required: ['part'],
      },
      handler(args) {
        const part = repo.resolvePart(args?.part);
        const patch = { ...args };
        delete patch.part;
        const updated = repo.updatePart(part.id, patch);
        return { part: updated };
      },
    },

    {
      name: 'adjust_stock',
      description:
        'Изменить остаток на дельту и записать причину. Для расхода при сборке используй reason=consume и укажи project, ' +
        'для установки детали в готовое устройство — reason=install. Отрицательный остаток запрещён (кроме allowNegative).',
      inputSchema: {
        type: 'object',
        properties: {
          part: partRef,
          delta: { type: 'number', description: 'На сколько изменить: +2 приход, -1 расход' },
          reason: {
            type: 'string',
            enum: ['purchase', 'install', 'consume', 'loss', 'return', 'correction'],
            description: 'Причина движения',
          },
          project: { type: ['string', 'number'], description: 'Проект, к которому относится движение' },
          note: { type: 'string' },
          allowNegative: { type: 'boolean', description: 'Разрешить отрицательный остаток (по умолчанию false)' },
        },
        required: ['part', 'delta', 'reason'],
      },
      handler(args) {
        const part = repo.resolvePart(args?.part);
        const project = args?.project == null ? null : repo.resolveProject(args.project);
        return {
          part: repo.adjustStock({
            partId: part.id,
            delta: args.delta,
            reason: args.reason,
            projectId: project?.id ?? null,
            note: args.note ?? null,
            allowNegative: args.allowNegative === true,
          }),
        };
      },
    },

    {
      name: 'archive_part',
      description: 'Архивировать деталь (списать в небытие, не удаляя историю) или вернуть её из архива.',
      inputSchema: {
        type: 'object',
        properties: {
          part: partRef,
          archived: { type: 'boolean', description: 'true — в архив (по умолчанию), false — вернуть' },
        },
        required: ['part'],
      },
      handler(args) {
        const part = repo.resolvePart(args?.part);
        return { part: repo.archivePart(part.id, args?.archived !== false) };
      },
    },

    {
      name: 'create_project',
      description:
        'Завести проект (устройство, педаль, усилитель, модуль). Статусы: idea, planned, in_progress, paused, done, abandoned. ' +
        'После создания добавь детали через link_part и проверь нехватку через check_bom.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          goal: { type: 'string', description: 'Что должно получиться' },
          status: { type: 'string', enum: ['idea', 'planned', 'in_progress', 'paused', 'done', 'abandoned'] },
          notes: { type: 'string' },
        },
        required: ['name'],
      },
      handler(args) {
        return { project: repo.createProject(args ?? {}) };
      },
    },

    {
      name: 'update_project',
      description: 'Изменить проект: название, описание, цель, заметки, статус.',
      inputSchema: {
        type: 'object',
        properties: {
          project: projectRef,
          name: { type: 'string' },
          description: { type: 'string' },
          goal: { type: 'string' },
          status: { type: 'string', enum: ['idea', 'planned', 'in_progress', 'paused', 'done', 'abandoned'] },
          notes: { type: 'string' },
        },
        required: ['project'],
      },
      handler(args) {
        const project = repo.resolveProject(args?.project);
        const patch = { ...args };
        delete patch.project;
        return { project: repo.updateProject(project.id, patch) };
      },
    },

    {
      name: 'list_projects',
      description: 'Список проектов с количеством позиций; можно фильтровать по статусу и подстроке в названии.',
      inputSchema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['idea', 'planned', 'in_progress', 'paused', 'done', 'abandoned'] },
          query: { type: 'string' },
        },
      },
      handler(args) {
        return { projects: repo.listProjects(args ?? {}) };
      },
    },

    {
      name: 'get_project',
      description:
        'Полный состав проекта: по каждой позиции — сколько нужно, сколько свободно именно для этого проекта, дефицит, ' +
        'где ещё эта деталь стоит и что делать (use_stock / desolder_from:<проект> / order). Плюс вердикт: ready, short или empty.',
      inputSchema: {
        type: 'object',
        properties: { project: projectRef },
        required: ['project'],
      },
      handler(args) {
        const project = repo.resolveProject(args?.project);
        return repo.checkProject(project.id);
      },
    },

    {
      name: 'link_part',
      description:
        'Привязать деталь к проекту: «эта деталь используется в этом устройстве». state=installed — уже стоит/спаяна, ' +
        'state=planned — запланирована (по умолчанию), used_up — израсходована, removed — снята. Занятое количество уменьшает free у детали.',
      inputSchema: {
        type: 'object',
        properties: {
          project: projectRef,
          part: partRef,
          quantity: { type: 'number', description: 'Сколько нужно/стоит, по умолчанию 1' },
          role: { type: 'string', description: 'Роль в схеме: «анодный трансформатор», «катодный резистор», «в БП»' },
          state: { type: 'string', enum: ['planned', 'installed', 'used_up', 'removed'] },
          notes: { type: 'string' },
        },
        required: ['project', 'part'],
      },
      handler(args) {
        const project = repo.resolveProject(args?.project);
        const part = repo.resolvePart(args?.part);
        const result = repo.linkPart({
          projectId: project.id,
          partId: part.id,
          quantity: args?.quantity ?? 1,
          role: args?.role ?? null,
          state: args?.state ?? 'planned',
          notes: args?.notes ?? null,
        });
        return { project: result.project, part: result.part, bom: repo.checkProject(project.id) };
      },
    },

    {
      name: 'unlink_part',
      description: 'Убрать деталь из проекта (позиция удаляется из состава, остаток детали освобождается).',
      inputSchema: {
        type: 'object',
        properties: {
          project: projectRef,
          part: partRef,
          role: { type: 'string', description: 'Если у детали в проекте несколько ролей — уточни какую' },
        },
        required: ['project'],
      },
      handler(args) {
        const project = repo.resolveProject(args?.project);
        const part = args?.part == null ? null : repo.resolvePart(args.part);
        return repo.unlinkPart({
          projectId: project.id,
          partId: part?.id ?? null,
          role: args?.role ?? null,
        });
      },
    },

    {
      name: 'check_bom',
      description:
        'Проверить наличие под будущий проект. Два режима: указать project (проверяет его состав из link_part) ' +
        'или items — список «что понадобится» ещё до создания проекта: [{name:"Резистор 10к 0.25Вт", quantity:4}, {part:"12AX7", quantity:1}]. ' +
        'По каждой позиции вернёт: есть на складе (use_stock), не хватает и где стоит в других устройствах (desolder_from:...) или надо заказывать (order, с mpn).',
      inputSchema: {
        type: 'object',
        properties: {
          project: projectRef,
          items: {
            type: 'array',
            description: 'Позиции для проверки, когда проекта ещё нет',
            items: {
              type: 'object',
              properties: {
                part: partRef,
                name: { type: 'string', description: 'Название/описание, если ссылки на деталь нет' },
                quantity: { type: 'number' },
                note: { type: 'string' },
              },
            },
          },
        },
      },
      handler(args) {
        const project = args?.project == null ? null : repo.resolveProject(args.project);
        if (Array.isArray(args?.items) && args.items.length > 0) {
          return repo.checkItems(args.items, { projectId: project?.id ?? null });
        }
        if (!project) throw new Error('укажи project или непустой список items');
        return repo.checkProject(project.id);
      },
    },

    {
      name: 'inventory_summary',
      description:
        'Сводка по складу и проектам: сколько деталей и единиц, суммарная стоимость, категории, места хранения, что закончилось, последние проекты.',
      inputSchema: { type: 'object', properties: {} },
      handler() {
        return repo.summary();
      },
    },
  ];
}
