import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSystemPrompt } from '../src/prompt.js';
import { INSUMOS_API, RAFAELA, botoes, cbUpdate, finalText, msgUpdate, setup, toolCall } from './helpers.js';

const OS_ARGS = { cliente_id: 12, menor: false, descricao: 'Perfuração', servicos: [{ servico_id: 5 }] };
const COMPLETA = {
  ...OS_ARGS,
  data_atendimento: '2026-12-14',
  horario: '09:00',
  recebimentos: [{ valor: 100, forma_pgto: 'Pix' }],
};
const ROTAS_COMPLETA = {
  'POST /agenda': [201, { status: true, result: { id: 4, inicio: '2026-12-14 09:00:00', fim: '2026-12-14 10:00:00' } }],
  'POST /os/77/recebimentos': [201, { status: true, result: {} }],
};
const PREVIA_88 = {
  ...INSUMOS_API,
  os_id: 88,
  cliente: 'Fulana de Tal',
  previa: true,
  consumidos: [
    { insumo_id: 1, insumo: 'Gaze', unidade: 'un', quantidade: '4.000', custo: '8.00' },
    { insumo_id: 2, insumo: 'Álcool', unidade: 'ml', quantidade: '1.500', custo: '0.75' },
  ],
  custo_total: '8.75',
  servicos: [
    { item_id: 1, servico_id: 5, servico: 'Perfuração', situacao: 'a_baixar' },
    { item_id: 2, servico_id: 6, servico: 'Brinco extra', situacao: 'sem_composicao' },
  ],
};
const BAIXADO_88 = { ...PREVIA_88, previa: false, servicos: [{ ...PREVIA_88.servicos[0], situacao: 'baixado' }, PREVIA_88.servicos[1]] };
const caminhos = (s) => s.fetch.writes().map((w) => `${w.method} ${w.path}`);
const toolMsg = (s) => JSON.parse(s.llm.calls[1].messages.findLast((m) => m.role === 'tool').content);

async function confirmarOs(routes = {}, args = COMPLETA) {
  const s = setup({ routes: { ...ROTAS_COMPLETA, ...routes }, llmSteps: [toolCall('criar_os', args), finalText('x')] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi a Fulana'));
  return s;
}

test('criar_os: a confirmação avisa a baixa dos insumos padrão e nada é gravado antes do clique', async () => {
  const s = await confirmarOs();
  assert.match(s.telegram.sent[0].text, /Insumos: os insumos padrão dos serviços serão baixados do estoque/);
  assert.equal(s.fetch.writes().length, 0);
  assert.equal(s.fetch.calls.some((c) => c.path.includes('insumos-padrao')), false, 'nem a prévia: a OS ainda não existe');
});

test('criar_os: insumos baixados uma vez depois dos serviços e antes da agenda e dos recebimentos', async () => {
  const s = await confirmarOs();
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));

  assert.deepEqual(caminhos(s), ['POST /os', 'POST /os/77/servicos', 'POST /os/77/insumos-padrao', 'POST /agenda', 'POST /os/77/recebimentos']);
  assert.match(s.telegram.sent.at(-1).text, /OS #77 criada.*\n✅ Insumos baixados: Gaze 4 un · custo R\$ 8,00\.\n✅ Agendado.*\n✅ Recebimento registrado/s);
});

test('criar_os: falha nos insumos é avisada e não impede agenda nem recebimentos', async () => {
  let tentativas = 0;
  const s = await confirmarOs({
    'POST /os/77/insumos-padrao': () => {
      tentativas++;
      return [409, { status: false, message: 'Estoque insuficiente para Gaze. Nenhum consumo padrão foi registrado.' }];
    },
  });
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));

  assert.equal(tentativas, 1, 'sem retry');
  assert.deepEqual(caminhos(s).slice(-2), ['POST /agenda', 'POST /os/77/recebimentos']);
  const t = s.telegram.sent.at(-1).text;
  assert.match(t, /⚠️ Insumos padrão NÃO baixados: Estoque insuficiente para Gaze\..*tela de custos da OS #77/);
  assert.match(t, /✅ Agendado na agenda.*✅ Recebimento registrado/s);
});

test('criar_os: sem resposta na baixa dos insumos diz que não sabe e segue sem repetir', async () => {
  const s = await confirmarOs({ 'POST /os/77/insumos-padrao': [500, { status: false, message: 'erro' }] }, OS_ARGS);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));

  assert.equal(caminhos(s).filter((c) => c.endsWith('/insumos-padrao')).length, 1);
  assert.match(s.telegram.sent.at(-1).text, /OS #77 criada.*não sei se foram baixados/s);
});

test('criar_os: serviços sem composição aparecem como não baixados', async () => {
  const semComposicao = { ...INSUMOS_API, consumidos: [], custo_total: '0.00', servicos: [{ ...INSUMOS_API.servicos[0], situacao: 'sem_composicao' }] };
  const s = await confirmarOs({ 'POST /os/77/insumos-padrao': [200, { status: true, result: semComposicao }] }, OS_ARGS);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));

  assert.match(s.telegram.sent.at(-1).text, /Nenhum insumo padrão a baixar \(sem composição: Troca de Tela Premium\)/);
});

test('criar_os sem serviços não chama os insumos; falha parcial nos serviços também não', async () => {
  const vazia = await confirmarOs({}, { ...OS_ARGS, servicos: [] });
  assert.doesNotMatch(vazia.telegram.sent[0].text, /Insumos/);
  await vazia.bot.handleUpdate(cbUpdate(RAFAELA, botoes(vazia.telegram).ok));
  assert.deepEqual(caminhos(vazia), ['POST /os']);

  const parcial = await confirmarOs(
    { 'POST /os/77/servicos': (call) => (call.body.idServico === 6 ? [403, { status: false, message: 'Não deu.' }] : [201, { status: true }]) },
    { ...OS_ARGS, servicos: [{ servico_id: 5 }, { servico_id: 6 }] },
  );
  await parcial.bot.handleUpdate(cbUpdate(RAFAELA, botoes(parcial.telegram).ok));
  assert.equal(caminhos(parcial).some((c) => c.endsWith('/insumos-padrao')), false);
  assert.match(parcial.telegram.sent.at(-1).text, /insumos padrão não foram baixados/);
});

function pedirBaixa(routes = {}) {
  return setup({
    routes: {
      'GET /os/88/insumos-padrao': [200, { status: true, result: PREVIA_88 }],
      'POST /os/88/insumos-padrao': [201, { status: true, result: BAIXADO_88 }],
      ...routes,
    },
    llmSteps: [toolCall('baixar_insumos_padrao', { os_id: 88 }), finalText('x')],
  });
}

test('baixar_insumos_padrao: prévia com custo na confirmação; um único POST depois do clique', async () => {
  const s = pedirBaixa();
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'baixa os insumos da OS 88'));
  assert.equal(s.fetch.writes().length, 0);
  const t = s.telegram.sent[0].text;
  for (const trecho of [
    'Cliente: Fulana de Tal',
    'OS #88',
    '- Gaze: 4 un (R$ 8,00)',
    '- Álcool: 1,5 ml (R$ 0,75)',
    'Custo estimado: R$ 8,75',
    'Não baixa nada: sem composição: Brinco extra',
  ]) {
    assert.ok(t.includes(trecho), `faltou: ${trecho}`);
  }

  const { ok } = botoes(s.telegram);
  await Promise.all([s.bot.handleUpdate(cbUpdate(RAFAELA, ok)), s.bot.handleUpdate(cbUpdate(RAFAELA, ok))]);
  assert.deepEqual(caminhos(s), ['POST /os/88/insumos-padrao']);
  assert.match(s.telegram.sent.at(-1).text, /OS #88 \(Fulana de Tal\): ✅ Insumos baixados: Gaze 4 un, Álcool 1,5 ml · custo R\$ 8,75\. Não baixado \(sem composição: Brinco extra\)/);
});

test('baixar_insumos_padrao: recusa do Map-OS depois do clique é mostrada, sem nova tentativa', async () => {
  const s = pedirBaixa({ 'POST /os/88/insumos-padrao': [409, { status: false, message: 'Estoque insuficiente para Gaze.' }] });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'baixa os insumos da OS 88'));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok));
  assert.equal(s.fetch.writes().length, 1);
  assert.match(s.telegram.sent.at(-1).text, /❌ Insumos padrão NÃO baixados: Estoque insuficiente para Gaze\./);
});

for (const [rotulo, rota, esperado] of [
  ['estoque insuficiente na prévia', [409, { status: false, message: 'Estoque insuficiente para Gaze.' }], /Estoque insuficiente para Gaze/],
  ['sem permissão', [403, { status: false, message: 'Você não está autorizado a ver os custos do atendimento.' }], /não está autorizado/],
  ['OS inexistente', [404, { status: false, message: 'OS não encontrada.' }], /Não encontrei o atendimento #88/],
  ['nada a baixar', [200, { status: true, result: { ...PREVIA_88, consumidos: [], custo_total: '0.00', servicos: [{ ...PREVIA_88.servicos[0], situacao: 'ja_baixado' }] } }], /Nada a baixar.*já baixados antes: Perfuração/],
]) {
  test(`baixar_insumos_padrao: ${rotulo} não gera confirmação nem escrita`, async () => {
    const s = pedirBaixa({ 'GET /os/88/insumos-padrao': rota });
    await s.bot.handleUpdate(msgUpdate(RAFAELA, 'baixa os insumos da OS 88'));
    const r = toolMsg(s);
    assert.match(r.erro ?? r.aviso, esperado);
    assert.equal(s.telegram.sent.some((m) => m.replyMarkup), false);
    assert.equal(s.fetch.writes().length, 0);
  });
}

test('prompt: insumos já saem com criar_os; baixar_insumos_padrao só para OS existente e pede confirmação', () => {
  const p = buildSystemPrompt('2026-12-14');
  assert.match(p, /não chame baixar_insumos_padrao para uma OS que acabou de criar/);
  assert.match(p, /baixar_insumos_padrao e baixar_lancamento NÃO executam nada na hora/);
});
