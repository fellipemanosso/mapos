import { createPendingStore } from '../src/pending.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../src/config.js';
import { createAgent } from '../src/agent.js';
import { createLogger } from '../src/log.js';
import { createMemory } from '../src/memory.js';
import { formatBRL, formatCents } from '../src/money.js';
import { runPolling } from '../src/poller.js';
import { dividirTexto } from '../src/telegram.js';
import { LlmError } from '../src/llm.js';
import { RAFAELA, cbUpdate, fakeClock, finalText, msgUpdate, setup, toolCall } from './helpers.js';

// ---------- dinheiro ----------

test('formato monetário brasileiro', () => {
  assert.equal(formatBRL('1250.00'), 'R$ 1.250,00');
  assert.equal(formatBRL(300), 'R$ 300,00');
  assert.equal(formatBRL('0.5'), 'R$ 0,50');
  assert.equal(formatCents(123456789), 'R$ 1.234.567,89');
  assert.equal(formatCents(-5), '-R$ 0,05');
});

// ---------- config ----------

const ENV = {
  TELEGRAM_BOT_TOKEN: 't',
  TELEGRAM_ALLOWED_USER_IDS: '1, 2',
  MAPOS_API_URL: 'https://x.com/index.php/api/v1/',
  MAPOS_EMAIL: 'a@b.c',
  MAPOS_PASSWORD: 'pw',
  LLM_API_KEY: 'k',
};

test('config: allowlist obrigatória e válida', () => {
  assert.throws(() => loadConfig({ ...ENV, TELEGRAM_ALLOWED_USER_IDS: '' }), (e) => e instanceof ConfigError && /TELEGRAM_ALLOWED_USER_IDS/.test(e.message));
  assert.throws(() => loadConfig({ ...ENV, TELEGRAM_ALLOWED_USER_IDS: ' , ' }), ConfigError);
  assert.throws(() => loadConfig({ ...ENV, TELEGRAM_ALLOWED_USER_IDS: '1,abc' }), /id inválido/);
  const c = loadConfig(ENV);
  assert.deepEqual([...c.allowedUserIds], [1, 2]);
  assert.equal(c.maposApiUrl, 'https://x.com/index.php/api/v1');
  assert.equal(c.llmModel, 'gpt-4.1-mini');
  assert.equal(c.tecnicoId, null);
});

test('config: HTTP só para localhost', () => {
  assert.throws(() => loadConfig({ ...ENV, MAPOS_API_URL: 'http://x.com/api/v1' }), /HTTPS/);
  assert.doesNotThrow(() => loadConfig({ ...ENV, MAPOS_API_URL: 'http://localhost:8080/index.php/api/v1' }));
});

// ---------- pending ----------

test('pending: ids aleatórios, uso único, vínculo chat+usuário, expiração', () => {
  const now = fakeClock();
  const p = createPendingStore({ now });
  const a = p.create({ chatId: 1, userId: 2, kind: 'x', payload: {} });
  const b = p.create({ chatId: 1, userId: 2, kind: 'x', payload: {} });
  assert.notEqual(a, b);
  assert.ok(a.length >= 20);
  assert.equal(p.take(a, { chatId: 1, userId: 3 }).status, 'foreign');
  assert.equal(p.take(a, { chatId: 9, userId: 2 }).status, 'foreign');
  assert.equal(p.take(a, { chatId: 1, userId: 2 }).status, 'ok');
  assert.equal(p.take(a, { chatId: 1, userId: 2 }).status, 'used');
  assert.equal(p.take('nada', { chatId: 1, userId: 2 }).status, 'not_found');
  now.advance(10 * 60_000);
  assert.equal(p.take(b, { chatId: 1, userId: 2 }).status, 'expired');
});

// ---------- memória e laço do agente ----------

test('memória: mantém as últimas 12 mensagens começando num turno do usuário e zera após 6 h ociosa', () => {
  const now = fakeClock();
  const m = createMemory({ now });
  const h = m.get(1);
  for (let i = 0; i < 10; i++) h.push({ role: 'user', content: `u${i}` }, { role: 'assistant', content: `a${i}` });
  m.trim(1);
  assert.ok(m.get(1).length <= 12);
  assert.equal(m.get(1)[0].role, 'user');
  now.advance(5 * 60 * 60_000);
  assert.ok(m.get(1).length > 0);
  now.advance(5 * 60 * 60_000); // 5 h desde o último acesso: ainda vale
  assert.ok(m.get(1).length > 0);
  now.advance(6 * 60 * 60_000 + 60_000);
  assert.equal(m.get(1).length, 0);
});

test('memória: histórico por chat entra nas chamadas seguintes ao LLM', async () => {
  const s = setup({ llmSteps: [finalText('primeira'), finalText('segunda')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'oi'));
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'e agora?'));
  const msgs = s.llm.calls[1].messages;
  assert.deepEqual(msgs.slice(1).map((m) => m.content), ['oi', 'primeira', 'e agora?']);
  assert.equal(msgs[0].role, 'system');
  assert.match(msgs[0].content, /14\/12\/2026/);
});

test('laço de tools é limitado a 6 iterações e responde com mensagem amigável', async () => {
  const s = setup({
    routes: { 'GET /clientes': [200, { status: false, result: null }] },
    llmSteps: [toolCall('buscar_clientes', { texto: 'x' })], // sempre pede outra ferramenta
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'oi'));
  assert.equal(s.llm.calls.length, 6);
  assert.match(s.telegram.sent[0].text, /Não consegui concluir/);
});

test('argumentos de tool malformados voltam como erro ao modelo, sem derrubar o turno', async () => {
  const bad = { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'criar_os', arguments: '{nao-json' } }] };
  const s = setup({ llmSteps: [bad, finalText('desculpe')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'oi'));
  assert.match(s.llm.calls[1].messages.find((m) => m.role === 'tool').content, /JSON malformado/);
  assert.equal(s.telegram.sent[0].text, 'desculpe');
  assert.equal(s.fetch.writes().length, 0);
});

test('falha do LLM: mensagem curta ao usuário, log sem segredos e histórico intacto', async () => {
  const logs = [];
  const sink = { log: (l) => logs.push(l), warn: (l) => logs.push(l), error: (l) => logs.push(l) };
  const log = createLogger({ secrets: ['sk-supersecreto'], sink });
  const mapos = setup().mapos;
  const llm = {
    chat: async () => {
      throw new LlmError('LLM respondeu HTTP 401: chave sk-supersecreto inválida', { status: 401 });
    },
  };
  const { createBot } = await import('../src/bot.js');
  const telegram = setup().telegram;
  const bot = createBot({ config: { allowedUserIds: new Set([RAFAELA]), timeZone: 'America/Sao_Paulo' }, telegram, llm, mapos, log });
  await bot.handleUpdate(msgUpdate(RAFAELA, 'oi'));
  assert.equal(telegram.sent.length, 1);
  assert.match(telegram.sent[0].text, /assistente de IA/);
  assert.ok(!/sk-supersecreto|Error|\bat /.test(telegram.sent[0].text));
  assert.ok(logs.some((l) => /erro ao processar mensagem/.test(l)));
  assert.ok(logs.every((l) => !l.includes('sk-supersecreto')));
});

test('falha da API Map-OS numa leitura: mensagem curta ao usuário', async () => {
  const s = setup({
    routes: { 'GET /clientes': [500, { status: false, message: 'erro interno' }] },
    llmSteps: [toolCall('buscar_clientes', { texto: 'x' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'oi'));
  assert.match(s.telegram.sent[0].text, /Map-OS agora/);
  // histórico não fica com tool_calls órfãs
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'de novo'));
  const msgs = s.llm.calls.at(-1).messages;
  assert.ok(!msgs.some((m) => m.tool_calls));
});

test('depois da confirmação o modelo recebe o resultado real como aviso do sistema', async () => {
  const s = setup({ llmSteps: [toolCall('criar_os', { menor: false, cliente_id: 12, descricao: 'x', servicos: [{ servico_id: 5 }] }), finalText('ok'), finalText('certo')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  const ok = s.telegram.sent[0].replyMarkup.inline_keyboard[0][0].callback_data;
  await s.bot.handleUpdate(cbUpdate(RAFAELA, ok));
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'qual foi a OS?'));
  const ultimo = s.llm.calls.at(-1).messages;
  assert.ok(ultimo.some((m) => m.role === 'user' && /\[Aviso do sistema\].*OS #77/.test(m.content)));
});

// ---------- logger ----------

test('logger redige segredos', () => {
  const linhas = [];
  const log = createLogger({ secrets: ['12345:TOKEN-SECRETO'], sink: { log: (l) => linhas.push(l), warn: (l) => linhas.push(l), error: (l) => linhas.push(l) } });
  log.info('url https://api/bot12345:TOKEN-SECRETO/getUpdates', { x: '12345:TOKEN-SECRETO' });
  assert.ok(!linhas[0].includes('TOKEN-SECRETO'));
});

// ---------- telegram / poller ----------

test('mensagens longas são divididas abaixo do limite do Telegram', () => {
  const partes = dividirTexto(('linha de teste\n').repeat(1000));
  assert.ok(partes.length > 1);
  assert.ok(partes.every((p) => p.length <= 4000));
});

test('poller: avança o offset, faz backoff em erro e para no abort', async () => {
  const ac = new AbortController();
  const offsets = [];
  const esperas = [];
  let n = 0;
  const telegram = {
    async getUpdates({ offset }) {
      offsets.push(offset);
      n++;
      if (n <= 2) throw new Error('rede');
      if (n === 3) return [{ update_id: 10 }, { update_id: 11 }];
      ac.abort();
      return [];
    },
  };
  const vistos = [];
  await runPolling({
    telegram,
    log: { warn() {} },
    signal: ac.signal,
    sleep: async (ms) => esperas.push(ms),
    onUpdate: (u) => vistos.push(u.update_id),
  });
  assert.deepEqual(esperas, [1000, 2000]);
  assert.deepEqual(offsets, [undefined, undefined, undefined, 12]);
  assert.deepEqual(vistos, [10, 11]);
});

// ---------- confirmações pendentes em disco ----------

import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('pending em disco: ação criada antes do reinício ainda pode ser confirmada, uma única vez', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pend-'));
  try {
    const file = join(dir, 'p.json');
    const antes = createPendingStore({ file });
    const id = antes.create({ chatId: 1, userId: 2, kind: 'criar_os', payload: { a: 1 } });

    const depois = createPendingStore({ file }); // "reinício"
    assert.equal(depois.take(id, { chatId: 9, userId: 2 }).status, 'foreign');
    const r = depois.take(id, { chatId: 1, userId: 2 });
    assert.equal(r.status, 'ok');
    assert.deepEqual(r.action.payload, { a: 1 });

    const terceiro = createPendingStore({ file }); // reinício após o uso: não repete
    assert.equal(terceiro.take(id, { chatId: 1, userId: 2 }).status, 'used');
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pending em disco: ação expirada continua expirada e entradas antigas são descartadas; arquivo corrompido não derruba', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pend-'));
  try {
    const file = join(dir, 'p.json');
    let t = 1_000_000;
    const a = createPendingStore({ file, now: () => t, ttlMs: 1000 });
    const id = a.create({ chatId: 1, userId: 2, kind: 'x', payload: {} });
    t += 1500;
    assert.equal(createPendingStore({ file, now: () => t, ttlMs: 1000 }).take(id, { chatId: 1, userId: 2 }).status, 'expired');
    t += 5000;
    const limpa = createPendingStore({ file, now: () => t, ttlMs: 1000 });
    limpa.create({ chatId: 1, userId: 2, kind: 'y', payload: {} });
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).length, 1, 'a antiga saiu do arquivo');

    const erros = [];
    writeFileSync(file, '{lixo');
    assert.equal(createPendingStore({ file, onError: (e) => erros.push(e) }).take('nada', { chatId: 1, userId: 2 }).status, 'not_found');
    assert.equal(erros.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
