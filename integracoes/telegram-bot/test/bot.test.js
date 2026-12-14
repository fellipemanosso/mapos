import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CLIENTE_API,
  INTRUSO,
  LANC_API,
  OUTRA_ALLOWED,
  RAFAELA,
  SERVICO2_API,
  SERVICO_API,
  botoes,
  cbUpdate,
  finalText,
  msgUpdate,
  setup,
  toolCall,
} from './helpers.js';

const OS_ARGS = {
  menor: false,
  cliente_id: 12,
  descricao: 'Troca de tela',
  servicos: [{ servico_id: 5 }],
};

// ---------- allowlist ----------

test('allowlist: mensagem de usuário não autorizado é ignorada (sem resposta, LLM ou API)', async () => {
  const s = setup();
  await s.bot.handleUpdate(msgUpdate(INTRUSO, 'oi'));
  assert.equal(s.telegram.sent.length, 0);
  assert.equal(s.llm.calls.length, 0);
  assert.equal(s.fetch.calls.length, 0);
});

test('allowlist: callback de usuário não autorizado é ignorado, mesmo com id de ação válido', async () => {
  const s = setup({ llmSteps: [toolCall('criar_os', OS_ARGS), finalText('ok')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  const { ok } = botoes(s.telegram);
  const antes = s.fetch.calls.length;
  await s.bot.handleUpdate(cbUpdate(INTRUSO, ok, { chatId: RAFAELA }));
  await s.bot.handleUpdate(cbUpdate(INTRUSO, ok, { chatId: INTRUSO }));
  assert.equal(s.fetch.calls.length, antes);
  assert.equal(s.telegram.answers.length, 0);
  assert.equal(s.telegram.sent.length, 1);
  assert.equal(s.fetch.writes().length, 0);
});

test('mensagem que não é texto recebe aviso fixo, sem LLM', async () => {
  const s = setup();
  await s.bot.handleUpdate({ update_id: 1, message: { message_id: 1, from: { id: RAFAELA }, chat: { id: RAFAELA }, photo: [{}] } });
  assert.match(s.telegram.sent[0].text, /Só entendo texto e áudio/);
  assert.equal(s.llm.calls.length, 0);
});

// ---------- escrita só após confirmação ----------

test('criar_os: nenhuma escrita antes de confirmar; confirmação vem de dados da API, não do modelo', async () => {
  const s = setup({
    llmSteps: [
      toolCall('criar_os', {
        ...OS_ARGS,
        // campos inventados pelo modelo que NÃO podem aparecer na confirmação
        cliente_nome: 'NOME FALSO DO MODELO',
        total: 1,
        servicos: [{ servico_id: 5, nome: 'SERVICO FALSO' }],
      }),
      finalText('Pronto, salvei tudo! OS criada.'),
    ],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi o João, troquei a tela'));

  assert.equal(s.fetch.writes().length, 0, 'nenhum POST antes da confirmação');
  assert.equal(s.telegram.sent.length, 1, 'só a confirmação é enviada, não a fala do modelo');
  const texto = s.telegram.sent[0].text;
  assert.ok(texto.includes(CLIENTE_API.nomeCliente));
  assert.ok(texto.includes(SERVICO_API.nome));
  assert.ok(texto.includes('R$ 300,00'));
  assert.ok(!texto.includes('FALSO'));
  assert.ok(!texto.includes('salvei'));
  const { ok, no } = botoes(s.telegram);
  assert.match(ok, /^ok:[\w-]{16,}$/);
  assert.match(no, /^no:/);
  // o resultado da ferramenta devolvido ao modelo é só o aviso de espera
  const toolMsg = s.llm.calls[1].messages.find((m) => m.role === 'tool');
  assert.equal(toolMsg.content, 'aguardando confirmação do usuário');
});

test('criar_os: preço do catálogo por padrão, quantidade 1; confirmar executa POST /os + serviços', async () => {
  const s = setup({
    llmSteps: [
      toolCall('criar_os', { ...OS_ARGS, defeito: 'tela quebrada', servicos: [{ servico_id: 5 }, { servico_id: 6, quantidade: 2, preco: 35 }] }),
      finalText('aguardando'),
    ],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  assert.match(s.telegram.sent[0].text, /Total: R\$ 370,00/);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));

  const w = s.fetch.writes();
  assert.equal(w.length, 4);
  assert.equal(w[0].path, '/os');
  assert.equal(w[3].path, '/os/77/insumos-padrao');
  assert.deepEqual(
    { c: w[0].body.clientes_id, u: w[0].body.usuarios_id, st: w[0].body.status, d: w[0].body.descricaoProduto, df: w[0].body.defeito },
    { c: 12, u: 7, st: 'Aberto', d: 'Troca de tela', df: 'tela quebrada' },
  );
  assert.match(w[0].body.dataInicial, /^\d{2}\/\d{2}\/\d{4}$/);
  assert.deepEqual(w[1].body, { idServico: 5, quantidade: 1, preco: '300.00' });
  assert.deepEqual(w[2].body, { idServico: 6, quantidade: 2, preco: '35.00' });
  assert.match(s.telegram.sent.at(-1).text, /OS #77 criada.*Total: R\$ 370,00/s);
  assert.equal(s.telegram.edits.at(-1).replyMarkup.inline_keyboard.length, 0, 'botões removidos');
});

test('confirmar duas vezes executa exatamente uma vez', async () => {
  const s = setup({ llmSteps: [toolCall('criar_os', OS_ARGS), finalText('x')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  const { ok } = botoes(s.telegram);
  // toques simultâneos
  await Promise.all([s.bot.handleUpdate(cbUpdate(RAFAELA, ok)), s.bot.handleUpdate(cbUpdate(RAFAELA, ok))]);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, ok));
  assert.equal(s.fetch.writes().filter((c) => c.path === '/os').length, 1);
  assert.equal(s.fetch.writes().length, 3);
  assert.equal(s.telegram.answers.filter((a) => /já foi processada/.test(a.text)).length, 2);
});

test('cancelar não grava nada e invalida a ação', async () => {
  const s = setup({ llmSteps: [toolCall('criar_os', OS_ARGS), finalText('x')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  const { ok, no } = botoes(s.telegram);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, no));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, ok));
  assert.equal(s.fetch.writes().length, 0);
  assert.match(s.telegram.answers[0].text, /Cancelado/);
});

test('ação expira em 10 minutos: confirmar depois disso não faz nada', async () => {
  const s = setup({ llmSteps: [toolCall('criar_os', OS_ARGS), finalText('x')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  const { ok } = botoes(s.telegram);
  s.now.advance(10 * 60_000 + 1);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, ok));
  assert.equal(s.fetch.writes().length, 0);
  assert.match(s.telegram.answers.at(-1).text, /expirou/);
});

test('ação ainda vale um pouco antes dos 10 minutos', async () => {
  const s = setup({ llmSteps: [toolCall('criar_os', OS_ARGS), finalText('x')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  s.now.advance(9 * 60_000);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
  assert.equal(s.fetch.writes().filter((c) => c.path === '/os').length, 1);
});

test('outro usuário (mesmo autorizado) ou outro chat não confirma; o dono ainda pode', async () => {
  const s = setup({ llmSteps: [toolCall('criar_os', OS_ARGS), finalText('x')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  const { ok } = botoes(s.telegram);
  await s.bot.handleUpdate(cbUpdate(OUTRA_ALLOWED, ok, { chatId: RAFAELA }));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, ok, { chatId: 5555 }));
  assert.equal(s.fetch.writes().length, 0);
  assert.equal(s.telegram.answers.filter((a) => /não é sua/.test(a.text)).length, 2);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, ok));
  assert.equal(s.fetch.writes().filter((c) => c.path === '/os').length, 1);
});

test('callback com id inventado não faz nada', async () => {
  const s = setup();
  await s.bot.handleUpdate(cbUpdate(RAFAELA, 'ok:abcdef'));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, 'lixo'));
  assert.equal(s.fetch.writes().length, 0);
  assert.equal(s.telegram.answers.length, 2);
});

// ---------- validação / lookup ----------

test('criar_os com cliente inexistente não cria ação; modelo recebe o erro', async () => {
  const s = setup({
    routes: { 'GET /clientes/999': [200, { status: false, message: 'Nenhum cliente localizado com esse ID.', result: null }] },
    llmSteps: [toolCall('criar_os', { ...OS_ARGS, cliente_id: 999 }), finalText('Não achei esse cliente.')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  const toolMsg = s.llm.calls[1].messages.find((m) => m.role === 'tool');
  assert.match(toolMsg.content, /não encontrado/);
  assert.equal(s.telegram.sent.length, 1);
  assert.equal(s.telegram.sent[0].replyMarkup, undefined);
  assert.equal(s.fetch.writes().length, 0);
});

test('criar_os com serviço inexistente (result null) não cria ação', async () => {
  const s = setup({
    routes: { 'GET /servicos/404': [200, { status: true, result: null }] },
    llmSteps: [toolCall('criar_os', { ...OS_ARGS, servicos: [{ servico_id: 404 }] }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  assert.equal(s.telegram.sent[0].replyMarkup, undefined);
});

for (const [rotulo, servicos] of [
  ['quantidade negativa', [{ servico_id: 5, quantidade: -1 }]],
  ['quantidade absurda', [{ servico_id: 5, quantidade: 100000 }]],
  ['quantidade fracionada', [{ servico_id: 5, quantidade: 1.5 }]],
  ['preço negativo', [{ servico_id: 5, preco: -10 }]],
  ['preço zero', [{ servico_id: 5, preco: 0 }]],
  ['preço absurdo', [{ servico_id: 5, preco: 99999999 }]],
  ['preço não numérico', [{ servico_id: 5, preco: 'caro' }]],
  ['id de serviço inválido', [{ servico_id: 'abc' }]],
]) {
  test(`criar_os rejeita ${rotulo} antes de criar ação`, async () => {
    const s = setup({ llmSteps: [toolCall('criar_os', { ...OS_ARGS, servicos }), finalText('corrija')] });
    await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
    assert.equal(s.telegram.sent[0].replyMarkup, undefined);
    assert.match(s.llm.calls[1].messages.find((m) => m.role === 'tool').content, /"erro"/);
    assert.equal(s.fetch.writes().length, 0);
  });
}

// ---------- baixa ----------

test('baixar_lancamento: confirmação usa dados da API; valor enviado é o valor_liquido da consulta', async () => {
  const s = setup({
    llmSteps: [
      toolCall('baixar_lancamento', { lancamento_id: 45, forma_pgto: 'pix', valor: '1.00', descricao: 'DESCRICAO FALSA' }),
      finalText('x'),
    ],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'baixa 45 pix'));
  const texto = s.telegram.sent[0].text;
  assert.ok(texto.includes(LANC_API.descricao));
  assert.ok(texto.includes(LANC_API.cliente_fornecedor));
  assert.ok(texto.includes('R$ 1.250,00'));
  assert.ok(texto.includes('10/12/2026'));
  assert.ok(texto.includes('Forma de pagamento: Pix'));
  assert.ok(!texto.includes('FALSA'));
  assert.equal(s.fetch.writes().length, 0);

  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: texto }));
  const w = s.fetch.writes();
  assert.equal(w.length, 1);
  assert.equal(w[0].path, '/lancamentos/45/baixa');
  assert.deepEqual(w[0].body, { forma_pgto: 'Pix', data_pagamento: '2026-12-14', valor: '1250.00' });
  assert.match(s.telegram.sent.at(-1).text, /Baixa registrada.*R\$ 1\.250,00.*Pix/s);
});

test('baixa: valor confirmado é mantido mesmo se o lançamento mudar até o clique (servidor decide com 409)', async () => {
  let valorAtual = '1250.00';
  const s = setup({
    routes: {
      'GET /lancamentos/45': () => [200, { status: true, result: { ...LANC_API, valor_liquido: valorAtual } }],
      'POST /lancamentos/45/baixa': (call) =>
        call.body.valor === valorAtual
          ? [200, { status: true, result: {} }]
          : [409, { status: false, message: 'O valor informado difere do valor líquido do lançamento.' }],
    },
    llmSteps: [toolCall('baixar_lancamento', { lancamento_id: 45, forma_pgto: 'Pix' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'baixa'));
  valorAtual = '1300.00'; // alterado entre o preview e o clique
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
  const w = s.fetch.writes();
  assert.equal(w[0].body.valor, '1250.00');
  assert.match(s.telegram.sent.at(-1).text, /difere do valor líquido/);
});

test('baixa: erro 409 da API é mostrado verbatim', async () => {
  const s = setup({
    routes: { 'POST /lancamentos/45/baixa': [409, { status: false, message: 'Lançamento já foi baixado.' }] },
    llmSteps: [toolCall('baixar_lancamento', { lancamento_id: 45, forma_pgto: 'Pix' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'baixa'));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
  assert.match(s.telegram.sent.at(-1).text, /Lançamento já foi baixado\./);
});

for (const [rotulo, args, lanc, esperado] of [
  ['forma de pagamento inválida', { lancamento_id: 45, forma_pgto: 'escambo' }, LANC_API, /Forma de pagamento inválida/],
  ['lançamento vinculado a atendimento', { lancamento_id: 45, forma_pgto: 'Pix' }, { ...LANC_API, vinculado_a_atendimento: true, atendimento_id: 9 }, /vinculado ao atendimento #9/],
  ['lançamento já baixado', { lancamento_id: 45, forma_pgto: 'Pix' }, { ...LANC_API, baixado: 1 }, /já está baixado/],
  ['lançamento inexistente', { lancamento_id: 46, forma_pgto: 'Pix' }, LANC_API, /Não encontrei o lançamento #46/],
  ['lançamento que não é receita', { lancamento_id: 45, forma_pgto: 'Pix' }, { ...LANC_API, tipo: 'despesa' }, /não é uma receita/],
  ['data futura', { lancamento_id: 45, forma_pgto: 'Pix', data_pagamento: '2027-01-01' }, LANC_API, /futura/],
  ['data malformada', { lancamento_id: 45, forma_pgto: 'Pix', data_pagamento: '14/12/2026' }, LANC_API, /YYYY-MM-DD/],
]) {
  test(`baixar_lancamento recusa ${rotulo} sem criar ação`, async () => {
    const s = setup({
      routes: { 'GET /lancamentos/45': [200, { status: true, result: lanc }], 'GET /lancamentos/46': [404, { status: false, message: 'Lançamento não encontrado.' }] },
      llmSteps: [toolCall('baixar_lancamento', args), finalText('x')],
    });
    await s.bot.handleUpdate(msgUpdate(RAFAELA, 'baixa'));
    assert.match(s.llm.calls[1].messages.find((m) => m.role === 'tool').content, esperado);
    assert.equal(s.telegram.sent[0].replyMarkup, undefined);
    assert.equal(s.fetch.writes().length, 0);
  });
}

// ---------- criar_os: falha parcial ----------

test('criar_os: falha ao adicionar serviço relata a OS criada e o que falhou, sem retry', async () => {
  let tentativasServico2 = 0;
  const s = setup({
    routes: {
      'POST /os/77/servicos': (call) => {
        if (call.body.idServico === 6) {
          tentativasServico2++;
          return [403, { status: false, message: 'OS finalizada, não é possível adicionar serviços.' }];
        }
        return [201, { status: true }];
      },
    },
    llmSteps: [toolCall('criar_os', { ...OS_ARGS, servicos: [{ servico_id: 5 }, { servico_id: 6 }] }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
  const resposta = s.telegram.sent.at(-1).text;
  assert.match(resposta, /OS #77 criada/);
  assert.match(resposta, /Adicionados:\n- Troca de Tela Premium/);
  assert.match(resposta, new RegExp(`Falharam:\\n- ${SERVICO2_API.nome}.*OS finalizada`));
  assert.match(resposta, /Total dos serviços adicionados: R\$ 300,00/);
  assert.equal(tentativasServico2, 1);
  assert.equal(s.fetch.writes().filter((c) => c.path === '/os').length, 1);
});

test('criar_os: falha em POST /os informa que nada foi registrado e não adiciona serviços', async () => {
  const s = setup({
    routes: { 'POST /os': [400, { status: false, message: 'Data inicial inválida' }] },
    llmSteps: [toolCall('criar_os', OS_ARGS), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
  assert.match(s.telegram.sent.at(-1).text, /Data inicial inválida.*Nada foi registrado/s);
  assert.equal(s.fetch.writes().length, 1);
});

// ---------- leitura ----------

test('ferramentas de leitura rodam na hora e devolvem dados ao modelo', async () => {
  const s = setup({
    routes: { 'GET /clientes': [200, { status: true, result: [CLIENTE_API] }] },
    llmSteps: [toolCall('buscar_clientes', { texto: 'João' }), finalText('Achei o João da Silva Real (#12).')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi o João'));
  const busca = s.fetch.calls.find((c) => c.path === '/clientes');
  assert.equal(busca.query.search, 'João');
  assert.match(s.llm.calls[1].messages.find((m) => m.role === 'tool').content, /João da Silva Real/);
  assert.equal(s.telegram.sent[0].text, 'Achei o João da Silva Real (#12).');
});

test('listar_lancamentos usa pendente + receita por padrão', async () => {
  const s = setup({ llmSteps: [toolCall('listar_lancamentos', {}), finalText('ok')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'o que está pendente?'));
  const c = s.fetch.calls.find((x) => x.path === '/lancamentos');
  assert.equal(c.query.status, 'pendente');
  assert.equal(c.query.tipo, 'receita');
});
