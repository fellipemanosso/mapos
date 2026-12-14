import { describeError, silentLogger } from './log.js';

export const LIMITE_FALHAS_PADRAO = 3;
export const JANELA_ALERTA_PADRAO_MS = 60 * 60_000;

const ROTULOS = { llm: 'assistente de IA (LLM)', mapos: 'Map-OS', telegram: 'Telegram' };
/** Se o Telegram é a parte que falha, não há como avisar por ele: só log. */
const SO_LOG = new Set(['telegram']);

/** Monitor que não faz nada (padrão dos clientes quando não há alertas). */
export const monitorMudo = { ok() {}, falha() {} };

/**
 * Alerta de falha para os administradores. Cada tipo (llm, mapos, telegram) conta falhas seguidas; ao
 * atingir `limite` (ou numa falha fatal, ex.: credencial recusada) envia UM aviso com o tipo e um motivo
 * curto (nunca dados de clientes), no máximo um por tipo a cada `janelaMs`. Quando volta a funcionar
 * depois de um aviso, manda a mensagem de recuperação. Telegram com falha: só log.
 */
export function createAlerts({
  telegram,
  adminIds = [],
  log = silentLogger,
  now = Date.now,
  limite = LIMITE_FALHAS_PADRAO,
  janelaMs = JANELA_ALERTA_PADRAO_MS,
}) {
  const destinos = [...adminIds];
  const estados = new Map();
  const estado = (tipo) => {
    if (!estados.has(tipo)) estados.set(tipo, { falhas: 0, alertado: false, ultimoAviso: -Infinity });
    return estados.get(tipo);
  };

  async function avisar(tipo, texto) {
    if (SO_LOG.has(tipo)) return;
    for (const id of destinos) {
      try {
        await telegram.sendMessage(id, texto);
      } catch (e) {
        log.warn('falha ao enviar alerta aos administradores', { tipo, userId: id, erro: describeError(e) });
      }
    }
  }

  function falha(tipo, motivo, { fatal = false } = {}) {
    const s = estado(tipo);
    s.falhas += 1;
    if (s.alertado || (!fatal && s.falhas < limite)) return undefined;
    if (!SO_LOG.has(tipo) && now() - s.ultimoAviso < janelaMs) {
      log.warn('alerta suprimido (aviso recente do mesmo tipo)', { tipo, motivo, falhas: s.falhas });
      return undefined;
    }
    s.alertado = true;
    s.ultimoAviso = now();
    log.error('ALERTA: o bot não está conseguindo funcionar', { tipo, motivo, falhas: s.falhas, fatal });
    return avisar(tipo, `⚠️ Bot com problema: ${ROTULOS[tipo] ?? tipo}.\nMotivo: ${motivo}.\nAviso de novo quando voltar a funcionar.`);
  }

  function ok(tipo) {
    const s = estado(tipo);
    s.falhas = 0;
    if (!s.alertado) return undefined;
    s.alertado = false;
    log.info('recuperado após alerta', { tipo });
    return avisar(tipo, `✅ Bot: ${ROTULOS[tipo] ?? tipo} voltou a funcionar.`);
  }

  return {
    falha,
    ok,
    /** Monitor de um tipo para os clientes (mapos, llm, poller). Nunca lança nem bloqueia quem chama. */
    monitor(tipo) {
      return {
        ok: () => void ok(tipo),
        falha: (motivo, opcoes) => void falha(tipo, motivo, opcoes),
      };
    },
  };
}
