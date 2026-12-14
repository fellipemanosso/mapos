import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RAFAELA, botoes, cbUpdate, finalText, msgUpdate, setup, toolCall } from './helpers.js';

test('adicionar_anotacao: confirma e só então grava a anotação na OS', async () => {
  const s = setup({
    routes: { 'POST /os/88/anotacoes': [201, { status: true, result: { idAnotacoes: 5 } }] },
    llmSteps: [toolCall('adicionar_anotacao', { os_id: 88, texto: 'Cliente pediu retorno em 30 dias' }), finalText('x')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'anota que pediu retorno'));
  assert.equal(s.fetch.writes().length, 0);
  assert.match(s.telegram.sent[0].text, /OS #88.*Anotação: Cliente pediu retorno em 30 dias/s);
  await s.bot.handleUpdate(cbUpdate(RAFAELA, botoes(s.telegram).ok, { text: s.telegram.sent[0].text }));
  assert.deepEqual(s.fetch.writes().map((w) => [w.path, w.body]), [['/os/88/anotacoes', { anotacao: 'Cliente pediu retorno em 30 dias' }]]);
  assert.match(s.telegram.sent.at(-1).text, /Anotação adicionada à OS #88/);
});

test('adicionar_anotacao: OS cancelada não gera confirmação', async () => {
  const s = setup({
    routes: { 'GET /os/88/recebimentos': [200, { status: true, result: { os_id: 88, cliente: 'X', status_os: 'Cancelado', total: '1.00', recebido: '0.00', saldo: '1.00', pode_receber: false, legado: false, historico: [] } }] },
    llmSteps: [toolCall('adicionar_anotacao', { os_id: 88, texto: 'x' }), finalText('Pelo Map-OS.')],
  });
  await s.bot.handleUpdate(msgUpdate(RAFAELA, 'anota'));
  assert.match(s.llm.calls[1].messages.find((m) => m.role === 'tool').content, /não aceita anotações/);
  assert.equal(s.telegram.sent.every((m) => !m.replyMarkup), true);
});
