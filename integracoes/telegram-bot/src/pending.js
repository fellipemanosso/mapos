import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const TTL_PADRAO_MS = 10 * 60_000;

/**
 * Ações de escrita aguardando confirmação. Cada uma tem id aleatório (128 bits), é presa a
 * chat+usuário, expira e só pode ser consumida uma vez. `take` marca como usada de forma
 * síncrona, então dois toques simultâneos nunca executam duas vezes.
 *
 * Com `file`, o estado é gravado em disco (escrita atômica, modo 0600) a cada criação, uso e limpeza,
 * e relido ao iniciar: um reinício do bot não derruba os botões de confirmação ainda válidos. A marca
 * `usada` é gravada ANTES de a ação ser executada, então uma queda no meio nunca permite repetir.
 */
export function createPendingStore({
  now = Date.now,
  ttlMs = TTL_PADRAO_MS,
  newId = () => randomBytes(16).toString('base64url'),
  file,
  onError = () => {},
} = {}) {
  const acoes = new Map();

  function salvar() {
    if (!file) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify([...acoes.values()]), { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, file);
    } catch (e) {
      onError(e);
    }
  }

  if (file) {
    try {
      for (const a of JSON.parse(readFileSync(file, 'utf8'))) {
        if (a && typeof a.id === 'string' && typeof a.expiraEm === 'number') acoes.set(a.id, a);
      }
    } catch (e) {
      if (e.code !== 'ENOENT') onError(e);
    }
  }

  function limpar() {
    const agora = now();
    // mantém por mais um TTL para responder "expirada"/"já usada" em vez de "não encontrada"
    let removeu = false;
    for (const [id, a] of acoes) {
      if (agora > a.expiraEm + ttlMs) {
        acoes.delete(id);
        removeu = true;
      }
    }
    if (removeu) salvar();
  }

  return {
    ttlMs,

    create({ chatId, userId, kind, payload }) {
      limpar();
      const id = newId();
      acoes.set(id, { id, chatId: String(chatId), userId: String(userId), kind, payload, expiraEm: now() + ttlMs, usada: false });
      salvar();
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
      salvar();
      return { status: 'ok', action: { id: a.id, kind: a.kind, payload: a.payload, chatId: a.chatId, userId: a.userId } };
    },
  };
}
