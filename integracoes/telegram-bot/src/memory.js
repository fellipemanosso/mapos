import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const OCIOSO_PADRAO_MS = 6 * 60 * 60_000;

/**
 * Memória curta por chat: últimas N mensagens, zerada após período ocioso.
 *
 * Com `file`, o histórico é gravado em disco (escrita atômica, modo 0600) ao fim de cada turno, a cada
 * aviso anexado e a cada limpeza, e relido ao iniciar: um reinício no meio de uma conversa (ex.: `/novo`)
 * não perde o que já foi respondido. Conversas ociosas além de `idleMs` são descartadas ao ler e gravar.
 * O arquivo contém dados de clientes (nomes, valores, resultados de consultas).
 */
export function createMemory({ now = Date.now, maxMessages = 12, idleMs = OCIOSO_PADRAO_MS, file, onError = () => {} } = {}) {
  const chats = new Map();
  const vivo = (e) => now() - e.ultimo <= idleMs;

  function salvar() {
    if (!file) return;
    try {
      const dados = [];
      for (const [chatId, e] of chats) {
        if (vivo(e) && e.mensagens.length) dados.push({ chatId, ultimo: e.ultimo, mensagens: e.mensagens });
      }
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(dados), { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, file);
    } catch (e) {
      onError(e);
    }
  }

  if (file) {
    try {
      for (const e of JSON.parse(readFileSync(file, 'utf8'))) {
        const valido =
          e &&
          typeof e.chatId === 'string' &&
          typeof e.ultimo === 'number' &&
          Array.isArray(e.mensagens) &&
          e.mensagens.every((m) => m && typeof m.role === 'string');
        if (valido && vivo(e)) chats.set(e.chatId, { mensagens: e.mensagens, ultimo: e.ultimo });
      }
    } catch (e) {
      chats.clear();
      if (e.code !== 'ENOENT') onError(e);
    }
  }

  function get(chatId) {
    const chave = String(chatId);
    let e = chats.get(chave);
    if (!e || !vivo(e)) {
      e = { mensagens: [], ultimo: now() };
      chats.set(chave, e);
    }
    e.ultimo = now();
    return e.mensagens;
  }

  return {
    /** Array mutável do histórico do chat (já zerado se ocioso). Mudanças vão ao disco em `trim`/`append`. */
    get,

    /** Mantém só as últimas mensagens, sempre começando numa mensagem do usuário (sem `tool` órfão), e grava. */
    trim(chatId) {
      const m = chats.get(String(chatId))?.mensagens;
      if (!m) return;
      while (m.length > maxMessages) m.shift();
      while (m.length && m[0].role !== 'user') m.shift();
      salvar();
    },

    /** Anexa uma mensagem fora de um turno do modelo (avisos do sistema) e grava. */
    append(chatId, mensagem) {
      get(chatId).push(mensagem);
      salvar();
    },

    reset(chatId) {
      if (chats.delete(String(chatId))) salvar();
    },
  };
}
