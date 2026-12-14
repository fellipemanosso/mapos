import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RAFAELA, botoes, cbUpdate, finalText, msgUpdate, setup, toolCall } from './helpers.js';

test('atualizar_status: confirmação mostra status atual → novo e só grava após o clique', async () => {
  const s = setup({
    routes: { 'POST /os/88/status': [200, { status: true, result: { os_id: 88, status_os: 'Finalizado' } }] },
    llmSteps: [toolCall('atualizar_status', { os_id: 88, status: 'finalizado' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'finaliza a OS 88'));
  assert.equal(s.fetch.writes().length, 0);
  assert.match(s.telegram.sent[0].text, /OS #88.*Status: \S+( \S+)* → Finalizado/s);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));
  assert.deepEqual(s.fetch.writes().map((w) => [w.path, w.body]), [['/os/88/status', { status: 'Finalizado' }]]);
  assert.match(s.telegram.sent.at(-1).text, /status mudou de .* para Finalizado/);
});

test('atualizar_status recusa Cancelado e Faturado antes de qualquer confirmação', async () => {
  for (const status of ['Cancelado', 'Faturado']) {
    const s = setup({ llmSteps: [toolCall('atualizar_status', { os_id: 88, status }), finalText('x')] });
    await s.bot.handleUpdate(msgUpdate(RAFAELA, 'cancela a OS 88'));
    assert.match(s.llm.calls[1].messages.find((m) => m.role === 'tool').content, /Status inválido/);
    assert.equal(s.telegram.sent.every((m) => !m.replyMarkup), true);
  }
});

test('atualizar_status: OS já no status pedido não gera confirmação', async () => {
  const s = setup({
    routes: { 'GET /os/88/recebimentos': [200, { status: true, result: { os_id: 88, cliente: 'X', status_os: 'Finalizado', total: '10.00', recebido: '0.00', saldo: '10.00', pode_receber: true, legado: false, historico: [] } }] },
    llmSteps: [toolCall('atualizar_status', { os_id: 88, status: 'Finalizado' }), finalText('Já está finalizada.')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'finaliza a OS 88'));
  assert.match(s.llm.calls[1].messages.find((m) => m.role === 'tool').content, /já está como Finalizado/);
  assert.equal(s.fetch.writes().length, 0);
});

test('atualizar_status: API recusa (OS faturada) e o bot diz que nada foi alterado', async () => {
  const s = setup({
    routes: { 'POST /os/88/status': [409, { status: false, message: 'Este atendimento está faturado' }] },
    llmSteps: [toolCall('atualizar_status', { os_id: 88, status: 'Finalizado' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'finaliza'));
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));
  assert.match(s.telegram.sent.at(-1).text, /Não foi possível mudar o status.*faturado.*Nada foi alterado/s);
});

test('atualizar_status: OS faturada no fluxo anterior (legado) não gera confirmação', async () => {
  const s = setup({
    routes: { 'GET /os/88/recebimentos': [200, { status: true, result: { os_id: 88, cliente: 'X', status_os: 'Aberto', total: '10.00', recebido: '0.00', saldo: '10.00', pode_receber: false, legado: true, historico: [] } }] },
    llmSteps: [toolCall('atualizar_status', { os_id: 88, status: 'Finalizado' }), finalText('Pelo Map-OS.')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'finaliza a OS 88'));
  assert.match(s.llm.calls[1].messages.find((m) => m.role === 'tool').content, /fluxo anterior/);
  assert.equal(s.telegram.sent.every((m) => !m.replyMarkup), true);
});

test('buscar_servicos: "perfuração baby" acha "Perfuração Humanizada — Baby" buscando por palavra', async () => {
  const catalogo = [
    { idServicos: 1, nome: 'Perfuração Humanizada — Baby', preco: '211.50' },
    { idServicos: 2, nome: 'Perfuração Humanizada — Kids/Adulto', preco: '180.00' },
  ];
  const s = setup({
    routes: {
      'GET /servicos': (call) => {
        const q = String(call.query?.search ?? call.url ?? '').toLowerCase();
        const achados = q.includes('perfuração baby') ? [] : catalogo.filter((c) => c.nome.toLowerCase().includes(q.includes('baby') ? 'baby' : 'perfura'));
        return [200, { status: true, result: achados }];
      },
    },
    llmSteps: [toolCall('buscar_servicos', { texto: 'perfuração baby' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'perfuração baby'));
  const r = JSON.parse(s.llm.calls[1].messages.find((m) => m.role === 'tool').content);
  assert.deepEqual(r.resultados.map((x) => x.id), [1], 'só o que tem as duas palavras');
});
