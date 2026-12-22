import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBot } from '../src/bot.js';
import { RAFAELA, botoes, cbUpdate, fakeTelegram, finalText, makeConfig, msgUpdate, scriptedLlm, setup } from './helpers.js';

const OS_A = { menor: false, cliente_id: 12, descricao: 'Troca de tela', servicos: [{ servico_id: 5 }] };
const OS_B = { menor: false, cliente_id: 12, descricao: 'Película', servicos: [{ servico_id: 6 }], confirmar_duplicado: true };

const duasOs = {
  role: 'assistant',
  content: null,
  tool_calls: [OS_A, OS_B].map((args, i) => ({ id: `c${i}`, type: 'function', function: { name: 'criar_os', arguments: JSON.stringify(args) } })),
};

test('vários registros no mesmo pedido: um resumo só, com um botão que grava todos', async () => {
  const s = setup({ llmSteps: [duasOs, finalText('ok')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi o João duas vezes'));

  assert.equal(s.telegram.sent.length, 1, 'um resumo, não uma mensagem por registro');
  const resumo = s.telegram.sent[0].text;
  assert.match(resumo, /Entendi 2 registros/);
  assert.match(resumo, /1\) Registrar este atendimento[\s\S]*Troca de tela[\s\S]*2\) Registrar este atendimento[\s\S]*Película/);
  assert.equal(s.fetch.writes().length, 0, 'nada gravado antes do clique');

  const { ok } = botoes(s.telegram);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, ok, { text: resumo }));
  assert.equal(s.fetch.writes().filter((c) => c.path === '/os').length, 2);
  assert.match(s.telegram.sent.at(-1).text, /1\) ✅[\s\S]*2\) ✅/);

  // segundo clique não grava de novo
  await s.bot.handleUpdate(cbUpdate(RAFAELA, ok, { text: resumo }));
  assert.equal(s.fetch.writes().filter((c) => c.path === '/os').length, 2);
});

test('cancelar o resumo não grava nenhum dos registros', async () => {
  const s = setup({ llmSteps: [duasOs, finalText('ok')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi o João duas vezes'));
  const { ok, no } = botoes(s.telegram);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, no));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, ok));
  assert.equal(s.fetch.writes().length, 0);
});

test('um item do lote que falha não impede os outros e aparece no resultado', async () => {
  let n = 0;
  const s = setup({
    llmSteps: [duasOs, finalText('ok')],
    routes: { 'POST /os': () => (++n === 1 ? [400, { status: false, message: 'Dados inválidos' }] : [201, { status: true, result: { idOs: 77 } }]) },
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi o João duas vezes'));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
  const texto = s.telegram.sent.at(-1).text;
  assert.match(texto, /1\) (?!✅)/);
  assert.match(texto, /2\) ✅/);
});

test('registro que o sistema recusa aparece no resumo como "ficou de fora"', async () => {
  const recusado = { ...OS_A, servicos: [{ servico_id: 5 }, { servico_id: 6 }], recebimentos: [{ valor: 999, forma_pgto: 'Pix' }] };
  const s = setup({
    llmSteps: [
      {
        role: 'assistant',
        content: null,
        tool_calls: [OS_A, recusado].map((args, i) => ({ id: `c${i}`, type: 'function', function: { name: 'criar_os', arguments: JSON.stringify(args) } })),
      },
      finalText('ok'),
    ],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi o João e a Bia'));

  assert.equal(s.telegram.sent.length, 1);
  assert.match(s.telegram.sent[0].text, /Ficou de fora \(1\):\n- cliente #12: Os recebimentos somam R\$ 999,00/);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
  assert.equal(s.fetch.writes().filter((c) => c.path === '/os').length, 1);
});

test('recebeu mais que o preço do catálogo (um serviço): o valor recebido vira o preço, com aviso', async () => {
  const s = setup({
    llmSteps: [
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'c', type: 'function', function: { name: 'criar_os', arguments: JSON.stringify({ ...OS_A, recebimentos: [{ valor: 100, forma_pgto: 'Pix' }, { valor: 250.5, forma_pgto: 'Pix' }] }) } }],
      },
      finalText('ok'),
    ],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi o João, recebi 100 e 250,50'));

  const texto = s.telegram.sent[0].text;
  assert.match(texto, /Total: R\$ 350,50/);
  assert.match(texto, /valor recebido \(R\$ 350,50\) é maior que o preço do catálogo \(R\$ 300,00\)/);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
  assert.equal(s.fetch.writes().find((c) => /\/servicos$/.test(c.path)).body.preco, '350.50');
});

test('valor de pagamento que não está no texto dela é destacado no resumo', async () => {
  const s = setup({
    llmSteps: [
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'c', type: 'function', function: { name: 'criar_os', arguments: JSON.stringify({ ...OS_A, recebimentos: [{ valor: 63.45, forma_pgto: 'Pix' }, { valor: 84.6, forma_pgto: 'Pix' }] }) } }],
      },
      finalText('ok'),
    ],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi o João, sinal R$63,45 e recebido R$148,05'));

  const texto = s.telegram.sent[0].text;
  assert.match(texto, /Confira: o valor R\$ 84,60 não aparece no que você escreveu/);
  assert.doesNotMatch(texto, /Confira: o valor R\$ 63,45/);
});

test('texto longo cortado pelo Telegram em duas mensagens vira um pedido só', async () => {
  const telegram = fakeTelegram();
  const llm = scriptedLlm([finalText('entendi')]);
  const bot = createBot({ config: makeConfig(), telegram, llm, mapos: {}, joinWindowMs: 10_000 });
  const parte1 = `INICIO ${'a'.repeat(3200)}`;

  const p1 = bot.handleUpdate(msgUpdate(RAFAELA, parte1));
  const p2 = bot.handleUpdate(msgUpdate(RAFAELA, 'resto da lista FIM'));
  await Promise.all([p1, p2]);

  assert.equal(llm.calls.length, 1);
  const pedido = llm.calls[0].messages.at(-1).content;
  assert.ok(pedido.startsWith('INICIO') && pedido.endsWith('FIM'));
  assert.equal(telegram.sent.length, 1);
});

test('texto longo sem continuação é processado depois da espera', async () => {
  const telegram = fakeTelegram();
  const llm = scriptedLlm([finalText('entendi')]);
  const bot = createBot({ config: makeConfig(), telegram, llm, mapos: {}, joinWindowMs: 20 });
  await bot.handleUpdate(msgUpdate(RAFAELA, 'b'.repeat(3200)));
  assert.equal(llm.calls.length, 1);
  assert.equal(telegram.sent[0].text, 'entendi');
});
