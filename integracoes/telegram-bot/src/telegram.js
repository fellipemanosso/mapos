export class TelegramError extends Error {
  constructor(message, { status = 0, cause } = {}) {
    super(message, { cause });
    this.name = 'TelegramError';
    this.status = status;
  }
}

const LIMITE_MENSAGEM = 4000; // Telegram aceita 4096; folga para segurança

export function dividirTexto(texto, limite = LIMITE_MENSAGEM) {
  if (texto.length <= limite) return [texto];
  const partes = [];
  let resto = texto;
  while (resto.length > limite) {
    let corte = resto.lastIndexOf('\n', limite);
    if (corte < limite / 2) corte = limite;
    partes.push(resto.slice(0, corte));
    resto = resto.slice(corte).replace(/^\n/, '');
  }
  if (resto) partes.push(resto);
  return partes;
}

export function createTelegramClient({ token, fetch: fetchFn = globalThis.fetch, baseUrl = 'https://api.telegram.org' }) {
  async function call(method, params, { signal, timeoutMs = 15_000 } = {}) {
    const sinais = [AbortSignal.timeout(timeoutMs)];
    if (signal) sinais.push(signal);
    let res;
    try {
      res = await fetchFn(`${baseUrl}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params ?? {}),
        signal: AbortSignal.any(sinais),
      });
    } catch (e) {
      throw new TelegramError(`falha de rede no Telegram (${method})`, { cause: e });
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      throw new TelegramError(data?.description ?? `HTTP ${res.status} (${method})`, { status: res.status });
    }
    return data.result;
  }

  return {
    getUpdates: ({ offset, timeout = 30, signal } = {}) =>
      call(
        'getUpdates',
        { offset, timeout, allowed_updates: ['message', 'callback_query'] },
        { signal, timeoutMs: (timeout + 10) * 1000 },
      ),

    async sendMessage(chatId, text, { replyMarkup } = {}) {
      const partes = dividirTexto(text);
      let ultimo;
      for (let i = 0; i < partes.length; i++) {
        ultimo = await call('sendMessage', {
          chat_id: chatId,
          text: partes[i],
          ...(replyMarkup && i === partes.length - 1 ? { reply_markup: replyMarkup } : {}),
        });
      }
      return ultimo;
    },

    answerCallbackQuery: (callbackQueryId, text) =>
      call('answerCallbackQuery', { callback_query_id: callbackQueryId, ...(text ? { text } : {}) }),

    editMessageText: (chatId, messageId, text, { replyMarkup } = {}) =>
      call('editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }),

    getFile: (fileId) => call('getFile', { file_id: fileId }),

    /** Baixa um arquivo de getFile; recusa (sem ler tudo) o que passar de `maxBytes`. */
    async downloadFile(filePath, { maxBytes = Infinity, timeoutMs = 30_000 } = {}) {
      let res;
      try {
        res = await fetchFn(`${baseUrl}/file/bot${token}/${filePath}`, { signal: AbortSignal.timeout(timeoutMs) });
      } catch (e) {
        throw new TelegramError('falha de rede no Telegram (download)', { cause: e });
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new TelegramError(`HTTP ${res.status} (download)`, { status: res.status });
      }
      if (Number(res.headers.get('content-length')) > maxBytes) {
        await res.body?.cancel();
        throw new TelegramError('arquivo maior que o limite (download)');
      }
      const partes = [];
      let total = 0;
      for await (const parte of res.body ?? []) {
        total += parte.byteLength;
        // Sair do for-await cancela o restante do download.
        if (total > maxBytes) throw new TelegramError('arquivo maior que o limite (download)');
        partes.push(parte);
      }
      return Buffer.concat(partes, total);
    },
  };
}
