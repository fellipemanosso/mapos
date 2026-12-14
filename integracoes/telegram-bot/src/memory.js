/** Memória curta por chat: últimas N mensagens, zerada após período ocioso. */
export function createMemory({ now = Date.now, maxMessages = 12, idleMs = 30 * 60_000 } = {}) {
  const chats = new Map();

  return {
    /** Array mutável do histórico do chat (já zerado se ocioso). */
    get(chatId) {
      let e = chats.get(chatId);
      if (!e || now() - e.ultimo > idleMs) {
        e = { mensagens: [], ultimo: now() };
        chats.set(chatId, e);
      }
      e.ultimo = now();
      return e.mensagens;
    },

    /** Mantém só as últimas mensagens, sempre começando numa mensagem do usuário (sem `tool` órfão). */
    trim(chatId) {
      const m = chats.get(chatId)?.mensagens;
      if (!m) return;
      while (m.length > maxMessages) m.shift();
      while (m.length && m[0].role !== 'user') m.shift();
    },

    reset(chatId) {
      chats.delete(chatId);
    },
  };
}
