import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RAFAELA, botoes, cbUpdate, finalText, msgUpdate, setup, toolCall } from './helpers.js';

// Relógio dos testes: 14/12/2026. Cliente 12 = "João da Silva Real"; serviço 5 = R$ 300,00.
const OS_ARGS = { cliente_id: 12, menor: false, descricao: 'Perfuração', servicos: [{ servico_id: 5 }] };
const OS_HOJE = {
  idOs: 90,
  clientes_id: '12',
  idClientes: '12',
  nomeCliente: 'João da Silva Real',
  dataInicial: '2026-12-14',
  dataFinal: '2026-12-14',
  status: 'Aberto',
  totalServicos: '300.00',
  totalProdutos: '0',
};
const listaOs = (...itens) => ({ 'GET /os': [200, { status: true, result: itens }] });

const toolMsg = (s) => s.llm.calls[1].messages.find((m) => m.role === 'tool').content;
const confirmacoes = (s) => s.telegram.sent.filter((m) => m.replyMarkup);

async function pedir(s) {
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi o João'));
}

async function confirmar(s) {
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));
}

test('criar_os: mesmo cliente já com OS no dia não gera confirmação nem escrita', async () => {
  const s = setup({ routes: listaOs(OS_HOJE), llmSteps: [toolCall('criar_os', OS_ARGS), finalText('Já tem a OS #90 hoje, é a mesma?')] });
  await pedir(s);

  assert.equal(confirmacoes(s).length, 0);
  assert.deepEqual(s.fetch.writes(), []);
  const msg = toolMsg(s);
  assert.match(msg, /OS #90 \(14\/12\/2026, Aberto, total R\$ 300,00\)/);
  assert.match(msg, /mesmo atendimento/);
  assert.match(msg, /confirmar_duplicado/);
  const busca = s.fetch.calls.find((c) => c.method === 'GET' && c.path === '/os');
  assert.equal(busca.query.search, 'João da Silva Real');
  assert.equal(busca.query.from, '14/12/2026');
});

test('criar_os: a data do atendimento informada é a usada na checagem', async () => {
  const s = setup({
    routes: listaOs({ ...OS_HOJE, dataInicial: '2026-12-09', dataFinal: '2026-12-09' }),
    llmSteps: [toolCall('criar_os', { ...OS_ARGS, data_atendimento: '2026-12-09' }), finalText('x')],
  });
  await pedir(s);
  assert.equal(confirmacoes(s).length, 0);
  assert.match(toolMsg(s), /OS #90 \(09\/12\/2026/);
  assert.equal(s.fetch.calls.find((c) => c.method === 'GET' && c.path === '/os').query.from, '09/12/2026');
});

test('criar_os: OS de outro dia, cancelada ou de outro cliente não bloqueiam', async () => {
  const s = setup({
    routes: listaOs(
      { ...OS_HOJE, idOs: 91, dataInicial: '2026-12-15', dataFinal: '2026-12-15' },
      { ...OS_HOJE, idOs: 92, status: 'Cancelado' },
      { ...OS_HOJE, idOs: 93, clientes_id: '13', idClientes: '13', nomeCliente: 'João da Silva Real Filho' },
    ),
    llmSteps: [toolCall('criar_os', OS_ARGS), finalText('x')],
  });
  await pedir(s);
  const [conf] = confirmacoes(s);
  assert.ok(conf, 'gera a confirmação');
  assert.doesNotMatch(conf.text, /⚠️/);
  await confirmar(s);
  assert.deepEqual(s.fetch.writes().map((w) => `${w.method} ${w.path}`), ['POST /os', 'POST /os/77/servicos', 'POST /os/77/insumos-padrao']);
});

test('criar_os: confirmar_duplicado passa e avisa na confirmação que já há OS no dia', async () => {
  const s = setup({ routes: listaOs(OS_HOJE), llmSteps: [toolCall('criar_os', { ...OS_ARGS, confirmar_duplicado: true }), finalText('x')] });
  await pedir(s);
  const [conf] = confirmacoes(s);
  assert.ok(conf, 'gera a confirmação');
  assert.match(conf.text, /⚠️ Atenção: este cliente já tem outra OS nesse dia: OS #90 \(14\/12\/2026, Aberto, total R\$ 300,00\)/);
  await confirmar(s);
  assert.deepEqual(s.fetch.writes().map((w) => `${w.method} ${w.path}`), ['POST /os', 'POST /os/77/servicos', 'POST /os/77/insumos-padrao']);
});

test('criar_os: falha na checagem não bloqueia, mas avisa na confirmação', async () => {
  const s = setup({
    routes: { 'GET /os': [500, { status: false, message: 'erro interno' }] },
    llmSteps: [toolCall('criar_os', OS_ARGS), finalText('x')],
  });
  await pedir(s);
  const [conf] = confirmacoes(s);
  assert.ok(conf, 'gera a confirmação');
  assert.match(conf.text, /Não consegui verificar se já existe OS deste cliente nesse dia/);
  assert.deepEqual(s.fetch.writes(), []);
});

test('criar_os: cliente novo não passa pela checagem de duplicado', async () => {
  const s = setup({
    routes: { 'GET /clientes': [200, { status: true, result: [] }], ...listaOs(OS_HOJE) },
    llmSteps: [toolCall('criar_os', { ...OS_ARGS, cliente_id: undefined, cliente_novo: { nome: 'Maria Nova' } }), finalText('x')],
  });
  await pedir(s);
  assert.equal(confirmacoes(s).length, 1);
  assert.equal(s.fetch.calls.filter((c) => c.method === 'GET' && c.path === '/os').length, 0);
});
