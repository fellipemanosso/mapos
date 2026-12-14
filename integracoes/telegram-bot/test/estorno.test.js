import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSystemPrompt } from '../src/prompt.js';
import { RAFAELA, REC_API, botoes, cbUpdate, finalText, msgUpdate, setup, toolCall } from './helpers.js';

const ARGS = { os_id: 88, lancamento_id: 3 };
const ROTA = 'POST /os/88/recebimentos/3/estorno';
const DEPOIS = {
  ...REC_API,
  recebido: '0.00',
  saldo: '230.00',
  historico: [{ ...REC_API.historico[0], estornado: true }],
};
const toolMsg = (s, i = 1) => JSON.parse(s.llm.calls[i].messages.findLast((m) => m.role === 'tool').content);

function pedir(routes = {}) {
  return setup({ routes: { [ROTA]: [200, { status: true, result: DEPOIS }], ...routes }, llmSteps: [toolCall('estornar_recebimento', ARGS), finalText('x')] });
}

test('estornar_recebimento: resumo vem da API (cliente, OS, pagamento e saldo depois) e nada é enviado antes de Confirmar', async () => {
  const s = pedir();
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'registrei errado o pix da Fulana, desfaz'));
  assert.equal(s.fetch.writes().length, 0);
  const t = s.telegram.sent[0].text;
  for (const trecho of [
    'ESTORNAR',
    'Cliente: Fulana de Tal',
    'OS #88',
    'Recebimento a estornar: R$ 50,00 (Pix, 01/12/2026)',
    'Total do atendimento: R$ 230,00',
    'Recebido após o estorno: R$ 0,00',
    'Saldo após o estorno: R$ 230,00',
  ]) {
    assert.ok(t.includes(trecho), `faltou: ${trecho}`);
  }
  assert.ok(s.telegram.sent[0].replyMarkup);
});

test('estornar_recebimento: confirmar relê a OS e faz um único POST de estorno', async () => {
  const s = pedir();
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'desfaz'));
  const leituras = () => s.fetch.calls.filter((c) => c.method === 'GET' && c.path === '/os/88/recebimentos').length;
  const antes = leituras();
  const { ok } = botoes(s.telegram);
  await Promise.all([s.bot.handleUpdate(cbUpdate(RAFAELA, ok)), s.bot.handleUpdate(cbUpdate(RAFAELA, ok))]);

  assert.equal(leituras(), antes + 1, 'releitura fresca na execução');
  const w = s.fetch.writes();
  assert.equal(w.length, 1);
  assert.equal(w[0].path, '/os/88/recebimentos/3/estorno');
  const resposta = s.telegram.sent.at(-1).text;
  assert.match(resposta, /Recebimento estornado: R\$ 50,00 \(Pix, 01\/12\/2026\).*#88.*Fulana de Tal/s);
  assert.match(resposta, /Saldo a receber: R\$ 230,00/);
});

for (const [rotulo, mudanca] of [
  ['outro recebimento entrou', { recebido: '100.00', saldo: '130.00' }],
  ['o recebimento já foi estornado', { historico: [{ ...REC_API.historico[0], estornado: true }] }],
  ['o recebimento sumiu do histórico', { historico: [] }],
]) {
  test(`estornar_recebimento: se ${rotulo} até o clique, nada é enviado`, async () => {
    let atual = REC_API;
    const s = pedir({ 'GET /os/88/recebimentos': () => [200, { status: true, result: atual }] });
    await s.bot.handleUpdate(msgUpdate(RAFAELA, 'desfaz'));
    atual = { ...REC_API, ...mudanca };
    await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
    assert.equal(s.fetch.writes().length, 0);
    assert.match(s.telegram.sent.at(-1).text, /Nada foi estornado/);
  });
}

test('estornar_recebimento: 409 da API é mostrado e não há nova tentativa', async () => {
  const s = pedir({ [ROTA]: [409, { status: false, message: 'Este recebimento já foi estornado.' }] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'desfaz'));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
  const t = s.telegram.sent.at(-1).text;
  assert.match(t, /Não foi possível estornar o recebimento: Este recebimento já foi estornado\./);
  assert.doesNotMatch(t, /✅/);
  assert.equal(s.fetch.writes().length, 1);
});

test('estornar_recebimento: falha de rede no POST avisa resultado incerto, sem retry', async () => {
  const s = pedir({
    [ROTA]: () => {
      throw new TypeError('fetch failed');
    },
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'desfaz'));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
  assert.match(s.telegram.sent.at(-1).text, /não sei se o estorno foi feito/);
  assert.equal(s.fetch.writes().length, 1);
});

for (const [rotulo, args, rec, esperado] of [
  ['recebimento de outra OS', { ...ARGS, lancamento_id: 4 }, REC_API, /não está no histórico do atendimento #88/],
  ['recebimento já estornado', ARGS, DEPOIS, /já foi estornado/],
  ['OS cancelada', ARGS, { ...REC_API, status_os: 'Cancelado', pode_receber: false }, /cancelado/],
  ['lancamento_id inválido', { ...ARGS, lancamento_id: 'abc' }, REC_API, /lancamento_id inválido/],
]) {
  test(`estornar_recebimento recusa ${rotulo} antes de criar a ação pendente`, async () => {
    const s = setup({
      routes: { 'GET /os/88/recebimentos': [200, { status: true, result: rec }] },
      llmSteps: [toolCall('estornar_recebimento', args), finalText('x')],
    });
    await s.bot.handleUpdate(msgUpdate(RAFAELA, 'desfaz'));
    assert.match(toolMsg(s).erro, esperado);
    assert.equal(s.telegram.sent[0].replyMarkup, undefined);
    assert.equal(s.fetch.writes().length, 0);
  });
}

test('prompt: estorno só a pedido explícito, com o id do histórico de ver_recebimentos', () => {
  const p = buildSystemPrompt('2026-12-14');
  assert.match(p, /estornar_recebimento SOMENTE quando ela pedir explicitamente/);
  assert.match(p, /ver_recebimentos.*lancamento_id/s);
});
