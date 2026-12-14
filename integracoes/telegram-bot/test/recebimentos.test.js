import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolDefinitions } from '../src/tools.js';
import { buildSystemPrompt } from '../src/prompt.js';
import { createActions } from '../src/actions.js';
import { createMapOsClient } from '../src/mapos.js';
import { chaveIdempotencia } from '../src/recebimentos.js';
import { normalizarFormaRecebimento, ValidationError } from '../src/validate.js';
import {
  OS_LISTA_API,
  OUTRA_ALLOWED,
  RAFAELA,
  REC_API,
  REC_DEPOIS,
  botoes,
  cbUpdate,
  finalText,
  msgUpdate,
  setup,
  toolCall,
} from './helpers.js';

const toolMsg = (s, i = 1) => JSON.parse(s.llm.calls[i].messages.findLast((m) => m.role === 'tool').content);
const REC_ARGS = { os_id: 88, valor: 180, forma_pgto: 'Pix' };

// ---------- listar_agenda ----------

test('listar_agenda: sem datas não envia de/ate (vale a semana padrão da API) e mapeia os campos', async () => {
  const s = setup({ llmSteps: [toolCall('listar_agenda', { texto: 'Fulana' }), finalText('ok')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'tem atendimento?'));
  const c = s.fetch.calls.find((x) => x.path === '/agenda');
  assert.deepEqual(c.query, { search: 'Fulana' });
  const r = toolMsg(s);
  assert.equal(r.total, 1);
  assert.deepEqual(r.compromissos[0], {
    id: 9,
    os_id: 88,
    cliente: 'Fulana de Tal',
    beneficiario: 'Fulana de Tal',
    titulo: 'Troca de tela',
    tipo: 'Atendimento',
    profissional: 'Rafaela',
    data: '15/12/2026',
    dia_semana: 'terça-feira',
    hora_inicio: '09:30',
    hora_fim: '10:30',
  });
});

test('listar_agenda: só "de" completa ate = de + 6 dias; só "ate" parte de hoje', async () => {
  const s = setup({
    llmSteps: [toolCall('listar_agenda', { de: '2026-12-21' }, 'a'), toolCall('listar_agenda', { ate: '2026-12-20' }, 'b'), finalText('ok')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'agenda'));
  const qs = s.fetch.calls.filter((x) => x.path === '/agenda').map((x) => x.query);
  assert.deepEqual(qs, [
    { de: '2026-12-21', ate: '2026-12-27' },
    { de: '2026-12-14', ate: '2026-12-20' },
  ]);
});

for (const [rotulo, args, esperado] of [
  ['período maior que 366 dias', { de: '2025-01-01', ate: '2026-12-01' }, /no máximo 366 dias/],
  ['data final anterior à inicial', { de: '2026-12-10', ate: '2026-12-01' }, /anterior/],
  ['data malformada', { de: '14/12/2026', ate: '2026-12-20' }, /YYYY-MM-DD/],
  ['data inexistente', { de: '2026-02-31' }, /YYYY-MM-DD/],
]) {
  test(`listar_agenda rejeita ${rotulo} sem chamar a API`, async () => {
    const s = setup({ llmSteps: [toolCall('listar_agenda', args), finalText('x')] });
    await s.bot.handleUpdate(msgUpdate(RAFAELA, 'agenda'));
    assert.match(toolMsg(s).erro, esperado);
    assert.equal(s.fetch.calls.filter((x) => x.path === '/agenda').length, 0);
  });
}

test('listar_agenda aceita período de exatamente 366 dias', async () => {
  const s = setup({ llmSteps: [toolCall('listar_agenda', { de: '2025-12-14', ate: '2026-12-15' }), finalText('x')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'agenda'));
  assert.equal(s.fetch.calls.filter((x) => x.path === '/agenda').length, 1);
});

test('listar_agenda: resultado vazio vira aviso, não erro', async () => {
  const s = setup({
    routes: { 'GET /agenda': [200, { status: true, result: { itens: [], total: 0 } }] },
    llmSteps: [toolCall('listar_agenda', { texto: 'Ninguém' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'agenda'));
  const r = toolMsg(s);
  assert.equal(r.total, 0);
  assert.deepEqual(r.compromissos, []);
  assert.match(r.aviso, /Nenhum compromisso/);
});

// ---------- listar_atendimentos ----------

test('listar_atendimentos: converte datas para dd/mm/YYYY, mapeia campos e formata valores', async () => {
  const s = setup({
    llmSteps: [toolCall('listar_atendimentos', { texto: 'Fulana', de: '2026-12-01', ate: '2026-12-31', status: 'Aberto' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'quando atendi a Fulana?'));
  const c = s.fetch.calls.find((x) => x.path === '/os');
  assert.equal(c.query.search, 'Fulana');
  assert.equal(c.query.from, '01/12/2026');
  assert.equal(c.query.to, '31/12/2026');
  assert.equal(c.query.status, 'Aberto');
  const r = toolMsg(s);
  assert.equal(r.encontrados, 1);
  assert.deepEqual(r.atendimentos[0], {
    id: 88,
    cliente: 'Fulana de Tal',
    data_inicial: '01/12/2026',
    data_final: '01/12/2026',
    status: 'Aberto',
    descricao: 'Notebook',
    defeito: 'Tela quebrada',
    total_produtos: 'R$ 30,00',
    total_servicos: 'R$ 200,00',
  });
});

test('listar_atendimentos: remove duplicados por idOs e limita a 15 exibidos', async () => {
  const muitos = [OS_LISTA_API, { ...OS_LISTA_API }];
  for (let i = 1; i <= 20; i++) muitos.push({ ...OS_LISTA_API, idOs: 100 + i });
  const s = setup({
    routes: { 'GET /os': [200, { status: true, result: muitos }] },
    llmSteps: [toolCall('listar_atendimentos', {}), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendimentos'));
  const r = toolMsg(s);
  assert.equal(r.encontrados, 21);
  assert.equal(r.exibidos, 15);
  assert.equal(new Set(r.atendimentos.map((a) => a.id)).size, 15);
});

test('listar_atendimentos: status:false da API é lista vazia com aviso', async () => {
  const s = setup({
    routes: { 'GET /os': [200, { status: false, message: 'Nenhuma OS encontrada', result: null }] },
    llmSteps: [toolCall('listar_atendimentos', { texto: 'Zzz' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'x'));
  const r = toolMsg(s);
  assert.equal(r.encontrados, 0);
  assert.match(r.aviso, /Nenhum atendimento/);
});

test('listar_atendimentos rejeita data inválida e intervalo invertido sem chamar a API', async () => {
  const s = setup({
    llmSteps: [
      toolCall('listar_atendimentos', { de: '2026-12-10', ate: '2026-12-01' }, 'a'),
      toolCall('listar_atendimentos', { de: 'ontem' }, 'b'),
      finalText('x'),
    ],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'x'));
  assert.equal(s.fetch.calls.filter((x) => x.path === '/os').length, 0);
  const erros = s.llm.calls[2].messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content).erro);
  assert.match(erros[0], /anterior/);
  assert.match(erros[1], /YYYY-MM-DD/);
});

// ---------- ver_recebimentos ----------

test('ver_recebimentos devolve valores formatados e histórico legível', async () => {
  const s = setup({ llmSteps: [toolCall('ver_recebimentos', { os_id: 88 }), finalText('x')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'x'));
  const r = toolMsg(s);
  assert.equal(r.total, 'R$ 230,00');
  assert.equal(r.recebido, 'R$ 50,00');
  assert.equal(r.saldo, 'R$ 180,00');
  assert.equal(r.pode_receber, true);
  assert.deepEqual(r.historico, [{ id: 3, tipo: 'sinal', valor: 'R$ 50,00', data: '01/12/2026', forma: 'Pix', estornado: false }]);
});

test('ver_recebimentos: OS inexistente (404) volta como erro ao modelo', async () => {
  const s = setup({
    routes: { 'GET /os/999/recebimentos': [404, { status: false, message: 'OS não encontrada.' }] },
    llmSteps: [toolCall('ver_recebimentos', { os_id: 999 }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'x'));
  assert.match(toolMsg(s).erro, /Não encontrei o atendimento #999/);
});

// ---------- registrar_recebimento ----------

test('registrar_recebimento: nada é gravado antes de Confirmar; texto vem da API, não do modelo', async () => {
  const s = setup({
    llmSteps: [
      toolCall('registrar_recebimento', { ...REC_ARGS, cliente: 'NOME FALSO', total: 1, saldo: 999 }),
      finalText('Pronto, registrei o pagamento!'),
    ],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'a Fulana pagou 180 no pix'));
  assert.equal(s.fetch.writes().length, 0);
  assert.equal(s.telegram.sent.length, 1);
  const t = s.telegram.sent[0].text;
  for (const trecho of [
    'Cliente: Fulana de Tal',
    'OS #88',
    'Total do atendimento: R$ 230,00',
    'Já recebido: R$ 50,00',
    'Valor a receber agora: R$ 180,00',
    'Saldo após o pagamento: R$ 0,00',
    'Forma de pagamento: Pix',
    'Data do pagamento: 14/12/2026',
  ]) {
    assert.ok(t.includes(trecho), `faltou: ${trecho}`);
  }
  assert.ok(!t.includes('FALSO') && !t.includes('registrei'));
  assert.equal(s.llm.calls[1].messages.findLast((m) => m.role === 'tool').content, 'aguardando confirmação do usuário');
  assert.ok(s.telegram.sent[0].replyMarkup);
});

test('registrar_recebimento: confirmar relê a OS e faz um único POST com valor, forma, data e chave de 32 hex', async () => {
  const s = setup({ llmSteps: [toolCall('registrar_recebimento', { ...REC_ARGS, data_pagamento: '2026-12-13' }), finalText('x')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'pagou'));
  const leiturasAntes = s.fetch.calls.filter((c) => c.path === '/os/88/recebimentos' && c.method === 'GET').length;
  const { ok } = botoes(s.telegram);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, ok));

  const leiturasDepois = s.fetch.calls.filter((c) => c.path === '/os/88/recebimentos' && c.method === 'GET').length;
  assert.equal(leiturasDepois, leiturasAntes + 1, 'releitura fresca na execução');
  const w = s.fetch.writes();
  assert.equal(w.length, 1);
  assert.equal(w[0].path, '/os/88/recebimentos');
  assert.deepEqual(Object.keys(w[0].body).sort(), ['chave', 'data', 'forma', 'valor']);
  assert.equal(w[0].body.valor, '180.00');
  assert.equal(w[0].body.forma, 'Pix');
  assert.equal(w[0].body.data, '2026-12-13');
  assert.match(w[0].body.chave, /^[0-9a-f]{32}$/);
  assert.equal(w[0].body.chave, chaveIdempotencia(ok.slice(3)), 'chave derivada do id da ação');
  const resposta = s.telegram.sent.at(-1).text;
  assert.match(resposta, /Recebimento registrado.*R\$ 180,00.*Pix.*#88.*Fulana de Tal/s);
  assert.match(resposta, /Saldo restante: R\$ 0,00/);
});

test('chaveIdempotencia: 32 hex minúsculos, determinística, e preserva hex válido', () => {
  const id = 'Zm9vYmFyYmF6cXV4MTIzNA';
  const k = chaveIdempotencia(id);
  assert.match(k, /^[0-9a-f]{32}$/);
  assert.equal(chaveIdempotencia(id), k);
  assert.notEqual(chaveIdempotencia(`${id}x`), k);
  assert.equal(chaveIdempotencia('0123456789abcdef0123456789abcdef'), '0123456789abcdef0123456789abcdef');
  assert.match(chaveIdempotencia('0123456789ABCDEF0123456789ABCDEF'), /^[0-9a-f]{32}$/);
});

test('registrar_recebimento: clique duplo (inclusive simultâneo) faz exatamente um POST', async () => {
  const s = setup({ llmSteps: [toolCall('registrar_recebimento', REC_ARGS), finalText('x')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'pagou'));
  const { ok } = botoes(s.telegram);
  await Promise.all([s.bot.handleUpdate(cbUpdate(RAFAELA, ok)), s.bot.handleUpdate(cbUpdate(RAFAELA, ok))]);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, ok));
  assert.equal(s.fetch.writes().length, 1);
  assert.equal(s.telegram.answers.filter((a) => /já foi processada/.test(a.text)).length, 2);
});

test('registrar_recebimento: cancelar, expirar e outro usuário não gravam nada', async () => {
  const s = setup({ llmSteps: [toolCall('registrar_recebimento', REC_ARGS), finalText('x')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'pagou'));
  const { ok, no } = botoes(s.telegram);
  await s.bot.handleUpdate(cbUpdate(OUTRA_ALLOWED, ok, { chatId: RAFAELA }));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, no));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, ok));
  assert.equal(s.fetch.writes().length, 0);

  const s2 = setup({ llmSteps: [toolCall('registrar_recebimento', REC_ARGS), finalText('x')] });
  await s2.bot.handleUpdate(msgUpdate(RAFAELA, 'pagou'));
  s2.now.advance(10 * 60_000 + 1);
  await s2.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s2.telegram).ok));
  assert.equal(s2.fetch.writes().length, 0);
  assert.match(s2.telegram.answers.at(-1).text, /expirou/);
});

test('registrar_recebimento: 409 da API é mostrado verbatim e nada mais acontece', async () => {
  const s = setup({
    routes: { 'POST /os/88/recebimentos': [409, { status: false, message: 'O valor excede o saldo a receber da OS.' }] },
    llmSteps: [toolCall('registrar_recebimento', REC_ARGS), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'pagou'));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
  assert.match(s.telegram.sent.at(-1).text, /O valor excede o saldo a receber da OS\./);
  assert.doesNotMatch(s.telegram.sent.at(-1).text, /✅/);
  assert.equal(s.fetch.writes().length, 1, 'sem retry');
});

test('registrar_recebimento: falha de rede no POST avisa resultado incerto, sem retry', async () => {
  const s = setup({ llmSteps: [toolCall('registrar_recebimento', REC_ARGS), finalText('x')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'pagou'));
  const original = s.fetch;
  let posts = 0;
  // troca o fetch por um que derruba só o POST
  const mapos2 = createMapOsClient({
    baseUrl: 'https://mapos.test/index.php/api/v1',
    email: 'a',
    password: 'b',
    sleep: async () => {},
    fetch: async (url, init = {}) => {
      if ((init.method ?? 'GET') === 'POST' && url.endsWith('/os/88/recebimentos')) {
        posts++;
        throw new TypeError('fetch failed');
      }
      return original(url, init);
    },
  });
  const r = await createActions({ mapos: mapos2, now: s.now }).run({
    id: 'abc',
    kind: 'registrar_recebimento',
    payload: { osId: 88, cliente: 'Fulana de Tal', forma: 'Pix', dataPagamento: '2026-12-14', valorCents: 18000, totalCents: 23000, recebidoCents: 5000, saldoCents: 18000 },
  });
  assert.match(r.text, /não sei se foi registrado/);
  assert.equal(posts, 1);
});

test('registrar_recebimento: se a OS mudou entre o resumo e o clique, nada é enviado', async () => {
  let recebido = '50.00';
  let saldo = '180.00';
  const s = setup({
    routes: { 'GET /os/88/recebimentos': () => [200, { status: true, result: { ...REC_API, recebido, saldo } }] },
    llmSteps: [toolCall('registrar_recebimento', REC_ARGS), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'pagou'));
  recebido = '100.00';
  saldo = '130.00';
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
  assert.equal(s.fetch.writes().length, 0);
  assert.match(s.telegram.sent.at(-1).text, /mudaram.*Nada foi registrado/s);
});

test('registrar_recebimento: se a OS deixou de aceitar recebimento até o clique, nada é enviado', async () => {
  let pode = true;
  const s = setup({
    routes: { 'GET /os/88/recebimentos': () => [200, { status: true, result: { ...REC_API, pode_receber: pode } }] },
    llmSteps: [toolCall('registrar_recebimento', REC_ARGS), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'pagou'));
  pode = false;
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
  assert.equal(s.fetch.writes().length, 0);
  assert.match(s.telegram.sent.at(-1).text, /não pode mais receber/);
});

for (const [rotulo, args, rec, esperado] of [
  ['valor acima do saldo', { ...REC_ARGS, valor: 180.01 }, REC_API, /maior que o saldo.*R\$ 180,00/],
  ['valor zero', { ...REC_ARGS, valor: 0 }, REC_API, /preco inválido|valor/i],
  ['valor negativo', { ...REC_ARGS, valor: -5 }, REC_API, /inválido/],
  ['valor não numérico', { ...REC_ARGS, valor: 'muito' }, REC_API, /inválido/],
  ['OS que não pode receber', REC_ARGS, { ...REC_API, pode_receber: false, status_os: 'Cancelado' }, /\(Cancelado\) não pode receber pagamentos/],
  ['OS legada', REC_ARGS, { ...REC_API, legado: true, pode_receber: false }, /legado/],
  ['OS sem saldo', REC_ARGS, { ...REC_API, recebido: '230.00', saldo: '0.00' }, /maior que o saldo/],
  ['data futura', { ...REC_ARGS, data_pagamento: '2026-12-15' }, REC_API, /futura/],
  ['data antiga demais', { ...REC_ARGS, data_pagamento: '2025-01-01' }, REC_API, /antiga demais/],
  ['data malformada', { ...REC_ARGS, data_pagamento: '14/12/2026' }, REC_API, /YYYY-MM-DD/],
  ['forma não aceita (Boleto)', { ...REC_ARGS, forma_pgto: 'Boleto' }, REC_API, /Forma de pagamento inválida/],
  ['forma ambígua (cartão)', { ...REC_ARGS, forma_pgto: 'cartão' }, REC_API, /Forma de pagamento inválida/],
  ['os_id inválido', { ...REC_ARGS, os_id: 'abc' }, REC_API, /os_id inválido/],
]) {
  test(`registrar_recebimento recusa ${rotulo} antes de criar a ação pendente`, async () => {
    const s = setup({
      routes: { 'GET /os/88/recebimentos': [200, { status: true, result: rec }] },
      llmSteps: [toolCall('registrar_recebimento', args), finalText('corrija')],
    });
    await s.bot.handleUpdate(msgUpdate(RAFAELA, 'pagou'));
    assert.match(toolMsg(s).erro, esperado);
    assert.equal(s.telegram.sent[0].replyMarkup, undefined);
    assert.equal(s.fetch.writes().length, 0);
  });
}

test('registrar_recebimento: OS inexistente não cria ação', async () => {
  const s = setup({
    routes: { 'GET /os/404/recebimentos': [404, { status: false, message: 'OS não encontrada.' }] },
    llmSteps: [toolCall('registrar_recebimento', { ...REC_ARGS, os_id: 404 }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'pagou'));
  assert.match(toolMsg(s).erro, /Não encontrei o atendimento #404/);
  assert.equal(s.telegram.sent[0].replyMarkup, undefined);
});

test('registrar_recebimento: recebe o valor exato do saldo (pagamento parcial depois quitação) e usa a data de hoje por padrão', async () => {
  const s = setup({
    routes: { 'POST /os/88/recebimentos': [201, { status: true, result: { ...REC_DEPOIS, saldo: '130.00', recebido: '100.00' } }] },
    llmSteps: [toolCall('registrar_recebimento', { ...REC_ARGS, valor: '50,00' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'pagou 50'));
  assert.match(s.telegram.sent[0].text, /Saldo após o pagamento: R\$ 130,00/);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
  const w = s.fetch.writes()[0];
  assert.equal(w.body.valor, '50.00');
  assert.equal(w.body.data, '2026-12-14');
  assert.match(s.telegram.sent.at(-1).text, /Saldo restante: R\$ 130,00/, 'saldo vem da resposta do POST');
});

test('forma de recebimento: normaliza variações e aceita só as 4 formas', () => {
  assert.equal(normalizarFormaRecebimento('pix'), 'Pix');
  assert.equal(normalizarFormaRecebimento(' PIX '), 'Pix');
  assert.equal(normalizarFormaRecebimento('dinheiro'), 'Dinheiro');
  assert.equal(normalizarFormaRecebimento('cartao de credito'), 'Cartão de Crédito');
  assert.equal(normalizarFormaRecebimento('crédito'), 'Cartão de Crédito');
  assert.equal(normalizarFormaRecebimento('Débito'), 'Cartão de Débito');
  for (const ruim of ['Boleto', 'Cheque', 'Transferência TED', 'ted', 'cartão', '', undefined, 5]) {
    assert.throws(() => normalizarFormaRecebimento(ruim), ValidationError);
  }
});

// ---------- lista de tools e prompt ----------

test('lista de ferramentas expõe as novas leituras e escrita, mantendo as antigas', () => {
  const nomes = toolDefinitions.map((t) => t.function.name);
  assert.deepEqual(nomes, [
    'buscar_clientes',
    'buscar_servicos',
    'listar_lancamentos',
    'listar_agenda',
    'listar_atendimentos',
    'ver_recebimentos',
    'criar_cliente',
    'criar_os',
    'adicionar_anotacao',
    'agendar_atendimento',
    'atualizar_status',
    'registrar_recebimento',
    'estornar_recebimento',
    'baixar_insumos_padrao',
    'baixar_lancamento',
  ]);
  const rec = toolDefinitions.find((t) => t.function.name === 'registrar_recebimento').function.parameters;
  assert.deepEqual(rec.properties.forma_pgto.enum, ['Pix', 'Dinheiro', 'Cartão de Crédito', 'Cartão de Débito']);
  assert.deepEqual(rec.required, ['os_id', 'valor', 'forma_pgto']);
});

test('prompt orienta recebimento por atendimento, agenda x OS e semana segunda–domingo', () => {
  const p = buildSystemPrompt('2026-12-14');
  assert.match(p, /registrar_recebimento/);
  assert.match(p, /listar_atendimentos.*ver_recebimentos/s);
  assert.match(p, /SOMENTE para um lançamento que NÃO esteja vinculado/);
  assert.match(p, /agenda.*horários agendados, passados e futuros/s);
  assert.match(p, /segunda a domingo/);
  assert.match(p, /grafia/);
});

test('agenda e OS de uma pergunta de "quando atendi" podem ser consultadas na mesma rodada', async () => {
  const s = setup({
    llmSteps: [
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'a', type: 'function', function: { name: 'listar_agenda', arguments: JSON.stringify({ texto: 'Fulana', de: '2025-12-14', ate: '2026-12-14' }) } },
          { id: 'b', type: 'function', function: { name: 'listar_atendimentos', arguments: JSON.stringify({ texto: 'Fulana' }) } },
        ],
      },
      finalText('Atendeu em 01/12/2026.'),
    ],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'quando atendi a Fulana?'));
  assert.equal(s.fetch.calls.filter((c) => c.path === '/agenda').length, 1);
  assert.equal(s.fetch.calls.filter((c) => c.path === '/os').length, 1);
  assert.equal(s.telegram.sent[0].text, 'Atendeu em 01/12/2026.');
});
