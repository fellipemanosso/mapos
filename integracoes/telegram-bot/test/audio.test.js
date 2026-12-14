import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AVISO_DIGITE, AVISO_GRANDE, AVISO_LONGO, MAX_BYTES, createTranscriber, createVoiceHandler } from '../src/audio.js';
import { createTelegramClient } from '../src/telegram.js';
import { INTRUSO, RAFAELA, finalText, jsonResponse, setup, toolCall } from './helpers.js';

const FALA = 'a Fulana pagou 180 no Pix';

/** Bot com Telegram (getFile/download) e transcrição falsos; a transcrição usa o cliente real com fetch falso. */
function setupAudio({ llmSteps = [finalText('ok')], resposta = () => jsonResponse(200, { text: ` ${FALA} ` }), arquivo = { file_path: 'voice/file_1.oga', file_size: 2048 } } = {}) {
  const transcricoes = [];
  const fetch = async (url, init) => {
    transcricoes.push({ url, init });
    return resposta();
  };
  const transcriber = createTranscriber({ baseUrl: 'https://llm.test/v1', apiKey: 'chave', model: 'gpt-4o-mini-transcribe', fetch });
  const s = setup({ llmSteps, transcriber });
  const t = s.telegram;
  t.getFiles = [];
  t.downloads = [];
  t.getFile = async (fileId) => {
    t.getFiles.push(fileId);
    return { file_id: fileId, ...arquivo };
  };
  t.downloadFile = async (filePath, opts) => {
    t.downloads.push({ filePath, opts });
    return new Uint8Array(16);
  };
  return { ...s, transcricoes };
}

const vozUpdate = (userId, midia = {}, campo = 'voice') => ({
  update_id: 3,
  message: { message_id: 11, from: { id: userId }, chat: { id: userId }, [campo]: { file_id: 'F1', duration: 7, file_size: 2048, ...midia } },
});

test('voz: transcreve, mostra "Entendi" e entrega o texto ao agente como mensagem digitada, com confirmação', async () => {
  const s = setupAudio({ llmSteps: [toolCall('registrar_recebimento', { os_id: 88, valor: 180, forma_pgto: 'Pix' }), finalText('x')] });
  await s.bot.handleUpdate(vozUpdate(RAFAELA));

  assert.deepEqual(s.telegram.getFiles, ['F1']);
  assert.deepEqual(s.telegram.downloads, [{ filePath: 'voice/file_1.oga', opts: { maxBytes: MAX_BYTES } }]);
  const [{ url, init }] = s.transcricoes;
  assert.equal(url, 'https://llm.test/v1/audio/transcriptions');
  assert.equal(init.headers.authorization, 'Bearer chave');
  assert.equal(init.body.get('model'), 'gpt-4o-mini-transcribe');
  assert.equal(init.body.get('file').name, 'audio.ogg', '.oga do Telegram vai como .ogg, formato aceito pela API');

  assert.equal(s.telegram.sent[0].text, `Entendi: “${FALA}”`);
  assert.deepEqual(s.llm.calls[0].messages.at(-1), { role: 'user', content: FALA });
  assert.ok(s.telegram.sent[1].replyMarkup, 'a escrita continua pedindo Confirmar');
  assert.equal(s.fetch.writes().length, 0);
});

test('audio (arquivo de música) usa a extensão do arquivo na transcrição', async () => {
  const s = setupAudio({ arquivo: { file_path: 'music/file_2.m4a', file_size: 4096 } });
  await s.bot.handleUpdate(vozUpdate(RAFAELA, {}, 'audio'));
  assert.equal(s.transcricoes[0].init.body.get('file').name, 'audio.m4a');
  assert.equal(s.llm.calls.length, 1);
});

test('voz longa ou grande demais é recusada sem baixar nada', async () => {
  for (const [midia, aviso] of [
    [{ duration: 181 }, AVISO_LONGO],
    [{ duration: undefined }, AVISO_LONGO],
    [{ file_size: MAX_BYTES + 1 }, AVISO_GRANDE],
  ]) {
    const s = setupAudio();
    await s.bot.handleUpdate(vozUpdate(RAFAELA, midia));
    assert.deepEqual(s.telegram.sent.map((m) => m.text), [aviso]);
    assert.equal(s.telegram.getFiles.length, 0);
    assert.equal(s.telegram.downloads.length, 0);
    assert.equal(s.transcricoes.length, 0);
    assert.equal(s.llm.calls.length, 0);
  }
});

test('voz sem file_size na mensagem: o tamanho de getFile é conferido antes do download', async () => {
  const s = setupAudio({ arquivo: { file_path: 'voice/x.oga', file_size: MAX_BYTES + 1 } });
  await s.bot.handleUpdate(vozUpdate(RAFAELA, { file_size: undefined }));
  assert.deepEqual(s.telegram.sent.map((m) => m.text), [AVISO_GRANDE]);
  assert.equal(s.telegram.downloads.length, 0);
});

test('falha ou transcrição vazia pede para digitar, sem chamar o agente', async () => {
  for (const resposta of [
    () => jsonResponse(500, { error: { message: 'boom' } }),
    () => jsonResponse(200, { text: '   ' }),
    () => {
      throw new TypeError('fetch failed');
    },
  ]) {
    const s = setupAudio({ resposta });
    await s.bot.handleUpdate(vozUpdate(RAFAELA));
    assert.deepEqual(s.telegram.sent.map((m) => m.text), [AVISO_DIGITE]);
    assert.equal(s.llm.calls.length, 0);
  }
});

test('falha no download do Telegram pede para digitar', async () => {
  const s = setupAudio();
  s.telegram.downloadFile = async () => {
    throw new Error('rede');
  };
  await s.bot.handleUpdate(vozUpdate(RAFAELA));
  assert.deepEqual(s.telegram.sent.map((m) => m.text), [AVISO_DIGITE]);
  assert.equal(s.transcricoes.length, 0);
});

test('voz de quem está fora da allowlist é ignorada antes de qualquer download', async () => {
  const s = setupAudio();
  await s.bot.handleUpdate(vozUpdate(INTRUSO));
  assert.equal(s.telegram.getFiles.length, 0);
  assert.equal(s.telegram.downloads.length, 0);
  assert.equal(s.transcricoes.length, 0);
  assert.equal(s.telegram.sent.length, 0);
});

test('foto, documento e figurinha: aviso de só texto e áudio; álbum avisa uma vez só', async () => {
  const s = setupAudio();
  const msg = (extra, id) => ({ update_id: id, message: { message_id: id, from: { id: RAFAELA }, chat: { id: RAFAELA }, ...extra } });
  await s.bot.handleUpdate(msg({ photo: [{ file_id: 'P' }], caption: 'Fulana pagou 180' }, 1));
  await s.bot.handleUpdate(msg({ document: { file_id: 'D' } }, 2));
  await s.bot.handleUpdate(msg({ sticker: { file_id: 'S' } }, 3));
  for (const id of [4, 5, 6]) await s.bot.handleUpdate(msg({ photo: [{ file_id: `A${id}` }], media_group_id: 'album1' }, id));

  assert.equal(s.telegram.sent.length, 4);
  for (const m of s.telegram.sent) assert.match(m.text, /Só entendo texto e áudio.*digite os valores/);
  assert.equal(s.telegram.getFiles.length, 0);
  assert.equal(s.llm.calls.length, 0);
});

test('log da voz: só metadados, nunca o texto transcrito', async () => {
  const linhas = [];
  const log = Object.fromEntries(['info', 'warn', 'error'].map((n) => [n, (m, c) => linhas.push(`${m} ${JSON.stringify(c)}`)]));
  const telegram = { getFile: async () => ({ file_path: 'voice/a.oga' }), downloadFile: async () => new Uint8Array(1234) };
  const transcrever = createVoiceHandler({ telegram, transcriber: { transcribe: async () => FALA }, log });
  const r = await transcrever({ chat: { id: 1 }, from: { id: 1 }, voice: { file_id: 'F', duration: 9 } });
  assert.deepEqual(r, { ok: true, texto: FALA });
  assert.equal(linhas.length, 1);
  assert.match(linhas[0], /"duracao":9.*"bytes":1234.*"ms":\d+.*"resultado":"ok"/);
  assert.ok(!linhas[0].includes('Fulana'));
});

// ---------- cliente Telegram: getFile e download com limite ----------

test('telegram: getFile e download usam o token; download recusa o que passa do limite', async () => {
  const chamadas = [];
  const corpos = {
    'voice/ok.oga': () => new Response(new Uint8Array([1, 2, 3])),
    'voice/grande.oga': () => new Response(new Uint8Array(10), { headers: { 'content-length': '10' } }),
    'voice/stream.oga': () =>
      new Response(
        new ReadableStream({
          pull(c) {
            c.enqueue(new Uint8Array(4));
          },
        }),
      ),
  };
  const fetch = async (url, init = {}) => {
    chamadas.push({ url, body: init.body });
    if (url.endsWith('/getFile')) return jsonResponse(200, { ok: true, result: { file_id: 'F', file_path: 'voice/ok.oga' } });
    return corpos[url.split('/file/botTOK/')[1]]();
  };
  const tg = createTelegramClient({ token: 'TOK', fetch, baseUrl: 'https://tg.test' });

  assert.equal((await tg.getFile('F')).file_path, 'voice/ok.oga');
  assert.deepEqual(chamadas[0], { url: 'https://tg.test/botTOK/getFile', body: JSON.stringify({ file_id: 'F' }) });
  assert.deepEqual([...(await tg.downloadFile('voice/ok.oga', { maxBytes: 5 }))], [1, 2, 3]);
  assert.equal(chamadas[1].url, 'https://tg.test/file/botTOK/voice/ok.oga');
  await assert.rejects(tg.downloadFile('voice/grande.oga', { maxBytes: 5 }), /maior que o limite/);
  await assert.rejects(tg.downloadFile('voice/stream.oga', { maxBytes: 10 }), /maior que o limite/, 'sem content-length, corta no meio');
});
