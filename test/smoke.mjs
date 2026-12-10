import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSqliteStorage } from '../src/storage/sqlite.mjs';
import { createRepo } from '../src/repo.mjs';
import { createTools } from '../src/tools.mjs';

const dir = mkdtempSync(join(tmpdir(), 'audio-parts-'));
const storage = createSqliteStorage({ path: join(dir, 'test.db') });
const repo = createRepo(storage, { currency: 'RUB', unit: 'шт' });
const tools = new Map(createTools(repo).map((tool) => [tool.name, tool]));

function call(name, args = {}) {
  const tool = tools.get(name);
  assert.ok(tool, `нет инструмента ${name}`);
  return tool.handler(args);
}

let step = 0;
function ok(label, condition, detail) {
  step += 1;
  assert.ok(condition, `${label}${detail ? `: ${JSON.stringify(detail)}` : ''}`);
  console.log(`  ok ${step}. ${label}`);
}

try {
  console.log('приход деталей');
  const purchase = call('add_parts', {
    parts: [
      {
        name: 'Резистор 10 кОм 1% 0.25 Вт',
        category: 'resistor',
        quantity: 100,
        package: '0805',
        specs: { resistance: '10k', tolerance: '1%', power: '0.25W' },
        location: 'коробка A3',
        price: 0.5,
        supplier: 'ЧипДип',
      },
      { name: 'Конденсатор 100 нФ 100 В', category: 'capacitor', quantity: 50, specs: { capacitance: '100nF', voltage: '100V' } },
      { name: 'Лампа 12AX7 EH', category: 'tube', quantity: 2, mpn: '12AX7-EH', manufacturer: 'Electro-Harmonix' },
      { name: 'Выходной трансформатор 5 кОм', category: 'transformer', quantity: 1, specs: { primary: '5k', power: '10W' } },
    ],
  });
  ok('добавлено 4 новые позиции', purchase.added.length === 4 && purchase.merged.length === 0, purchase);

  console.log('слияние дубликата');
  const again = call('add_parts', { parts: [{ name: 'резистор 10 ком 1% 0.25 вт', quantity: 20, package: '0805', specs: { tolerance: '1%', power: '0.25W', resistance: '10k' }, price: 0.6 }] });
  ok('та же деталь слилась, а не задвоилась', again.merged.length === 1 && again.added.length === 0, again);
  ok('количество суммировалось (120)', again.merged[0].quantity === 120, again.merged[0]);

  console.log('поиск');
  const found = call('search_parts', { query: '10 кОм' });
  ok('поиск по названию находит резистор', found.count === 1 && found.parts[0].free === 120, found);

  const available = call('search_parts', { onlyAvailable: true, category: 'tube' });
  ok('фильтр по категории', available.count === 1 && available.parts[0].mpn === '12AX7-EH', available);

  console.log('проверка гипотетического состава');
  const bomCheck = call('check_bom', {
    items: [
      { name: 'Резистор 10 кОм', quantity: 8 },
      { name: 'Лампа 6Н2П', quantity: 1 },
      { name: 'Конденсатор 100 нФ', quantity: 60 },
    ],
  });
  ok('вердикт short', bomCheck.verdict === 'short', bomCheck.verdict);
  ok('резисторов хватает', bomCheck.items[0].status === 'available', bomCheck.items[0]);
  ok('неизвестная лампа помечена unknown', bomCheck.items[1].status === 'unknown', bomCheck.items[1]);
  ok('конденсаторов не хватает на 10', bomCheck.items[2].status === 'partial' && bomCheck.items[2].shortage === 10, bomCheck.items[2]);
  ok('для дефицита предложен заказ', bomCheck.items[2].options.includes('order'), bomCheck.items[2].options);

  console.log('проекты и связи');
  const preamp = call('create_project', { name: 'RIAA-корректор', goal: 'Ламповый фонокорректор', status: 'planned' });
  ok('проект создан', preamp.project.id > 0 && preamp.project.status === 'planned', preamp.project);

  const amp = call('create_project', { name: 'Ламповый усилитель', status: 'in_progress' });
  ok('второй проект создан', amp.project.id > 0, amp.project);

  const linked = call('link_part', { project: 'RIAA-корректор', part: 'Резистор 10 кОм', quantity: 4, role: 'анодная нагрузка' });
  ok('деталь привязана к проекту', linked.bom.bom.length === 1, linked.bom.totals);

  const ampLink = call('link_part', { project: 'Ламповый усилитель', part: '12AX7-EH', quantity: 1, state: 'installed', role: 'драйвер' });
  ok('лампа стоит в усилителе', ampLink.part.free === 1 && ampLink.part.usages.length === 1, ampLink.part);

  console.log('проверка проекта: занятость чужого проекта и вариант выпайки');
  const projectCheck = call('get_project', { project: 'RIAA-корректор' });
  ok('вердикт ready', projectCheck.verdict === 'ready', projectCheck.totals);
  ok('для проекта доступны все 120 (свои 4 не вычитаются)', projectCheck.bom[0].freeForThisProject === 120, projectCheck.bom[0]);

  const tubeCheck = call('check_bom', { project: 'RIAA-корректор', items: [{ part: '12AX7', quantity: 2 }] });
  ok('лампа: 2 штуки, одна занята усилителем — свободна 1', tubeCheck.items[0].free === 1, tubeCheck.items[0]);
  ok('не хватает одной — предложена выпайка из усилителя', tubeCheck.items[0].shortage === 1 && tubeCheck.items[0].options.some((o) => o.startsWith('desolder_from:Ламповый')), tubeCheck.items[0].options);

  console.log('движение остатка и история');
  const used = call('adjust_stock', { part: '12AX7', delta: -1, reason: 'consume', project: 'RIAA-корректор', note: 'спаяли в макет' });
  ok('остаток лампы стал 1', used.part.quantity === 1, used.part);
  const card = call('get_part', { part: '12AX7-EH' });
  ok('история содержит приход и расход', card.history.length === 2, card.history);
  assert.throws(() => call('adjust_stock', { part: '12AX7', delta: -5, reason: 'consume' }), /нельзя/);
  ok('отрицательный остаток запрещён', true);

  console.log('архив');
  const archived = call('archive_part', { part: 'Конденсатор 100 нФ' });
  ok('деталь в архиве', archived.part.archived === true, archived.part.archived);
  const afterArchive = call('search_parts', { query: '100 нФ' });
  ok('в поиске архива нет', afterArchive.count === 0, afterArchive.count);

  console.log('сводка');
  const summary = call('inventory_summary');
  ok('три активные детали', summary.parts === 3, summary.parts);
  ok('два проекта', summary.projects.length === 2, summary.projects);
  ok('стоимость посчитана', summary.value > 0, summary.value);

  console.log('ошибки');
  assert.throws(() => call('get_part', { part: 'нет такой детали' }), /не найдена/);
  assert.throws(() => call('create_project', { name: 'RIAA-корректор' }), /уже есть/);
  assert.throws(() => call('create_project', { name: 'ламповый УСИЛИТЕЛЬ' }), /уже есть/);
  assert.throws(() => call('link_part', { project: 'RIAA-корректор', part: 'Лампа 12AX7', quantity: 0 }), /положительным/);
  ok('понятные ошибки на неверный ввод', true);

  const caseInsensitive = call('get_project', { project: 'riaa-КОРРЕКТОР' });
  ok('проект находится без учёта регистра (кириллица)', caseInsensitive.project.name === 'RIAA-корректор', caseInsensitive.project);

  console.log(`\nвсе ${step} проверок прошли`);
} finally {
  storage.close();
  rmSync(dir, { recursive: true, force: true });
}
