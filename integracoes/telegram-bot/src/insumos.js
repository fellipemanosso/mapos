function centavos(valor) {
  const n = Number(valor);
  return valor === null || valor === undefined || valor === '' || !Number.isFinite(n) ? null : Math.round(n * 100);
}

/** "4.000" -> "4"; "1.500" -> "1,5" (quantidade da API em decimal com ponto). */
function quantidadeBR(valor) {
  const n = Number(valor);
  if (!Number.isFinite(n)) return String(valor ?? '');
  return String(Math.round(n * 1000) / 1000).replace('.', ',');
}

/**
 * Normaliza `result` de GET/POST /os/{id}/insumos-padrao. Custos em centavos; null quando a
 * resposta não traz custo_total e as listas.
 */
export function lerInsumos(r) {
  if (!r || typeof r !== 'object' || !Array.isArray(r.consumidos) || !Array.isArray(r.servicos)) return null;
  const custoCents = centavos(r.custo_total);
  if (custoCents === null) return null;
  const nomes = (situacao) => r.servicos.filter((s) => s?.situacao === situacao).map((s) => String(s.servico ?? `Serviço #${s.servico_id}`));
  return {
    osId: r.os_id ?? null,
    cliente: r.cliente ?? '',
    custoCents,
    consumidos: r.consumidos.map((c) => ({
      insumo: String(c?.insumo ?? ''),
      quantidade: `${quantidadeBR(c?.quantidade)}${c?.unidade ? ` ${c.unidade}` : ''}`,
      custoCents: centavos(c?.custo) ?? 0,
    })),
    semComposicao: nomes('sem_composicao'),
    jaBaixados: nomes('ja_baixado'),
  };
}

/** "Gaze 4 un, Luva 1 par". */
export function listarInsumos(d) {
  return d.consumidos.map((c) => `${c.insumo} ${c.quantidade}`).join(', ');
}

/** Serviços que não baixam nada e por quê (sem composição, já baixados). */
export function motivosSemBaixa(d) {
  const partes = [];
  if (d.semComposicao.length) partes.push(`sem composição: ${d.semComposicao.join(', ')}`);
  if (d.jaBaixados.length) partes.push(`já baixados antes: ${d.jaBaixados.join(', ')}`);
  return partes.join('; ');
}
