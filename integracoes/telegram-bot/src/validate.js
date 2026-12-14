import { diffDays, isRealISODate } from './dates.js';

/** Erro de entrada do modelo/usuário: volta para o modelo como resultado da ferramenta (não é falha do sistema). */
export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}

export const FORMAS_PGTO = [
  'Dinheiro',
  'Pix',
  'Boleto',
  'Cartão de Crédito',
  'Cartão de Débito',
  'Cheque',
  'Cheque Pré-datado',
  'Depósito',
  'Transferência DOC',
  'Transferência TED',
  'Promissória',
];

// Formas aceitas pelo endpoint de recebimentos de atendimento.
export const FORMAS_RECEBIMENTO = ['Pix', 'Dinheiro', 'Cartão de Crédito', 'Cartão de Débito'];

export const MAX_PRECO = 1_000_000;
export const MAX_QUANTIDADE = 1000;
export const MAX_SERVICOS = 20;
export const MAX_DIAS_RETROATIVO = 366;

export const semAcento = (s) =>
  String(s)
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

const FORMAS_POR_CHAVE = new Map([
  ...FORMAS_PGTO.map((f) => [semAcento(f), f]),
  ['ted', 'Transferência TED'],
  ['doc', 'Transferência DOC'],
  ['credito', 'Cartão de Crédito'],
  ['debito', 'Cartão de Débito'],
  ['cartao credito', 'Cartão de Crédito'],
  ['cartao debito', 'Cartão de Débito'],
]);

export function normalizarFormaPgto(valor) {
  const forma = typeof valor === 'string' ? FORMAS_POR_CHAVE.get(semAcento(valor)) : undefined;
  if (!forma) {
    throw new ValidationError(
      `Forma de pagamento inválida ou ambígua. Opções válidas: ${FORMAS_PGTO.join(', ')}. Pergunte ao usuário.`,
    );
  }
  return forma;
}

export function normalizarFormaRecebimento(valor) {
  const forma = typeof valor === 'string' ? FORMAS_POR_CHAVE.get(semAcento(valor)) : undefined;
  if (!forma || !FORMAS_RECEBIMENTO.includes(forma)) {
    throw new ValidationError(
      `Forma de pagamento inválida ou ambígua para recebimento. Opções válidas: ${FORMAS_RECEBIMENTO.join(', ')}. Pergunte ao usuário.`,
    );
  }
  return forma;
}

/** Data opcional YYYY-MM-DD (real). Retorna '' quando ausente. */
export function parseDataISO(valor, nome) {
  if (valor === undefined || valor === null || valor === '') return '';
  if (typeof valor !== 'string' || !isRealISODate(valor.trim())) {
    throw new ValidationError(`${nome} inválida: use o formato YYYY-MM-DD.`);
  }
  return valor.trim();
}

/** Horário "9:00", "09h30" ou "14:05" → "HH:MM"; vazio → ''. */
export function parseHorario(valor, nome) {
  if (valor === undefined || valor === null || valor === '') return '';
  const m = typeof valor === 'string' ? /^([01]?\d|2[0-3])\s*[:hH]\s*([0-5]\d)?$/.exec(valor.trim()) : null;
  if (!m) throw new ValidationError(`${nome} inválido: use HH:MM (ex.: 09:00).`);
  return `${m[1].padStart(2, '0')}:${m[2] ?? '00'}`;
}

export function parseId(valor, nome) {
  const n = typeof valor === 'string' && /^\d+$/.test(valor.trim()) ? Number(valor.trim()) : valor;
  if (!Number.isInteger(n) || n < 1 || n > 2_147_483_647) {
    throw new ValidationError(`${nome} inválido: deve ser um número inteiro positivo obtido de uma busca.`);
  }
  return n;
}

export function parseTexto(valor, nome, { max, obrigatorio = false } = {}) {
  if (valor === undefined || valor === null || valor === '') {
    if (obrigatorio) throw new ValidationError(`${nome} é obrigatório.`);
    return '';
  }
  if (typeof valor !== 'string') throw new ValidationError(`${nome} deve ser texto.`);
  const t = valor.trim();
  if (obrigatorio && !t) throw new ValidationError(`${nome} é obrigatório.`);
  if (t.length > max) throw new ValidationError(`${nome} muito longo (máximo ${max} caracteres).`);
  return t;
}

/** Preço informado → centavos. Aceita número ou texto ("300", "300,50", "R$ 1.250,00"). */
export function parsePreco(valor) {
  let n;
  if (typeof valor === 'number') n = valor;
  else if (typeof valor === 'string') {
    let s = valor.replace(/R\$\s*/i, '').trim();
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    n = Number(s);
  } else {
    throw new ValidationError('preco inválido.');
  }
  if (!Number.isFinite(n) || n <= 0 || n > MAX_PRECO) {
    throw new ValidationError(`preco inválido: deve ser maior que zero e no máximo R$ ${MAX_PRECO}.`);
  }
  return Math.round(n * 100);
}

export function parseQuantidade(valor) {
  if (valor === undefined || valor === null) return 1;
  const n = typeof valor === 'string' && /^\d+$/.test(valor.trim()) ? Number(valor.trim()) : valor;
  if (!Number.isInteger(n) || n < 1 || n > MAX_QUANTIDADE) {
    throw new ValidationError(`quantidade inválida: deve ser um inteiro entre 1 e ${MAX_QUANTIDADE}.`);
  }
  return n;
}

/** Data de pagamento opcional (YYYY-MM-DD, real, não futura, não muito antiga). */
export function parseDataPagamento(valor, hojeISO) {
  if (valor === undefined || valor === null || valor === '') return hojeISO;
  if (typeof valor !== 'string' || !isRealISODate(valor.trim())) {
    throw new ValidationError('data_pagamento inválida: use o formato YYYY-MM-DD.');
  }
  const data = valor.trim();
  const dif = diffDays(hojeISO, data);
  if (dif < 0) throw new ValidationError('A data do pagamento não pode ser futura.');
  if (dif > MAX_DIAS_RETROATIVO) throw new ValidationError('A data do pagamento é antiga demais; confirme com o usuário.');
  return data;
}
