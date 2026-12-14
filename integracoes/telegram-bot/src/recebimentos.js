import { createHash } from 'node:crypto';
import { isoToBR } from './dates.js';
import { formatCents } from './money.js';

const verdadeiro = (v) => v === true || v === 1 || v === '1' || v === 'true';

function centavos(valor) {
  const n = Number(valor);
  return valor === null || valor === undefined || valor === '' || !Number.isFinite(n) ? null : Math.round(n * 100);
}

/**
 * Normaliza `result` de GET/POST /os/{id}/recebimentos. Dinheiro em centavos; null quando
 * a resposta não traz total/recebido/saldo utilizáveis.
 */
export function lerRecebimentos(r) {
  if (!r || typeof r !== 'object') return null;
  const totalCents = centavos(r.total);
  const recebidoCents = centavos(r.recebido);
  const saldoCents = centavos(r.saldo);
  if (totalCents === null || recebidoCents === null || saldoCents === null) return null;
  return {
    osId: r.os_id ?? null,
    cliente: r.cliente ?? '',
    statusOs: r.status_os ?? '',
    totalCents,
    recebidoCents,
    saldoCents,
    legado: verdadeiro(r.legado),
    podeReceber: verdadeiro(r.pode_receber),
    historico: Array.isArray(r.historico) ? r.historico : [],
  };
}

export function formatarHistorico(historico) {
  return historico.map((h) => ({
    id: h.id,
    tipo: h.tipo,
    valor: centavos(h.valor) === null ? h.valor : formatCents(centavos(h.valor)),
    data: isoToBR(h.data),
    forma: h.forma,
    estornado: verdadeiro(h.estornado),
  }));
}

/** Item do histórico com esse id de lançamento, com valor em centavos; null se não estiver lá. */
export function lerPagamento(historico, lancamentoId) {
  const h = historico.find((x) => Number(x?.id) === lancamentoId);
  if (!h) return null;
  return {
    id: lancamentoId,
    tipo: h.tipo ?? '',
    valorCents: centavos(h.valor),
    data: typeof h.data === 'string' ? h.data.slice(0, 10) : '',
    forma: h.forma || '—',
    estornado: verdadeiro(h.estornado),
  };
}

/**
 * Chave de idempotência enviada à API: 32 hex minúsculos. O id da ação pendente (128 bits em
 * base64url) vira hex por derivação determinística, então a mesma ação sempre gera a mesma chave.
 */
export function chaveIdempotencia(actionId) {
  const id = String(actionId);
  if (/^[0-9a-f]{32}$/.test(id)) return id;
  return createHash('sha256').update(id).digest('hex').slice(0, 32);
}
