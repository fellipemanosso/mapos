import { isoToBR, todayISO } from './dates.js';
import { centsToApi, formatCents } from './money.js';
import { ApiError } from './mapos.js';

const INCERTO = 'Não recebi resposta do Map-OS; não sei se foi registrado. Confira no sistema antes de repetir.';

/** Executa ações confirmadas. Cada escrita é tentada UMA vez; nunca há retry silencioso. */
export function createActions({ mapos, now = Date.now, timeZone = 'America/Sao_Paulo' }) {
  async function criarOs(p) {
    const hoje = isoToBR(todayISO(now(), timeZone));
    let os;
    try {
      const body = {
        clientes_id: p.clienteId,
        usuarios_id: await mapos.getTecnicoId(),
        dataInicial: hoje,
        dataFinal: hoje,
        status: 'Aberto',
        descricaoProduto: p.descricao,
      };
      if (p.defeito) body.defeito = p.defeito;
      if (p.observacoes) body.observacoes = p.observacoes;
      os = await mapos.criarOs(body);
    } catch (e) {
      if (e instanceof ApiError && e.kind === 'network') return { text: `⚠️ Ao criar a OS: ${INCERTO}` };
      const motivo = e instanceof ApiError ? e.message : 'erro inesperado';
      return { text: `❌ Não consegui criar a OS: ${motivo}\nNada foi registrado.` };
    }

    const idOs = os.idOs ?? os.id;
    if (!idOs) return { text: '⚠️ O Map-OS respondeu sem o número da OS. Confira no sistema antes de repetir.' };

    const ok = [];
    const falhas = [];
    for (const item of p.itens) {
      try {
        await mapos.adicionarServicoOs(idOs, {
          idServico: item.servicoId,
          quantidade: item.quantidade,
          preco: centsToApi(item.precoCents),
        });
        ok.push(item);
      } catch (e) {
        const motivo = e instanceof ApiError ? (e.kind === 'network' ? INCERTO : e.message) : 'erro inesperado';
        falhas.push({ item, motivo });
      }
    }

    const descItem = (i) => `${i.nome} (${i.quantidade} × ${formatCents(i.precoCents)})`;
    const totalOk = ok.reduce((t, i) => t + i.quantidade * i.precoCents, 0);

    if (falhas.length === 0) {
      return { text: `✅ OS #${idOs} criada para ${p.clienteNome}. Total: ${formatCents(totalOk)}.` };
    }
    const linhas = [`⚠️ OS #${idOs} criada para ${p.clienteNome}, mas nem todos os serviços foram adicionados.`];
    if (ok.length) linhas.push('Adicionados:', ...ok.map((i) => `- ${descItem(i)}`));
    linhas.push('Falharam:', ...falhas.map((f) => `- ${descItem(f.item)}: ${f.motivo}`));
    linhas.push(`Total dos serviços adicionados: ${formatCents(totalOk)}.`);
    linhas.push('Não tentei de novo. Ajuste a OS #' + idOs + ' pelo Map-OS.');
    return { text: linhas.join('\n') };
  }

  async function baixar(p) {
    try {
      const r = await mapos.baixarLancamento(p.lancamentoId, {
        forma_pgto: p.forma,
        data_pagamento: p.dataPagamento,
        valor: p.valor,
      });
      const data = r.data_pagamento ?? p.dataPagamento;
      return {
        text: `✅ Baixa registrada: ${p.descricao}${p.cliente ? ` (${p.cliente})` : ''} — ${formatCents(p.valorCents)} em ${r.forma_pgto ?? p.forma}, pago em ${isoToBR(data)}.`,
      };
    } catch (e) {
      if (e instanceof ApiError && e.kind === 'network') return { text: `⚠️ Ao dar baixa: ${INCERTO}` };
      const motivo = e instanceof ApiError ? e.message : 'erro inesperado';
      return { text: `❌ Não foi possível dar baixa: ${motivo}` };
    }
  }

  return {
    async run(action) {
      if (action.kind === 'criar_os') return criarOs(action.payload);
      if (action.kind === 'baixar_lancamento') return baixar(action.payload);
      throw new Error(`tipo de ação desconhecido: ${action.kind}`);
    },
  };
}
