/**
 * Проверка ровно того, как сервер запускает DSH: отдельный процесс,
 * JSON-RPC построчно в stdin/stdout, окружение без секретов (KEY/TOKEN/...).
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const serverPath = join(root, 'src', 'server.mjs');

const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/KEY|PASSWORD|SECRET|TOKEN/i.test(key) || key.startsWith('DSH_')) delete env[key];
}

const child = spawn(process.execPath, [serverPath], {
  cwd: root,
  env,
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
});

const pending = new Map();
createInterface({ input: child.stdout }).on('line', (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  const resolve = pending.get(message.id);
  if (resolve) {
    pending.delete(message.id);
    resolve(message);
  }
});

let stderr = '';
child.stderr.on('data', (chunk) => {
  stderr += chunk.toString();
});

function request(id, method, params) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`таймаут ${method}`)), 15000);
    pending.set(id, (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

function notify(method) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
}

try {
  const init = await request(1, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'spawn-check', version: '1.0.0' },
  });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.ok(init.result.instructions.includes('базе радиодеталей'));
  notify('notifications/initialized');

  const list = await request(2, 'tools/list', {});
  assert.equal(list.result.tools.length, 14);
  assert.ok(list.result.tools.every((tool) => tool.name && tool.inputSchema));

  const added = await request(3, 'tools/call', {
    name: 'add_parts',
    arguments: { parts: [{ name: 'Проверка спавна 22 кОм', quantity: 3, specs: { resistance: '22k' } }] },
  });
  const addedPayload = JSON.parse(added.result.content[0].text);
  assert.equal(addedPayload.added.length, 1);

  const check = await request(4, 'tools/call', {
    name: 'check_bom',
    arguments: { items: [{ name: 'Проверка спавна 22 кОм', quantity: 5 }] },
  });
  const checkPayload = JSON.parse(check.result.content[0].text);
  assert.equal(checkPayload.items[0].status, 'partial');
  assert.equal(checkPayload.items[0].shortage, 2);

  console.log('spawn-проверка прошла: initialize, tools/list (14), tools/call, check_bom');
} catch (error) {
  console.error('spawn-проверка упала:', error.message);
  console.error(stderr);
  process.exitCode = 1;
} finally {
  child.stdin.end();
  setTimeout(() => child.kill(), 500).unref();
}
