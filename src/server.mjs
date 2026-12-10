#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { loadConfig } from './config.mjs';
import { createStorage } from './storage/index.mjs';
import './storage/sqlite.mjs';
import { createRepo } from './repo.mjs';
import { createTools } from './tools.mjs';

const SERVER_INFO = { name: 'audio-parts', title: 'База аудиодеталей и проектов', version: '1.0.0' };

const INSTRUCTIONS = `Ты подключён к личной базе радиодеталей и аудио-компонентов пользователя (лампы, трансформаторы, конденсаторы, резисторы, разъёмы, микросхемы, корпуса).

Правила работы:
- Пользователь сказал, что купил или получил детали → add_parts, все позиции одним вызовом. Перед этим поищи дубликат через search_parts.
- Количество — числом (unit по умолчанию «шт», для провода/трубки можно «м»). specs — объект с ключевыми параметрами: {"resistance":"10k","tolerance":"1%","power":"0.25W"} или {"voltage":"400V","capacitance":"47uF"}.
- Новый проект → create_project, затем проверка состава: check_bom с items (если проекта ещё нет) или link_part + check_bom по project.
- В ответе check_bom по каждой позиции есть status, shortage и options: use_stock — есть на складе, desolder_from:<проект> — стоит в другом устройстве, order — нужно заказывать. Предлагай пользователю выбор явно.
- free у детали = остаток минус занятое в активных проектах; именно free показывает, что реально доступно.
- Закончил проект → update_project status=done; его позиции перестают занимать склад.
- Никогда не выдумывай наличие, номиналы и MPN: если данных нет — спроси или найди через search_parts.
- Не архивируй и не удаляй ничего без явного согласия пользователя.
- Ответ пользователю — по-русски, кратко и по делу, без сырого JSON.`;

const config = loadConfig();

// Описания инструментов строятся без обращения к БД, поэтому список доступен
// даже если хранилище не открылось.
const toolMetadata = createTools(
  new Proxy({}, { get: () => () => { throw new Error('хранилище недоступно'); } }),
).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));

let repo = null;
let toolsByName = new Map();
let bootError = null;

function boot() {
  if (repo || bootError) return;
  try {
    const storage = createStorage(config.storage);
    repo = createRepo(storage, config.defaults);
    toolsByName = new Map(createTools(repo).map((tool) => [tool.name, tool]));
  } catch (error) {
    bootError = error;
    process.stderr.write(`[audio-parts] не удалось открыть хранилище: ${error.stack ?? error.message}\n`);
  }
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendResult(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  send({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } });
}

function toolList() {
  return toolMetadata;
}

async function handleToolCall(id, params) {
  boot();
  if (bootError) {
    sendResult(id, {
      content: [{ type: 'text', text: `Хранилище недоступно: ${bootError.message}` }],
      isError: true,
    });
    return;
  }
  const tool = toolsByName.get(params?.name);
  if (!tool) {
    sendError(id, -32602, `Unknown tool: ${params?.name}`);
    return;
  }
  try {
    const value = await tool.handler(params?.arguments ?? {});
    sendResult(id, { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });
  } catch (error) {
    process.stderr.write(`[audio-parts] ${tool.name}: ${error.stack ?? error.message}\n`);
    sendResult(id, {
      content: [{ type: 'text', text: `Ошибка: ${error.message}` }],
      isError: true,
    });
  }
}

async function dispatch(message) {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') return;
  const hasId = message.id !== undefined && message.id !== null;
  const { method, id } = message;

  // Уведомления ответа не требуют.
  if (typeof method !== 'string') {
    if (hasId) sendError(id, -32600, 'Invalid Request');
    return;
  }
  if (method.startsWith('notifications/')) return;

  try {
    switch (method) {
      case 'initialize': {
        const requested = message.params?.protocolVersion;
        sendResult(id, {
          protocolVersion: typeof requested === 'string' && requested ? requested : '2025-06-18',
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        });
        return;
      }
      case 'ping':
        sendResult(id, {});
        return;
      case 'tools/list':
        boot();
        sendResult(id, { tools: toolList() });
        return;
      case 'tools/call':
        await handleToolCall(id, message.params ?? {});
        return;
      case 'resources/list':
        sendResult(id, { resources: [] });
        return;
      case 'resources/templates/list':
        sendResult(id, { resourceTemplates: [] });
        return;
      case 'prompts/list':
        sendResult(id, { prompts: [] });
        return;
      default:
        sendError(id, -32601, `Method not found: ${method}`);
    }
  } catch (error) {
    process.stderr.write(`[audio-parts] dispatch ${method}: ${error.stack ?? error.message}\n`);
    if (hasId) sendError(id, -32603, error.message);
  }
}

function shutdown(code = 0) {
  try {
    repo?.storage?.close();
  } catch {
    /* ignore */
  }
  process.exit(code);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

let queue = Promise.resolve();
rl.on('line', (line) => {
  const text = line.trim();
  if (!text) return;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    sendError(null, -32700, 'Parse error');
    return;
  }
  queue = queue.then(() => dispatch(message)).catch((error) => {
    process.stderr.write(`[audio-parts] ${error.stack ?? error.message}\n`);
  });
});

rl.on('close', () => {
  queue.finally(() => shutdown(0));
});

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.stderr.write(`[audio-parts] запущен, хранилище: ${config.storage.driver} ${config.storage.path ?? ''}\n`);
