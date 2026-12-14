import { randomBytes } from 'node:crypto';

export const TTL_PADRAO_MS = 10 * 60_000;

/**
 * Ações de escrita aguardando confirmação. Cada uma tem id aleatório (128 bits), é presa a
 * chat+usuário, expira e só pode ser consumida uma vez. `take` marca como usada de forma
 * síncrona, então dois toques simultâneos nunca executam duas vezes.
 */
export function createPendingStore({
  now = Date.now,
  ttlMs = TTL_PADRAO_MS,
  newId = () => randomBytes(16).toString('base64url'),
} = {}) {
  const acoes = new Map();

  function limpar() {
    const agora = now();
    // mantém por mais um TTL para responder "expirada"/"já usada" em vez de "não encontrada"
    for (const [id, a] of acoes) if (agora > a.expiraEm + ttlMs) acoes.delete(id);
  }

  return {
    ttlMs,

    create({ chatId, userId, kind, payload }) {
      limpar();
      const id = newId();
      acoes.set(id, { id, chatId: String(chatId), userId: String(userId), kind, payload, expiraEm: now() + ttlMs, usada: false });
      return id;
    },

    /** Resultado: ok | not_found | foreign | used | expired. Só `ok` consome a ação. */
    take(id, { chatId, userId }) {
      const a = acoes.get(id);
      if (!a) return { status: 'not_found' };
      if (a.chatId !== String(chatId) || a.userId !== String(userId)) return { status: 'foreign' };
      if (a.usada) return { status: 'used' };
      if (now() >= a.expiraEm) return { status: 'expired' };
      a.usada = true;
      return { status: 'ok', action: { id: a.id, kind: a.kind, payload: a.payload, chatId: a.chatId, userId: a.userId } };
    },
  };
}
