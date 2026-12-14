import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RAFAELA, botoes, cbUpdate, finalText, msgUpdate, setup, toolCall } from './helpers.js';

const SEM_CLIENTES = { 'GET /clientes': [200, { status: true, result: [] }] };
const OS_NOVO = {
  menor: true,
  nome_menor: 'Cecília',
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
  assert.match(t, /Mãe\/responsável NOVA.*Gabrielly/);
  assert.match(t, /Bebê\/criança atendida: Cecília \(novo cadastro/);
  assert.match(t, /Data do atendimento: 09\/12\/2026/);
  assert.match(t, /R\$ 63,45/);
  assert.match(t, /Saldo restante: R\$ 0,00/);
});

test('cliente novo: confirmar cadastra o cliente, cria a OS na data, adiciona o serviço e registra os dois recebimentos', async () => {
  const s = setup({
    routes: {
      ...SEM_CLIENTES,
      'POST /clientes': [201, { status: true, result: { idClientes: 31, nomeCliente: 'Gabrielly' } }],
      'POST /clientes/31/dependentes': [201, { status: true, result: { id: 5, nome: 'Cecília' } }],
      'POST /os/77/recebimentos': [201, { status: true, result: {} }],
    },
    llmSteps: [toolCall('criar_os', OS_NOVO), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));

  const w = s.fetch.writes();
  assert.deepEqual(w.map((x) => `${x.method} ${x.path}`), [
    'POST /clientes',
    'POST /clientes/31/dependentes',
    'POST /os',
    'POST /os/77/servicos',
    'POST /os/77/insumos-padrao',
    'POST /os/77/recebimentos',
    'POST /os/77/recebimentos',
  ]);
  assert.equal(w[0].body.nomeCliente, 'Gabrielly');
  assert.deepEqual(w[1].body, { nome: 'Cecília', parentesco: 'filha(o)' });
  assert.equal(w[2].body.clientes_id, 31);
  assert.equal(w[2].body.dependente_id, 5);
  assert.equal(w[2].body.dataInicial, '09/12/2026');
  assert.deepEqual([w[5].body.valor, w[6].body.valor], ['63.45', '148.05']);
  assert.notEqual(w[5].body.chave, w[6].body.chave, 'cada recebimento tem a sua chave de idempotência');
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
      'POST /clientes/31/dependentes': [201, { status: true, result: { id: 5 } }],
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

// ---------- menor x adulto ----------

const BASE_OS = { cliente_id: 12, descricao: 'Perfuração', servicos: [{ servico_id: 5 }] };
const resultadoDaFerramenta = (s) => JSON.parse(s.llm.calls[1].messages.find((m) => m.role === 'tool').content);

test('menor sem nome do menor, ou sem informar se é menor, não gera confirmação', async () => {
  for (const args of [{ ...BASE_OS }, { ...BASE_OS, menor: true }, { ...BASE_OS, menor: true, nome_menor: ' ' }]) {
    const s = setup({ llmSteps: [toolCall('criar_os', args), finalText('Qual o nome do bebê?')] });
    await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
    assert.match(resultadoDaFerramenta(s).erro, /menor/i);
    assert.equal(s.telegram.sent.every((m) => !m.replyMarkup), true);
    assert.equal(s.fetch.writes().length, 0);
  }
});

test('menor com mãe existente: mostra mãe e bebê; usa o dependente já cadastrado sem criar outro', async () => {
  const s = setup({
    routes: { 'GET /clientes/12/dependentes': [200, { status: true, result: [{ id: 7, clientes_id: 12, nome: 'CECILIA', parentesco: 'filha' }] }] },
    llmSteps: [toolCall('criar_os', { ...BASE_OS, menor: true, nome_menor: 'Cecília' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  const t = s.telegram.sent[0].text;
  assert.match(t, /Mãe\/responsável: João da Silva Real \(#12\)/);
  assert.match(t, /Bebê\/criança atendida: Cecília\n/);
  assert.doesNotMatch(t, /novo cadastro/);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: t }));
  const w = s.fetch.writes();
  assert.deepEqual(w.map((x) => x.path), ['/os', '/os/77/servicos', '/os/77/insumos-padrao']);
  assert.equal(w[0].body.dependente_id, 7);
});

test('menor com mãe existente e bebê novo: cadastra o dependente antes da OS', async () => {
  const s = setup({
    routes: {
      'GET /clientes/12/dependentes': [200, { status: true, result: [] }],
      'POST /clientes/12/dependentes': [201, { status: true, result: { id: 8, nome: 'Cecília' } }],
    },
    llmSteps: [toolCall('criar_os', { ...BASE_OS, menor: true, nome_menor: 'Cecília', parentesco: 'filha' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  assert.match(s.telegram.sent[0].text, /Bebê\/criança atendida: Cecília \(novo cadastro, filha\)/);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));
  const w = s.fetch.writes();
  assert.deepEqual(w.map((x) => x.path), ['/clientes/12/dependentes', '/os', '/os/77/servicos', '/os/77/insumos-padrao']);
  assert.equal(w[1].body.dependente_id, 8);
});

test('falha ao cadastrar o dependente: a OS não é criada', async () => {
  const s = setup({
    routes: {
      'GET /clientes/12/dependentes': [200, { status: true, result: [] }],
      'POST /clientes/12/dependentes': [403, { status: false, message: 'Você não está autorizado a editar clientes.' }],
    },
    llmSteps: [toolCall('criar_os', { ...BASE_OS, menor: true, nome_menor: 'Cecília' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));
  assert.deepEqual(s.fetch.writes().map((x) => x.path), ['/clientes/12/dependentes']);
  assert.match(s.telegram.sent.at(-1).text, /Não consegui cadastrar Cecília.*A OS não foi criada/s);
});

test('adulto: sem dependente, sem exigir nome extra', async () => {
  const s = setup({ llmSteps: [toolCall('criar_os', { ...BASE_OS, menor: false }), finalText('x')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi o João'));
  assert.match(s.telegram.sent[0].text, /^Confirma registrar este atendimento \(OS\)\?\n\nCliente: João da Silva Real \(#12\)/);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));
  const w = s.fetch.writes();
  assert.equal(w[0].body.dependente_id, undefined);
  assert.deepEqual(w.map((x) => x.path), ['/os', '/os/77/servicos', '/os/77/insumos-padrao']);
});
