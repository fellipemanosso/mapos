import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RAFAELA, botoes, cbUpdate, finalText, msgUpdate, setup, toolCall } from './helpers.js';

const SEM_CLIENTES = { 'GET /clientes': [200, { status: true, result: [] }] };
const OS_COM_HORARIO = {
  menor: false,
  cliente_novo: { nome: 'Yasmin' },
  data_atendimento: '2026-12-09',
  horario: '9h',
  descricao: 'Perfuração',
  servicos: [{ servico_id: 5, preco: 200 }],
  recebimentos: [{ valor: 60, forma_pgto: 'Pix', data_pagamento: '2026-12-09' }],
};

async function confirmar(s, texto = 'atendi') {
  await s.bot.handleUpdate(msgUpdate(RAFAELA, texto));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));
}

test('criar_os com horário: reserva na agenda depois dos serviços e antes dos recebimentos', async () => {
  const s = setup({
    routes: {
      ...SEM_CLIENTES,
      'POST /clientes': [201, { status: true, result: { idClientes: 31 } }],
      'POST /agenda': [201, { status: true, result: { id: 4, inicio: '2026-12-09 09:00:00', fim: '2026-12-09 10:00:00' } }],
      'POST /os/77/recebimentos': [201, { status: true, result: {} }],
    },
    llmSteps: [toolCall('criar_os', OS_COM_HORARIO), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  assert.match(s.telegram.sent[0].text, /Data do atendimento: 09\/12\/2026 às 09:00 \(reservado na agenda\)/);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));

  const w = s.fetch.writes();
  assert.deepEqual(w.map((x) => `${x.method} ${x.path}`), ['POST /clientes', 'POST /os', 'POST /os/77/servicos', 'POST /os/77/insumos-padrao', 'POST /agenda', 'POST /os/77/recebimentos']);
  const agenda = w[4].body;
  assert.equal(agenda.os_id, 77);
  assert.equal(agenda.inicio, '2026-12-09T09:00');
  assert.ok(Number.isInteger(agenda.usuarios_id), 'a profissional é o técnico configurado');
  assert.match(s.telegram.sent.at(-1).text, /Insumos baixados: Gaze 4 un · custo R\$ 8,00.*Agendado na agenda: 09\/12\/2026 às 09:00 até 10:00.*Recebimento registrado/s);
});

test('criar_os: conflito na agenda é avisado e não impede os recebimentos', async () => {
  const s = setup({
    routes: {
      ...SEM_CLIENTES,
      'POST /clientes': [201, { status: true, result: { idClientes: 31 } }],
      'POST /agenda': [409, { status: false, message: 'Este horário conflita com uma reserva.' }],
      'POST /os/77/recebimentos': [201, { status: true, result: {} }],
    },
    llmSteps: [toolCall('criar_os', OS_COM_HORARIO), finalText('x')],
  });
  await confirmar(s);
  assert.equal(s.fetch.writes().filter((x) => x.path === '/os/77/recebimentos').length, 1);
  assert.match(s.telegram.sent.at(-1).text, /NÃO agendado: Este horário conflita.*Agende a OS #77/s);
});

test('criar_os sem horário não toca na agenda; horário sem serviço não gera confirmação', async () => {
  const semHorario = setup({
    routes: { ...SEM_CLIENTES, 'POST /clientes': [201, { status: true, result: { idClientes: 31 } }], 'POST /os/77/recebimentos': [201, { status: true, result: {} }] },
    llmSteps: [toolCall('criar_os', { ...OS_COM_HORARIO, horario: undefined }), finalText('x')],
  });
  await confirmar(semHorario);
  assert.equal(semHorario.fetch.writes().some((x) => x.path === '/agenda'), false);

  const semServico = setup({
    routes: SEM_CLIENTES,
    llmSteps: [toolCall('criar_os', { ...OS_COM_HORARIO, servicos: [], recebimentos: [] }), finalText('Qual serviço?')],
  });
  await semServico.bot.handleUpdate(msgUpdate(RAFAELA, 'atendi'));
  assert.match(semServico.llm.calls[1].messages.find((m) => m.role === 'tool').content, /precisa de ao menos um serviço/);
  assert.equal(semServico.telegram.sent.every((m) => !m.replyMarkup), true);
});

test('agendar_atendimento: confirma e só então reserva o horário da OS existente', async () => {
  const s = setup({
    routes: { 'POST /agenda': [201, { status: true, result: { id: 9, fim: '2026-12-21 15:30:00' } }] },
    llmSteps: [toolCall('agendar_atendimento', { os_id: 88, data: '2026-12-21', horario: '14:30' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'marca a OS 88 dia 21 às 14:30'));
  assert.equal(s.fetch.writes().length, 0);
  assert.match(s.telegram.sent[0].text, /OS #88.*Data: 21\/12\/2026 \(segunda-feira\) às 14:30/s);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));
  const [w] = s.fetch.writes();
  assert.equal(w.path, '/agenda');
  assert.equal(w.body.inicio, '2026-12-21T14:30');
  assert.equal(w.body.duracao_min, undefined);
  assert.match(s.telegram.sent.at(-1).text, /OS #88.*agendada: 21\/12\/2026 às 14:30 até 15:30/);
});

test('agendar_atendimento: horário inválido ou OS cancelada não geram confirmação', async () => {
  const invalido = setup({ llmSteps: [toolCall('agendar_atendimento', { os_id: 88, data: '2026-12-21', horario: '25:00' }), finalText('x')] });
  await invalido.bot.handleUpdate(msgUpdate(RAFAELA, 'marca'));
  assert.match(invalido.llm.calls[1].messages.find((m) => m.role === 'tool').content, /horario inválido/);

  const cancelada = setup({
    routes: { 'GET /os/88/recebimentos': [200, { status: true, result: { os_id: 88, cliente: 'X', status_os: 'Cancelado', total: '1.00', recebido: '0.00', saldo: '1.00', pode_receber: false, legado: false, historico: [] } }] },
    llmSteps: [toolCall('agendar_atendimento', { os_id: 88, data: '2026-12-21', horario: '14:30' }), finalText('x')],
  });
  await cancelada.bot.handleUpdate(msgUpdate(RAFAELA, 'marca'));
  assert.match(cancelada.llm.calls[1].messages.find((m) => m.role === 'tool').content, /cancelado/);
  for (const s of [invalido, cancelada]) assert.equal(s.telegram.sent.every((m) => !m.replyMarkup), true);
});
