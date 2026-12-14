import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAlerts } from '../src/alertas.js';
import { ConfigError, loadConfig } from '../src/config.js';
import { createLlmClient } from '../src/llm.js';
import { createMapOsClient } from '../src/mapos.js';
import { runPolling } from '../src/poller.js';
import { TelegramError } from '../src/telegram.js';
import {
  BASE,
  OUTRA_ALLOWED,
  RAFAELA,
  captureLogger,
  createFakeMapOsFetch,
  fakeClock,
  fakeTelegram,
  finalText,
  jsonResponse,
  makeConfig,
  msgUpdate,
  setup,
  standardHandler,
} from './helpers.js';

const HORA = 60 * 60_000;
const tick = () => new Promise((r) => setImmediate(r));

function comArquivo(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'hist-'));
  return Promise.resolve(fn(join(dir, 'historico.json'))).finally(() => rmSync(dir, { recursive: true, force: true }));
}

/** Conteúdo (sem o system prompt) da última chamada ao LLM. */
const conversa = (llm) => llm.calls.at(-1).messages.slice(1).map((m) => m.content);

// ---------- histórico em disco ----------

test('histórico em disco: a conversa guiada continua depois de um reinício', () =>
  comArquivo(async (file) => {
    const now = fakeClock();
    const config = makeConfig({ historyFile: file });
    const antes = setup({ config, now, llmSteps: [finalText('Qual foi o horário?')] });
    await antes.bot.handleUpdate(msgUpdate(RAFAELA, '/novo'));
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);

    now.advance(5 * 60_000);
    const depois = setup({ config, now, llmSteps: [finalText('Anotado.')] }); // "reinício"
    await depois.bot.handleUpdate(msgUpdate(RAFAELA, 'às 9h'));
    const c = conversa(depois.llm);
    assert.match(c[0], /novo atendimento/);
    assert.equal(c[1], 'Qual foi o horário?');
    assert.equal(c[2], 'às 9h');
  }));

test('histórico em disco: conversa ociosa por mais de 6 h é descartada ao reiniciar', () =>
  comArquivo(async (file) => {
    const now = fakeClock();
    const config = makeConfig({ historyFile: file });
    await setup({ config, now, llmSteps: [finalText('Qual foi o horário?')] }).bot.handleUpdate(msgUpdate(RAFAELA, 'atendi a Fulana'));

    now.advance(6 * HORA + 60_000);
    const depois = setup({ config, now, llmSteps: [finalText('Oi!')] });
    await depois.bot.handleUpdate(msgUpdate(RAFAELA, 'oi'));
    assert.deepEqual(conversa(depois.llm), ['oi']);
    assert.ok(!readFileSync(file, 'utf8').includes('Fulana'), 'a conversa vencida saiu do arquivo');
  }));

test('histórico em disco: /limpar e /novo apagam a cópia gravada, só do chat dela', () =>
  comArquivo(async (file) => {
    const now = fakeClock();
    const config = makeConfig({ historyFile: file });
    const s = setup({ config, now, llmSteps: [finalText('Certo.')] });
    await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi a Fulana'));
    await s.bot.handleUpdate(msgUpdate(OUTRA_ALLOWED, 'atendi o Beltrano'));

    await s.bot.handleUpdate(msgUpdate(RAFAELA, '/limpar'));
    let gravado = readFileSync(file, 'utf8');
    assert.ok(!gravado.includes('Fulana'));
    assert.ok(gravado.includes('Beltrano'), 'o outro chat continua');

    await s.bot.handleUpdate(msgUpdate(OUTRA_ALLOWED, '/novo'));
    gravado = readFileSync(file, 'utf8');
    assert.ok(!gravado.includes('Beltrano'));

    const depois = setup({ config, now, llmSteps: [finalText('Oi!')] });
    await depois.bot.handleUpdate(msgUpdate(RAFAELA, 'oi'));
    assert.deepEqual(conversa(depois.llm), ['oi']);
  }));

test('histórico em disco: arquivo corrompido gera aviso no log e começa vazio', () =>
  comArquivo(async (file) => {
    writeFileSync(file, '{lixo');
    const log = captureLogger();
    const s = setup({ config: makeConfig({ historyFile: file }), log, llmSteps: [finalText('Oi!')] });
    assert.ok(log.linhas.some(([nivel, msg]) => nivel === 'warn' && /histórico/.test(msg)));
    await s.bot.handleUpdate(msgUpdate(RAFAELA, 'oi'));
    assert.deepEqual(conversa(s.llm), ['oi']);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).length, 1, 'o arquivo volta a ser válido');
  }));

// ---------- alertas ----------

function alertas(over = {}) {
  const telegram = fakeTelegram();
  const log = captureLogger();
  const now = fakeClock();
  const a = createAlerts({ telegram, adminIds: [RAFAELA, OUTRA_ALLOWED], log, now, ...over });
  return { a, telegram, log, now };
}

test('alerta: só depois de 3 falhas seguidas, uma vez por episódio, e avisa a recuperação', async () => {
  const { a, telegram } = alertas();
  await a.falha('mapos', 'HTTP 503');
  await a.ok('mapos'); // sucesso no meio zera a contagem
  await a.falha('mapos', 'HTTP 503');
  await a.falha('mapos', 'HTTP 503');
  assert.equal(telegram.sent.length, 0);

  await a.falha('mapos', 'HTTP 503');
  assert.deepEqual(telegram.sent.map((m) => m.chatId), [RAFAELA, OUTRA_ALLOWED]);
  assert.match(telegram.sent[0].text, /Map-OS.*\n.*Motivo: HTTP 503/);

  await a.falha('mapos', 'HTTP 503');
  await a.falha('llm', 'HTTP 500'); // outro tipo conta separado
  assert.equal(telegram.sent.length, 2, 'não repete enquanto continua falhando');

  await a.ok('mapos');
  assert.equal(telegram.sent.length, 4);
  assert.match(telegram.sent[2].text, /Map-OS voltou a funcionar/);
  await a.ok('mapos');
  assert.equal(telegram.sent.length, 4, 'recuperação é avisada uma vez');
});

test('alerta: no máximo um por tipo por hora; depois da janela, falha persistente avisa de novo', async () => {
  const { a, telegram, now } = alertas();
  await a.falha('llm', 'chave recusada (HTTP 401)', { fatal: true });
  assert.equal(telegram.sent.length, 2, 'falha fatal avisa na hora');
  await a.ok('llm');
  assert.equal(telegram.sent.length, 4);

  now.advance(10 * 60_000);
  for (let i = 0; i < 5; i++) await a.falha('llm', 'HTTP 500');
  assert.equal(telegram.sent.length, 4, 'segundo episódio dentro da hora: só log');

  now.advance(HORA);
  await a.falha('llm', 'HTTP 500');
  assert.equal(telegram.sent.length, 6);
  assert.match(telegram.sent.at(-1).text, /assistente de IA/);
});

test('alerta: Telegram com falha só vai para o log', async () => {
  const telegram = fakeTelegram();
  const log = captureLogger();
  const a = createAlerts({ telegram, adminIds: [RAFAELA], log });
  const abort = new AbortController();
  let esperas = 0;
  telegram.getUpdates = async () => {
    throw new TelegramError('Unauthorized', { status: 401 });
  };
  await runPolling({
    telegram,
    log,
    signal: abort.signal,
    monitor: a.monitor('telegram'),
    sleep: async () => {
      if (++esperas === 3) abort.abort();
    },
  });
  assert.equal(telegram.sent.length, 0);
  const alertasLog = log.linhas.filter(([nivel, msg]) => nivel === 'error' && /ALERTA/.test(msg));
  assert.equal(alertasLog.length, 1, 'token revogado é fatal e registrado uma vez');
  assert.equal(alertasLog[0][2].tipo, 'telegram');
});

test('alerta: Map-OS com 5xx repetido avisa e, ao voltar, manda a recuperação', async () => {
  const { a, telegram } = alertas();
  let status = 503;
  const fetch = createFakeMapOsFetch(standardHandler({ 'GET /clientes': () => [status, { status: false, message: 'erro' }] }));
  const mapos = createMapOsClient({ baseUrl: BASE, email: 'bot@x.com', password: 'segredo', fetch, sleep: async () => {}, monitor: a.monitor('mapos') });
  for (let i = 0; i < 3; i++) await assert.rejects(mapos.buscarClientes('x'));
  await tick();
  assert.equal(telegram.sent.length, 2);
  assert.match(telegram.sent[0].text, /Map-OS[\s\S]*HTTP 503/);

  status = 200;
  await mapos.buscarClientes('x');
  await tick();
  assert.equal(telegram.sent.length, 4);
  assert.match(telegram.sent.at(-1).text, /voltou a funcionar/);
});

test('alerta: login recusado no Map-OS avisa na primeira vez', async () => {
  const { a, telegram } = alertas();
  const fetch = createFakeMapOsFetch(standardHandler({ 'POST /login': [401, { status: false, message: 'Credenciais inválidas' }] }));
  const mapos = createMapOsClient({ baseUrl: BASE, email: 'bot@x.com', password: 'errada', fetch, sleep: async () => {}, monitor: a.monitor('mapos') });
  await assert.rejects(mapos.connect());
  await tick();
  assert.equal(telegram.sent.length, 2);
  assert.match(telegram.sent[0].text, /login recusado \(HTTP 401\)/);
});

test('alerta: chave do LLM recusada ou cota esgotada avisa na hora, sem repetir o texto do provedor', async () => {
  for (const [status, error, motivo] of [
    [401, { message: 'Incorrect API key provided: sk-abc123', code: 'invalid_api_key' }, /chave recusada \(HTTP 401\)/],
    [429, { message: 'You exceeded your current quota', code: 'insufficient_quota' }, /cota esgotada/],
  ]) {
    const { a, telegram } = alertas();
    const llm = createLlmClient({
      baseUrl: 'https://llm.test/v1',
      apiKey: 'sk-abc123',
      model: 'm',
      fetch: async () => jsonResponse(status, { error }),
      monitor: a.monitor('llm'),
    });
    await assert.rejects(llm.chat({ messages: [], tools: [] }));
    await tick();
    assert.equal(telegram.sent.length, 2);
    assert.match(telegram.sent[0].text, motivo);
    assert.ok(!telegram.sent[0].text.includes('sk-abc123'));
  }
});

test('config: BOT_ADMIN_USER_IDS precisa estar na lista de permitidos; histórico fica ao lado das pendentes', () => {
  const base = {
    TELEGRAM_BOT_TOKEN: 't', LLM_API_KEY: 'k', MAPOS_EMAIL: 'e@x.com', MAPOS_PASSWORD: 'p',
    MAPOS_API_URL: 'https://x.test/index.php/api/v1', TELEGRAM_ALLOWED_USER_IDS: '1,2',
  };
  assert.deepEqual([...loadConfig({ ...base, BOT_ADMIN_USER_IDS: '2' }).adminUserIds], [2]);
  assert.equal(loadConfig(base).adminUserIds.size, 0);
  assert.throws(() => loadConfig({ ...base, BOT_ADMIN_USER_IDS: '1,3' }), (e) => e instanceof ConfigError && /BOT_ADMIN_USER_IDS: o id 3/.test(e.message));
  assert.throws(() => loadConfig({ ...base, BOT_ADMIN_USER_IDS: 'x' }), ConfigError);

  assert.equal(loadConfig(base).historyFile, '');
  assert.equal(loadConfig({ ...base, BOT_PENDING_FILE: '/app/data/pendentes.json' }).historyFile, join('/app/data', 'historico.json'));
  assert.equal(loadConfig({ ...base, BOT_PENDING_FILE: '/app/data/p.json', BOT_HISTORY_FILE: '/srv/h.json' }).historyFile, '/srv/h.json');
});
