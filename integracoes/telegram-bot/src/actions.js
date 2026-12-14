import { isoToBR, todayISO } from './dates.js';
import { centsToApi, formatCents } from './money.js';
import { lerInsumos, listarInsumos, motivosSemBaixa } from './insumos.js';
import { ApiError } from './mapos.js';
import { chaveIdempotencia, lerPagamento, lerRecebimentos } from './recebimentos.js';

const INCERTO = 'Não recebi resposta do Map-OS; não sei se foi registrado. Confira no sistema antes de repetir.';

/** Executa ações confirmadas. Cada escrita é tentada UMA vez; nunca há retry silencioso. */
export function createActions({ mapos, now = Date.now, timeZone = 'America/Sao_Paulo' }) {
  /** Cadastra o cliente novo. Retorna { id } ou { text } (mensagem final, nada mais deve rodar). */
  async function cadastrarCliente(c) {
    try {
      const r = await mapos.criarCliente(c);
      const id = r.idClientes ?? r.id;
      if (!id) return { text: '⚠️ O Map-OS respondeu sem o número do cliente. Confira no sistema antes de repetir.' };
      return { id };
    } catch (e) {
      if (e instanceof ApiError && (e.kind === 'network' || e.status >= 500)) return { text: `⚠️ Ao cadastrar o cliente: ${INCERTO}` };
      const motivo = e instanceof ApiError ? e.message : 'erro inesperado';
      return { text: `❌ Não consegui cadastrar o cliente: ${motivo}\nNada foi registrado.` };
    }
  }

  /** Reserva o horário da OS. Retorna a linha de resultado (✅ ou ⚠️); nunca lança. */
  async function reservar(osId, dataISO, horario, duracaoMin) {
    const rotulo = `${isoToBR(dataISO)} às ${horario}`;
    try {
      const r = await mapos.reservarAgenda({
        os_id: osId,
        usuarios_id: await mapos.getTecnicoId(),
        inicio: `${dataISO}T${horario}`,
        ...(duracaoMin ? { duracao_min: duracaoMin } : {}),
      });
      const fim = typeof r.fim === 'string' ? r.fim.slice(11, 16) : '';
      return { ok: true, text: `✅ Agendado na agenda: ${rotulo}${fim ? ` até ${fim}` : ''}.` };
    } catch (e) {
      const motivo = e instanceof ApiError ? (e.kind === 'network' || e.status >= 500 ? INCERTO : e.message) : 'erro inesperado';
      return { ok: false, text: `⚠️ Horário ${rotulo} NÃO agendado: ${motivo} Agende a OS #${osId} pela agenda do Map-OS.` };
    }
  }

  /** Baixa os insumos padrão da OS (uma tentativa). Retorna { text, falhou? } com a linha de resultado; nunca lança. */
  async function baixarInsumos(osId) {
    let d;
    try {
      d = lerInsumos(await mapos.baixarInsumosPadrao(osId));
    } catch (e) {
      if (e instanceof ApiError && (e.kind === 'network' || e.status >= 500)) {
        return {
          text: `⚠️ Insumos padrão: não recebi resposta do Map-OS; não sei se foram baixados. Confira na tela de custos da OS #${osId} (pedir de novo não baixa em dobro).`,
        };
      }
      const motivo = e instanceof ApiError ? e.message : 'erro inesperado';
      return { falhou: true, text: `⚠️ Insumos padrão NÃO baixados: ${motivo} Baixe pela tela de custos da OS #${osId}.` };
    }
    if (!d) return { text: `⚠️ O Map-OS não confirmou a baixa dos insumos padrão. Confira na tela de custos da OS #${osId}.` };
    const motivos = motivosSemBaixa(d);
    if (!d.consumidos.length) return { text: `ℹ️ Nenhum insumo padrão a baixar${motivos ? ` (${motivos})` : ''}.` };
    return { text: `✅ Insumos baixados: ${listarInsumos(d)} · custo ${formatCents(d.custoCents)}.${motivos ? ` Não baixado (${motivos}).` : ''}` };
  }

  async function baixarInsumosPadrao(p) {
    const r = await baixarInsumos(p.osId);
    const os = `OS #${p.osId}${p.cliente ? ` (${p.cliente})` : ''}`;
    return { text: `${os}: ${r.falhou ? r.text.replace('⚠️', '❌') : r.text}` };
  }

  async function agendar(p) {
    const r = await reservar(p.osId, p.data, p.horario, p.duracaoMin);
    if (r.ok) return { text: `${r.text.replace('✅ Agendado na agenda', `✅ OS #${p.osId}${p.cliente ? ` (${p.cliente})` : ''} agendada`)}` };
    return { text: r.text.replace('⚠️', '❌') };
  }

  async function criarCliente(p) {
    const r = await cadastrarCliente(p.cliente);
    if (r.text) return r;
    return { text: `✅ Cliente ${p.cliente.nomeCliente} cadastrado (#${r.id}).` };
  }

  async function criarOs(p, actionId) {
    const hoje = p.dataAtendimento ? isoToBR(p.dataAtendimento) : isoToBR(todayISO(now(), timeZone));
    const avisoCliente = [];
    let clienteId = p.clienteId;
    if (p.clienteNovo) {
      const r = await cadastrarCliente(p.clienteNovo);
      if (r.text) return r;
      clienteId = r.id;
      avisoCliente.push(`Cliente ${p.clienteNome} cadastrado (#${clienteId}).`);
    }
    let dependenteId = p.dependenteId ?? null;
    if (p.dependenteNovo) {
      try {
        const d = await mapos.criarDependente(clienteId, p.dependenteNovo);
        dependenteId = d.id ?? null;
        if (!dependenteId) throw new ApiError('O Map-OS respondeu sem o número do dependente.');
        avisoCliente.push(`Cadastrado(a): ${p.dependenteNovo.nome} (dependente de ${p.clienteNome}).`);
      } catch (e) {
        const motivo = e instanceof ApiError ? (e.kind === 'network' || e.status >= 500 ? INCERTO : e.message) : 'erro inesperado';
        return { text: `❌ Não consegui cadastrar ${p.dependenteNovo.nome} como dependente: ${motivo}\n${avisoCliente[0] ?? 'Nada foi registrado.'}\nA OS não foi criada.` };
      }
    }
    let os;
    try {
      const body = {
        clientes_id: clienteId,
        ...(dependenteId ? { dependente_id: dependenteId } : {}),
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
      const cadastrado = avisoCliente.length ? `\n${avisoCliente[0]} Ajuste ou crie a OS pelo Map-OS.` : '';
      if (e instanceof ApiError && e.kind === 'network') return { text: `⚠️ Ao criar a OS: ${INCERTO}${cadastrado}` };
      const motivo = e instanceof ApiError ? e.message : 'erro inesperado';
      return { text: `❌ Não consegui criar a OS: ${motivo}\n${avisoCliente.length ? avisoCliente[0] : 'Nada foi registrado.'}` };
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
      const linhas = [...avisoCliente, `✅ OS #${idOs} criada para ${p.clienteNome}. Total: ${formatCents(totalOk)}.`];
      // Insumos, agenda e recebimentos são registros independentes: a falha de um não impede os outros.
      if (ok.length) linhas.push((await baixarInsumos(idOs)).text);
      if (p.horario) linhas.push((await reservar(idOs, p.dataAtendimento || todayISO(now(), timeZone), p.horario)).text);
      let recebido = 0;
      for (const [i, rec] of (p.recebimentos ?? []).entries()) {
        const rotuloRec = `${formatCents(rec.valorCents)} (${rec.forma}, ${isoToBR(rec.dataPagamento)})`;
        try {
          await mapos.registrarRecebimento(idOs, {
            valor: centsToApi(rec.valorCents),
            forma: rec.forma,
            data: rec.dataPagamento,
            chave: chaveIdempotencia(`${actionId}:${i}`),
          });
          recebido += rec.valorCents;
          linhas.push(`✅ Recebimento registrado: ${rotuloRec}.`);
        } catch (e) {
          const motivo = e instanceof ApiError ? (e.kind === 'network' || e.status >= 500 ? INCERTO : e.message) : 'erro inesperado';
          linhas.push(`⚠️ Recebimento ${rotuloRec} NÃO confirmado: ${motivo}`);
          linhas.push(`Os recebimentos seguintes não foram tentados. Registre em OS #${idOs} pelo Map-OS.`);
          break;
        }
      }
      if (p.recebimentos?.length) linhas.push(`Saldo restante: ${formatCents(totalOk - recebido)}.`);
      return { text: linhas.join('\n') };
    }
    const linhas = [...avisoCliente, `⚠️ OS #${idOs} criada para ${p.clienteNome}, mas nem todos os serviços foram adicionados.`];
    if (ok.length) linhas.push('Adicionados:', ...ok.map((i) => `- ${descItem(i)}`));
    linhas.push('Falharam:', ...falhas.map((f) => `- ${descItem(f.item)}: ${f.motivo}`));
    linhas.push(`Total dos serviços adicionados: ${formatCents(totalOk)}.`);
    linhas.push('Não tentei de novo' + (p.recebimentos?.length ? ' e não registrei os recebimentos' : '') + (p.horario ? ' nem agendei o horário' : '') + '. Ajuste a OS #' + idOs + ' pelo Map-OS.');
    linhas.push(`Os insumos padrão não foram baixados: depois de ajustar, peça "baixar insumos da OS #${idOs}" ou baixe pela tela de custos.`);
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

  async function registrarRecebimento(p, actionId) {
    const rotulo = `${formatCents(p.valorCents)} (${p.forma}, ${isoToBR(p.dataPagamento)}) no atendimento #${p.osId}`;

    // Releitura fresca: só envia se a situação ainda for a que a usuária confirmou.
    let atual;
    try {
      atual = lerRecebimentos(await mapos.getRecebimentos(p.osId));
    } catch (e) {
      const motivo = e instanceof ApiError ? e.message : 'erro inesperado';
      return { text: `❌ Não consegui conferir o atendimento #${p.osId} antes de registrar: ${motivo}\nNada foi registrado.` };
    }
    if (!atual) return { text: `❌ Não consegui conferir os valores do atendimento #${p.osId} no Map-OS. Nada foi registrado.` };
    if (atual.legado || !atual.podeReceber) {
      return { text: `❌ O atendimento #${p.osId} não pode mais receber pagamentos pelo bot. Nada foi registrado.` };
    }
    if (atual.totalCents !== p.totalCents || atual.recebidoCents !== p.recebidoCents || atual.saldoCents !== p.saldoCents) {
      return {
        text: `❌ Os valores do atendimento #${p.osId} mudaram desde a confirmação (agora: total ${formatCents(atual.totalCents)}, recebido ${formatCents(atual.recebidoCents)}, saldo ${formatCents(atual.saldoCents)}). Nada foi registrado; peça de novo.`,
      };
    }

    try {
      const r = await mapos.registrarRecebimento(p.osId, {
        valor: centsToApi(p.valorCents),
        forma: p.forma,
        data: p.dataPagamento,
        chave: chaveIdempotencia(actionId),
      });
      const depois = lerRecebimentos(r);
      const saldoCents = depois ? depois.saldoCents : p.saldoCents - p.valorCents;
      const linhas = [`✅ Recebimento registrado: ${rotulo} de ${p.cliente}.`];
      if (depois) linhas.push(`Total: ${formatCents(depois.totalCents)} · Recebido: ${formatCents(depois.recebidoCents)}`);
      linhas.push(`Saldo restante: ${formatCents(saldoCents)}.`);
      return { text: linhas.join('\n') };
    } catch (e) {
      if (e instanceof ApiError && (e.kind === 'network' || e.status >= 500)) {
        return { text: `⚠️ Ao registrar o recebimento: ${INCERTO}` };
      }
      const motivo = e instanceof ApiError ? e.message : 'erro inesperado';
      return { text: `❌ Não foi possível registrar o recebimento: ${motivo}\nNada foi registrado.` };
    }
  }

  async function estornarRecebimento(p) {
    const rotulo = `${formatCents(p.valorCents)} (${p.forma}, ${isoToBR(p.data)}) do atendimento #${p.osId}`;

    // Releitura fresca: só envia se a situação ainda for a que a usuária confirmou.
    let atual;
    try {
      atual = lerRecebimentos(await mapos.getRecebimentos(p.osId));
    } catch (e) {
      const motivo = e instanceof ApiError ? e.message : 'erro inesperado';
      return { text: `❌ Não consegui conferir o atendimento #${p.osId} antes de estornar: ${motivo}\nNada foi estornado.` };
    }
    if (!atual) return { text: `❌ Não consegui conferir os valores do atendimento #${p.osId} no Map-OS. Nada foi estornado.` };
    const pagamento = lerPagamento(atual.historico, p.lancamentoId);
    if (!pagamento || pagamento.estornado) {
      return { text: `❌ O recebimento ${rotulo} já foi estornado ou não está mais no atendimento. Nada foi estornado.` };
    }
    if (
      pagamento.valorCents !== p.valorCents ||
      atual.totalCents !== p.totalCents ||
      atual.recebidoCents !== p.recebidoCents ||
      atual.saldoCents !== p.saldoCents
    ) {
      return {
        text: `❌ Os valores do atendimento #${p.osId} mudaram desde a confirmação (agora: total ${formatCents(atual.totalCents)}, recebido ${formatCents(atual.recebidoCents)}, saldo ${formatCents(atual.saldoCents)}). Nada foi estornado; peça de novo.`,
      };
    }

    try {
      const depois = lerRecebimentos(await mapos.estornarRecebimento(p.osId, p.lancamentoId));
      const linhas = [`✅ Recebimento estornado: ${rotulo} de ${p.cliente}.`];
      if (depois) {
        linhas.push(`Total: ${formatCents(depois.totalCents)} · Recebido: ${formatCents(depois.recebidoCents)}`);
        linhas.push(`Saldo a receber: ${formatCents(depois.saldoCents)}.`);
      }
      return { text: linhas.join('\n') };
    } catch (e) {
      if (e instanceof ApiError && (e.kind === 'network' || e.status >= 500)) {
        return { text: '⚠️ Ao estornar o recebimento: não recebi resposta do Map-OS; não sei se o estorno foi feito. Confira no sistema antes de repetir.' };
      }
      const motivo = e instanceof ApiError ? e.message : 'erro inesperado';
      return { text: `❌ Não foi possível estornar o recebimento: ${motivo}\nNada foi alterado.` };
    }
  }

  async function adicionarAnotacao(p) {
    try {
      await mapos.adicionarAnotacaoOs(p.osId, p.texto);
      return { text: `✅ Anotação adicionada à OS #${p.osId}${p.cliente ? ` (${p.cliente})` : ''}.` };
    } catch (e) {
      if (e instanceof ApiError && (e.kind === 'network' || e.status >= 500)) return { text: `⚠️ Ao adicionar a anotação: ${INCERTO}` };
      const motivo = e instanceof ApiError ? e.message : 'erro inesperado';
      return { text: `❌ Não foi possível adicionar a anotação: ${motivo}\nNada foi alterado.` };
    }
  }

  async function atualizarStatus(p) {
    try {
      await mapos.atualizarStatusOs(p.osId, p.status);
      return { text: `✅ OS #${p.osId}${p.cliente ? ` (${p.cliente})` : ''}: status mudou de ${p.anterior || '—'} para ${p.status}.` };
    } catch (e) {
      if (e instanceof ApiError && (e.kind === 'network' || e.status >= 500)) return { text: `⚠️ Ao mudar o status: ${INCERTO}` };
      const motivo = e instanceof ApiError ? e.message : 'erro inesperado';
      return { text: `❌ Não foi possível mudar o status: ${motivo}\nNada foi alterado.` };
    }
  }

  return {
    async run(action) {
      if (action.kind === 'atualizar_status') return atualizarStatus(action.payload);
      if (action.kind === 'adicionar_anotacao') return adicionarAnotacao(action.payload);
      if (action.kind === 'agendar_atendimento') return agendar(action.payload);
      if (action.kind === 'registrar_recebimento') return registrarRecebimento(action.payload, action.id);
      if (action.kind === 'estornar_recebimento') return estornarRecebimento(action.payload);
      if (action.kind === 'criar_os') return criarOs(action.payload, action.id);
      if (action.kind === 'criar_cliente') return criarCliente(action.payload);
      if (action.kind === 'baixar_lancamento') return baixar(action.payload);
      if (action.kind === 'baixar_insumos_padrao') return baixarInsumosPadrao(action.payload);
      throw new Error(`tipo de ação desconhecido: ${action.kind}`);
    },
  };
}
