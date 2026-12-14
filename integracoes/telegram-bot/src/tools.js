import { isoToBR, todayISO } from './dates.js';
import { centsToApi, formatCents, toCents } from './money.js';
import {
  FORMAS_PGTO,
  MAX_SERVICOS,
  ValidationError,
  normalizarFormaPgto,
  parseDataPagamento,
  parseId,
  parsePreco,
  parseQuantidade,
  parseTexto,
} from './validate.js';

export const AGUARDANDO_CONFIRMACAO = 'aguardando confirmação do usuário';
const STATUS_LANCAMENTO = ['pendente', 'vencido', 'pago'];

const fn = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

export const toolDefinitions = [
  fn('buscar_clientes', 'Busca clientes por nome, documento ou telefone. Retorna id, nome e contatos.', {
    texto: { type: 'string', description: 'Parte do nome, CPF/CNPJ ou telefone' },
  }, ['texto']),
  fn('buscar_servicos', 'Busca serviços do catálogo por nome/descrição. Retorna id, nome e preço.', {
    texto: { type: 'string', description: 'Parte do nome do serviço' },
  }, ['texto']),
  fn('listar_lancamentos', 'Lista lançamentos financeiros (contas a receber). Padrão: receitas pendentes.', {
    texto: { type: 'string', description: 'Filtro opcional (descrição ou nome do cliente)' },
    status: { type: 'string', enum: STATUS_LANCAMENTO, description: 'Padrão: pendente' },
  }),
  fn('criar_os', 'Propõe o registro de um atendimento (OS) com serviços. NÃO executa: pede confirmação ao usuário.', {
    cliente_id: { type: 'integer', description: 'id retornado por buscar_clientes' },
    descricao: { type: 'string', description: 'Descrição curta do atendimento/equipamento' },
    defeito: { type: 'string' },
    observacoes: { type: 'string' },
    servicos: {
      type: 'array',
      description: 'Serviços realizados',
      items: {
        type: 'object',
        properties: {
          servico_id: { type: 'integer', description: 'id retornado por buscar_servicos' },
          quantidade: { type: 'integer', description: 'Padrão 1' },
          preco: { type: 'number', description: 'Preço unitário em reais; omita para usar o preço do catálogo' },
        },
        required: ['servico_id'],
      },
    },
  }, ['cliente_id', 'descricao', 'servicos']),
  fn('baixar_lancamento', 'Propõe dar baixa (marcar como pago) em um lançamento. NÃO executa: pede confirmação ao usuário.', {
    lancamento_id: { type: 'integer', description: 'id retornado por listar_lancamentos' },
    forma_pgto: { type: 'string', enum: FORMAS_PGTO },
    data_pagamento: { type: 'string', description: 'YYYY-MM-DD; omita para hoje' },
  }, ['lancamento_id', 'forma_pgto']),
];

const resultado = (obj) => JSON.stringify(obj);

function textoBusca(valor, obrigatorio) {
  return parseTexto(valor, 'texto', { max: 100, obrigatorio });
}

export function createTools({ mapos, pending, now = Date.now, timeZone = 'America/Sao_Paulo' }) {
  const hoje = () => todayISO(now(), timeZone);

  async function buscarClientes(args) {
    const itens = await mapos.buscarClientes(textoBusca(args.texto, true));
    return resultado({
      resultados: itens.map((c) => ({
        id: c.idClientes,
        nome: c.nomeCliente,
        documento: c.documento,
        celular: c.celular,
        telefone: c.telefone,
      })),
    });
  }

  async function buscarServicos(args) {
    const itens = await mapos.buscarServicos(textoBusca(args.texto, true));
    return resultado({
      resultados: itens.map((s) => ({ id: s.idServicos, nome: s.nome, descricao: s.descricao, preco: s.preco })),
    });
  }

  async function listarLancamentos(args) {
    const status = args.status ?? 'pendente';
    if (!STATUS_LANCAMENTO.includes(status)) throw new ValidationError(`status inválido: use ${STATUS_LANCAMENTO.join(', ')}.`);
    const { itens, total } = await mapos.listarLancamentos({
      search: textoBusca(args.texto, false),
      status,
      tipo: 'receita',
    });
    return resultado({
      total,
      resultados: itens.map((l) => ({
        id: l.id,
        descricao: l.descricao,
        cliente: l.cliente_fornecedor,
        valor_liquido: l.valor_liquido,
        vencimento: l.data_vencimento,
        baixado: Boolean(Number(l.baixado)),
        vinculado_a_atendimento: Boolean(l.vinculado_a_atendimento),
        atendimento_id: l.atendimento_id ?? null,
      })),
    });
  }

  // Valida e confere tudo na API; o texto de confirmação sai só de dados reais.
  async function prepararCriarOs(args, ctx) {
    const clienteId = parseId(args.cliente_id, 'cliente_id');
    const descricao = parseTexto(args.descricao, 'descricao', { max: 500, obrigatorio: true });
    const defeito = parseTexto(args.defeito, 'defeito', { max: 1000 });
    const observacoes = parseTexto(args.observacoes, 'observacoes', { max: 1000 });
    if (!Array.isArray(args.servicos)) throw new ValidationError('servicos deve ser uma lista (pode ser vazia).');
    if (args.servicos.length > MAX_SERVICOS) throw new ValidationError(`No máximo ${MAX_SERVICOS} serviços por OS.`);

    const pedidos = args.servicos.map((s, i) => {
      if (!s || typeof s !== 'object') throw new ValidationError(`servicos[${i}] inválido.`);
      return {
        servicoId: parseId(s.servico_id, `servicos[${i}].servico_id`),
        quantidade: parseQuantidade(s.quantidade),
        precoCents: s.preco === undefined || s.preco === null ? null : parsePreco(s.preco),
      };
    });

    const cliente = await mapos.getCliente(clienteId);
    if (!cliente) throw new ValidationError(`Cliente #${clienteId} não encontrado. Busque o cliente de novo.`);

    const catalogo = new Map();
    const itens = [];
    for (const p of pedidos) {
      if (!catalogo.has(p.servicoId)) catalogo.set(p.servicoId, await mapos.getServico(p.servicoId));
      const servico = catalogo.get(p.servicoId);
      if (!servico) throw new ValidationError(`Serviço #${p.servicoId} não encontrado. Busque o serviço de novo.`);
      let precoCents = p.precoCents;
      if (precoCents === null) {
        const catalogoPreco = Number(servico.preco);
        if (servico.preco === null || servico.preco === '' || !Number.isFinite(catalogoPreco) || catalogoPreco < 0) {
          throw new ValidationError(`O serviço #${p.servicoId} não tem preço cadastrado; pergunte o preço ao usuário.`);
        }
        precoCents = toCents(catalogoPreco);
      }
      itens.push({
        servicoId: p.servicoId,
        nome: servico.nome || servico.descricao || `Serviço #${p.servicoId}`,
        quantidade: p.quantidade,
        precoCents,
      });
    }
    const totalCents = itens.reduce((t, i) => t + i.quantidade * i.precoCents, 0);
    const clienteNome = cliente.nomeCliente || `Cliente #${clienteId}`;

    const linhas = [
      'Confirma registrar este atendimento (OS)?',
      '',
      `Cliente: ${clienteNome} (#${clienteId})`,
      `Descrição: ${descricao}`,
    ];
    if (defeito) linhas.push(`Defeito: ${defeito}`);
    if (observacoes) linhas.push(`Observações: ${observacoes}`);
    linhas.push('Serviços:');
    if (itens.length === 0) linhas.push('- (nenhum)');
    for (const i of itens) {
      linhas.push(`- ${i.nome}: ${i.quantidade} × ${formatCents(i.precoCents)} = ${formatCents(i.quantidade * i.precoCents)}`);
    }
    linhas.push(`Total: ${formatCents(totalCents)}`);

    return criar(ctx, 'criar_os', { clienteId, clienteNome, descricao, defeito, observacoes, itens, totalCents }, linhas);
  }

  async function prepararBaixa(args, ctx) {
    const lancamentoId = parseId(args.lancamento_id, 'lancamento_id');
    const forma = normalizarFormaPgto(args.forma_pgto);
    const dataPagamento = parseDataPagamento(args.data_pagamento, hoje());

    const l = await mapos.getLancamento(lancamentoId);
    if (!l) throw new ValidationError(`Não encontrei o lançamento #${lancamentoId}.`);
    if (l.tipo && l.tipo !== 'receita') throw new ValidationError(`O lançamento #${lancamentoId} não é uma receita; o bot só baixa receitas.`);
    if (Number(l.baixado)) throw new ValidationError(`O lançamento #${lancamentoId} já está baixado.`);
    if (l.vinculado_a_atendimento) {
      throw new ValidationError(
        `O lançamento #${lancamentoId} é vinculado ao atendimento #${l.atendimento_id ?? '?'} e só pode ser baixado pelo fluxo do Map-OS, não pelo bot. Avise o usuário.`,
      );
    }
    const valorCents = toCents(l.valor_liquido);

    const linhas = [
      'Confirma dar baixa neste lançamento?',
      '',
      `#${l.id} — ${l.descricao}`,
      `Cliente: ${l.cliente_fornecedor || '—'}`,
      `Valor líquido: ${formatCents(valorCents)}`,
      `Vencimento: ${isoToBR(l.data_vencimento)}`,
      `Forma de pagamento: ${forma}`,
      `Data do pagamento: ${isoToBR(dataPagamento)}`,
    ];
    return criar(
      ctx,
      'baixar_lancamento',
      {
        lancamentoId,
        descricao: l.descricao,
        cliente: l.cliente_fornecedor,
        forma,
        dataPagamento,
        // valor visto e confirmado pelo usuário: é ele que vai para a API (o servidor confere)
        valor: centsToApi(valorCents),
        valorCents,
      },
      linhas,
    );
  }

  function criar(ctx, kind, payload, linhas) {
    const actionId = pending.create({ chatId: ctx.chatId, userId: ctx.userId, kind, payload });
    const minutos = Math.round(pending.ttlMs / 60_000);
    const text = [...linhas, '', `Válido por ${minutos} minutos.`].join('\n');
    return { content: AGUARDANDO_CONFIRMACAO, confirmation: { actionId, text } };
  }

  const handlers = {
    buscar_clientes: async (a) => ({ content: await buscarClientes(a) }),
    buscar_servicos: async (a) => ({ content: await buscarServicos(a) }),
    listar_lancamentos: async (a) => ({ content: await listarLancamentos(a) }),
    criar_os: prepararCriarOs,
    baixar_lancamento: prepararBaixa,
  };

  return {
    definitions: toolDefinitions,

    /**
     * Executa uma tool do modelo. Ferramentas de escrita NUNCA chamam escrita na API:
     * só validam, consultam e registram uma ação pendente.
     * Retorna { content, confirmation? }; ValidationError vira conteúdo de erro para o modelo.
     */
    async execute(name, args, ctx) {
      const handler = handlers[name];
      if (!handler) return { content: resultado({ erro: `ferramenta desconhecida: ${name}` }) };
      try {
        return await handler(args ?? {}, ctx);
      } catch (e) {
        if (e instanceof ValidationError) return { content: resultado({ erro: e.message }) };
        throw e;
      }
    },
  };
}
