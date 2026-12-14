// Mensagens de voz/áudio: limites, download pelo Telegram e transcrição (API compatível com OpenAI).
// Nunca logar a transcrição: só metadados (duração, bytes, ms, resultado).
import { describeError, silentLogger } from './log.js';

export const MAX_DURACAO_S = 180;
export const MAX_BYTES = 10 * 1024 * 1024;

export const AVISO_DIGITE = 'Não consegui entender o áudio. Pode digitar, por favor?';
export const AVISO_LONGO = `O áudio passa de ${MAX_DURACAO_S / 60} minutos. Mande um áudio mais curto ou digite, por favor.`;
export const AVISO_GRANDE = `O arquivo passa de ${MAX_BYTES / 1024 / 1024} MB. Mande um áudio mais curto ou digite, por favor.`;

export class TranscricaoError extends Error {
  constructor(message, { status = 0 } = {}) {
    super(message);
    this.name = 'TranscricaoError';
    this.status = status;
  }
}

export function createTranscriber({ baseUrl, apiKey, model, fetch: fetchFn = globalThis.fetch, timeoutMs = 60_000 }) {
  return {
    /** Transcreve os bytes do áudio; o nome do arquivo indica o formato à API. */
    async transcribe(bytes, { filename }) {
      const form = new FormData();
      form.append('file', new Blob([bytes]), filename);
      form.append('model', model);
      form.append('language', 'pt');
      form.append('response_format', 'json');
      let res;
      try {
        res = await fetchFn(`${baseUrl}/audio/transcriptions`, {
          method: 'POST',
          headers: { authorization: `Bearer ${apiKey}` },
          body: form,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        throw new TranscricaoError(`falha de rede na transcrição (${e?.name ?? 'erro'})`);
      }
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new TranscricaoError(`transcrição respondeu HTTP ${res.status}: ${data?.error?.message ?? 'sem detalhe'}`, {
          status: res.status,
        });
      }
      if (typeof data?.text !== 'string') throw new TranscricaoError('resposta da transcrição sem texto');
      return data.text.trim();
    },
  };
}

// Formatos aceitos pela API de transcrição; a voz do Telegram vem como .oga (Ogg/Opus).
const EXTENSOES = new Set(['flac', 'mp3', 'mp4', 'mpeg', 'mpga', 'm4a', 'ogg', 'wav', 'webm']);
const APELIDOS = { oga: 'ogg', opus: 'ogg', m4b: 'm4a' };

function nomeDoArquivo(filePath) {
  const ext = /\.([a-z0-9]+)$/i.exec(filePath)?.[1]?.toLowerCase() ?? '';
  return `audio.${EXTENSOES.has(ext) ? ext : (APELIDOS[ext] ?? 'ogg')}`;
}

/**
 * Transforma uma mensagem de voz/áudio em texto, sem baixar nada que passe dos limites.
 * Devolve { ok: true, texto } ou { ok: false, resposta } (aviso curto para a usuária).
 */
export function createVoiceHandler({ telegram, transcriber, log = silentLogger, clock = Date.now }) {
  return async function transcrever(msg) {
    const tipo = msg.voice ? 'voice' : 'audio';
    const midia = msg.voice ?? msg.audio;
    const meta = { chatId: msg.chat.id, userId: msg.from.id, tipo, duracao: midia.duration, bytes: midia.file_size };
    const recusar = (motivo, resposta) => {
      log.info('áudio recusado', { ...meta, motivo });
      return { ok: false, resposta };
    };

    if (!(midia.duration <= MAX_DURACAO_S)) return recusar('duracao', AVISO_LONGO);
    if (midia.file_size > MAX_BYTES) return recusar('tamanho', AVISO_GRANDE);

    const inicio = clock();
    try {
      const arquivo = await telegram.getFile(midia.file_id);
      if (arquivo.file_size > MAX_BYTES) return recusar('tamanho', AVISO_GRANDE);
      if (!arquivo.file_path) throw new TranscricaoError('getFile sem file_path');
      const bytes = await telegram.downloadFile(arquivo.file_path, { maxBytes: MAX_BYTES });
      meta.bytes = bytes.byteLength;
      const texto = await transcriber.transcribe(bytes, { filename: nomeDoArquivo(arquivo.file_path) });
      if (!texto) throw new TranscricaoError('transcrição vazia');
      log.info('áudio transcrito', { ...meta, ms: clock() - inicio, resultado: 'ok' });
      return { ok: true, texto };
    } catch (e) {
      log.warn('áudio não transcrito', { ...meta, ms: clock() - inicio, resultado: 'erro', erro: describeError(e) });
      return { ok: false, resposta: AVISO_DIGITE };
    }
  };
}
