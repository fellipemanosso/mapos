import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../src/config.js';
import { createReminders } from '../src/lembretes.js';
import { AGENDA_API, RAFAELA, REC_API, fakeClock, makeConfig, setup } from './helpers.js';

const HOJE_0730 = Date.parse('2026-12-15T10:30:00Z'); // 07:30 em São Paulo
const AGENDA_HOJE = [200, { status: true, result: { itens: [AGENDA_API], total: 1 } }]; // 09:30, OS 88
const SEM_AGENDA = [200, { status: true, result: { itens: [], total: 0 } }];

function montar({ agenda = AGENDA_HOJE, rec = REC_API, inicio = HOJE_0730, file } = {}) {
  const now = fakeClock(inicio);
  const s = setup({
    now,
    routes: { 'GET /agenda': agenda, 'GET /os/88/recebimentos': [200, { status: true, result: rec }] },
  });
  const config = makeConfig({ notifyUserIds: new Set([RAFAELA]), resumoHora: '07:30', remindersFile: file });
  const lembretes = createReminders({ config, telegram: s.telegram, mapos: s.mapos, memory: s.bot.memory, now });
  return { ...s, lembretes, now };
}

test('resumo da agenda: enviado uma vez no horário, só quando há atendimento', async () => {
  const m = montar();
  await m.lembretes.tick();
  assert.equal(m.telegram.sent.length, 1);
  assert.match(m.telegram.sent[0].text, /Agenda de hoje \(15\/12\/2026\): 1 atendimento\n\n• 09:30 — Fulana de Tal, Troca de tela \(OS #88\)/);
  m.now.advance(60_000);
  await m.lembretes.tick();
  assert.equal(m.telegram.sent.length, 1, 'não repete');

  const vazio = montar({ agenda: SEM_AGENDA });
  await vazio.lembretes.tick();
  assert.equal(vazio.telegram.sent.length, 0, 'sem atendimento, sem mensagem');
});

test('resumo não sai antes do horário nem muito depois dele', async () => {
  const cedo = montar({ inicio: Date.parse('2026-12-15T09:00:00Z') }); // 06:00
  await cedo.lembretes.tick();
  assert.equal(cedo.telegram.sent.length, 0);

  const tarde = montar({ inicio: Date.parse('2026-12-15T16:00:00Z') }); // 13:00: o bot subiu tarde
  await tarde.lembretes.tick();
  assert.equal(tarde.telegram.sent.some((x) => /Agenda de hoje/.test(x.text)), false);
});

test('pós-atendimento: 2 h depois do início pergunta sobre pagamento, informação e fechamento, uma vez', async () => {
  const m = montar();
  await m.lembretes.tick(); // resumo
  m.now.advance(239 * 60_000); // 11:29
  await m.lembretes.tick();
  assert.equal(m.telegram.sent.length, 1, 'ainda não passaram 2 h do início (09:30)');

  m.now.advance(2 * 60_000); // 11:31
  await m.lembretes.tick();
  assert.equal(m.telegram.sent.length, 2);
  const t = m.telegram.sent[1].text;
  assert.match(t, /atendimento das 09:30 com Fulana de Tal \(OS #88\)/);
  assert.match(t, /Total R\$ 230,00 · recebido R\$ 50,00 · saldo R\$ 180,00/);
  assert.match(t, /registrar o pagamento, adicionar alguma informação e finalizar/);

  const historico = m.bot.memory.get(RAFAELA);
  assert.match(historico.at(-1).content, /\[Aviso do sistema\].*OS #88/s, 'a resposta dela chega com contexto');

  m.now.advance(10 * 60_000);
  await m.lembretes.tick();
  assert.equal(m.telegram.sent.length, 2, 'não repete');
});

test('pós-atendimento: OS cancelada, ou finalizada sem saldo, não gera pergunta', async () => {
  for (const rec of [{ ...REC_API, status_os: 'Cancelado' }, { ...REC_API, status_os: 'Finalizado', recebido: '230.00', saldo: '0.00' }]) {
    const m = montar({ rec, inicio: Date.parse('2026-12-15T14:40:00Z') }); // 11:40
    await m.lembretes.tick();
    assert.equal(m.telegram.sent.some((x) => /já passou/.test(x.text)), false);
  }
});

test('estado em disco: após reinício o que já foi enviado não é reenviado', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lemb-'));
  try {
    const file = join(dir, 'l.json');
    const a = montar({ file, inicio: Date.parse('2026-12-15T14:40:00Z') });
    await a.lembretes.tick();
    const enviadas = a.telegram.sent.length;
    assert.ok(enviadas >= 1);

    const b = montar({ file, inicio: Date.parse('2026-12-15T14:41:00Z') });
    await b.lembretes.tick();
    assert.equal(b.telegram.sent.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('config: BOT_NOTIFY_USER_IDS precisa estar na lista de permitidos e a hora ser válida', () => {
  const base = {
    TELEGRAM_BOT_TOKEN: 't', LLM_API_KEY: 'k', MAPOS_EMAIL: 'e@x.com', MAPOS_PASSWORD: 'p',
    MAPOS_API_URL: 'https://x.test/index.php/api/v1', TELEGRAM_ALLOWED_USER_IDS: '1,2',
  };
  assert.deepEqual([...loadConfig({ ...base, BOT_NOTIFY_USER_IDS: '2' }).notifyUserIds], [2]);
  assert.equal(loadConfig(base).notifyUserIds.size, 0);
  assert.throws(() => loadConfig({ ...base, BOT_NOTIFY_USER_IDS: '3' }), ConfigError);
  assert.throws(() => loadConfig({ ...base, BOT_RESUMO_HORA: '7h' }), ConfigError);
});
