import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RAFAELA, botoes, cbUpdate, finalText, msgUpdate, setup, toolCall } from './helpers.js';

const SEM_CLIENTES = { 'GET /clientes': [200, { status: true, result: [] }] };
const OS_NOVO = {
  cliente_novo: { nome: 'Gabrielly', rua: 'Rua Gaspar Kania', numero: '50', bairro: 'Guaraituba', cidade: 'Colombo', cep: '83407-325' },
  data_atendimento: '2026-12-09',
  descricao: 'Perfuração baby - Cecília (1 mês), sem laser',
  servicos: [{ servico_id: 5, preco: 211.5 }],
  recebimentos: [
    { valor: 63.45, forma_pgto: 'Pix', data_pagamento: '2026-12-09' },
    { valor: 148.05, forma_pgto: 'Pix', data_pagamento: '2026-12-09' },
  ],
};

test('cliente novo + OS + recebimentos: uma confirmação, nada gravado antes do clique', async () => {
  const s = setup({ routes: SEM_CLIENTES, llmSteps: [toolCall('criar_os', OS_NOVO), finalText('x')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi a Cecília'));
  assert.equal(s.fetch.writes().length, 0);
  assert.equal(s.telegram.sent.length, 1);
  const t = s.telegram.sent[0].text;
  assert.match(t, /Cliente NOVO.*Gabrielly/);
  assert.match(t, /Data do atendimento: 09\/12\/2026/);
  assert.match(t, /R\$ 63,45/);
  assert.match(t, /Saldo restante: R\$ 0,00/);
});

test('cliente novo: confirmar cadastra o cliente, cria a OS na data, adiciona o serviço e registra os dois recebimentos', async () => {
  const s = setup({
    routes: {
      ...SEM_CLIENTES,
      'POST /clientes': [201, { status: true, result: { idClientes: 31, nomeCliente: 'Gabrielly' } }],
      'POST /os/77/recebimentos': [201, { status: true, result: {} }],
    },
    llmSteps: [toolCall('criar_os', OS_NOVO), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));

  const w = s.fetch.writes();
  assert.deepEqual(w.map((x) => `${x.method} ${x.path}`), [
    'POST /clientes',
    'POST /os',
    'POST /os/77/servicos',
    'POST /os/77/recebimentos',
    'POST /os/77/recebimentos',
  ]);
  assert.equal(w[0].body.nomeCliente, 'Gabrielly');
  assert.equal(w[1].body.clientes_id, 31);
  assert.equal(w[1].body.dataInicial, '09/12/2026');
  assert.deepEqual([w[3].body.valor, w[4].body.valor], ['63.45', '148.05']);
  assert.notEqual(w[3].body.chave, w[4].body.chave, 'cada recebimento tem a sua chave de idempotência');
  assert.match(s.telegram.sent.at(-1).text, /OS #77 criada.*Recebimento registrado.*Recebimento registrado.*Saldo restante: R\$ 0,00/s);
});

test('cliente novo: falha ao cadastrar o cliente não cria OS nem recebimentos', async () => {
  const s = setup({
    routes: { ...SEM_CLIENTES, 'POST /clientes': [400, { status: false, message: 'CPF inválido' }] },
    llmSteps: [toolCall('criar_os', OS_NOVO), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));
  assert.deepEqual(s.fetch.writes().map((x) => x.path), ['/clientes']);
  assert.match(s.telegram.sent.at(-1).text, /Não consegui cadastrar o cliente.*Nada foi registrado/s);
});

test('cliente novo com nome já existente é recusado e o modelo é mandado perguntar', async () => {
  const s = setup({
    routes: { 'GET /clientes': [200, { status: true, result: [{ idClientes: 9, nomeCliente: 'GABRIELLY' }] }] },
    llmSteps: [toolCall('criar_os', OS_NOVO), finalText('Já existe a Gabrielly, é ela?')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  const toolMsg = s.llm.calls[1].messages.find((m) => m.role === 'tool');
  assert.match(toolMsg.content, /Já existe um cliente chamado.*#9/);
  assert.equal(s.telegram.sent.every((m) => !botoesDe(m)), true, 'sem botões de confirmação');
});

function botoesDe(m) {
  return m.replyMarkup?.inline_keyboard?.length;
}

test('recebimentos acima do total dos serviços não geram confirmação', async () => {
  const s = setup({
    routes: SEM_CLIENTES,
    llmSteps: [
      toolCall('criar_os', { ...OS_NOVO, servicos: [{ servico_id: 5, preco: 100 }] }),
      finalText('Os valores não batem.'),
    ],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  const toolMsg = s.llm.calls[1].messages.find((m) => m.role === 'tool');
  assert.match(toolMsg.content, /somam R\$ 211,50, mais que o total/);
  assert.equal(s.fetch.writes().length, 0);
});

test('cliente_id e cliente_novo juntos são recusados', async () => {
  const s = setup({ routes: SEM_CLIENTES, llmSteps: [toolCall('criar_os', { ...OS_NOVO, cliente_id: 12 }), finalText('x')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  assert.match(s.llm.calls[1].messages.find((m) => m.role === 'tool').content, /OU cliente_novo/);
  assert.equal(s.fetch.writes().length, 0);
});

test('falha no primeiro recebimento: relata, não tenta o seguinte e mantém a OS criada', async () => {
  const s = setup({
    routes: {
      ...SEM_CLIENTES,
      'POST /clientes': [201, { status: true, result: { idClientes: 31 } }],
      'POST /os/77/recebimentos': [409, { status: false, message: 'OS não aceita recebimento' }],
    },
    llmSteps: [toolCall('criar_os', OS_NOVO), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));
  assert.equal(s.fetch.writes().filter((x) => x.path === '/os/77/recebimentos').length, 1);
  assert.match(s.telegram.sent.at(-1).text, /OS #77 criada.*NÃO confirmado.*não foram tentados/s);
});

test('criar_cliente: confirma e só então cadastra', async () => {
  const s = setup({
    routes: { ...SEM_CLIENTES, 'POST /clientes': [201, { status: true, result: { idClientes: 40 } }] },
    llmSteps: [toolCall('criar_cliente', { nome: 'Maria Souza', celular: '41999990000' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'cadastra a Maria'));
  assert.equal(s.fetch.writes().length, 0);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));
  assert.deepEqual(s.fetch.writes().map((x) => x.body), [{ nomeCliente: 'Maria Souza', celular: '41999990000' }]);
  assert.match(s.telegram.sent.at(-1).text, /Cliente Maria Souza cadastrado \(#40\)/);
});

test('/novo reinicia a conversa e inicia a coleta guiada pelo modelo', async () => {
  const s2 = setup({ llmSteps: [finalText('antiga'), finalText('Qual o nome do cliente?')] });
  await s2.bot.handleUpdate(msgUpdate(RAFAELA, 'conversa antiga'));
  await s2.bot.handleUpdate(msgUpdate(RAFAELA, '/novo'));
  const msgs = s2.llm.calls[1].messages;
  assert.equal(msgs.filter((m) => m.role === 'user').length, 1, 'histórico anterior descartado');
  assert.match(msgs.at(-1).content, /novo atendimento.*roteiro/);
  assert.equal(s2.telegram.sent.at(-1).text, 'Qual o nome do cliente?');
  assert.equal(s2.fetch.writes().length, 0);
});
