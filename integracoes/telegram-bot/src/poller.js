import { monitorMudo } from './alertas.js';
import { describeError } from './log.js';
import { sleep as sleepPadrao } from './util.js';

const BACKOFF_INICIAL_MS = 1000;
const BACKOFF_MAX_MS = 30_000;

/**
 * Long polling com backoff exponencial em erro; offset só em memória. Termina quando o signal é abortado.
 * Token revogado/inválido (401/404) é falha fatal para o monitor (que, para o Telegram, só registra em log).
 */
export async function runPolling({ telegram, onUpdate, log, signal, sleep = sleepPadrao, timeout = 30, monitor = monitorMudo }) {
  let offset;
  let backoff = BACKOFF_INICIAL_MS;
  while (!signal.aborted) {
    try {
      const updates = await telegram.getUpdates({ offset, timeout, signal });
      backoff = BACKOFF_INICIAL_MS;
      monitor.ok();
      for (const u of updates) {
        offset = u.update_id + 1;
        onUpdate(u);
      }
    } catch (e) {
      if (signal.aborted) break;
      monitor.falha(describeError(e), { fatal: e?.status === 401 || e?.status === 404 });
      log.warn(`falha no getUpdates; nova tentativa em ${backoff / 1000}s`, { erro: describeError(e) });
      await sleep(backoff, signal);
      backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
    }
  }
}
