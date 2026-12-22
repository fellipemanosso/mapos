import { addDays, diaSemana, diffDays, isoToBR, todayISO } from './dates.js';
import { lerInsumos, motivosSemBaixa } from './insumos.js';
import { ApiError } from './mapos.js';
import { centsToApi, formatCents, toCents, valoresNoTexto } from './money.js';
import { formatarHistorico, lerPagamento, lerRecebimentos } from './recebimentos.js';
import {
  FORMAS_PGTO,
  FORMAS_RECEBIMENTO,
  MAX_SERVICOS,
  ValidationError,
  normalizarFormaPgto,
  normalizarFormaRecebimento,
  parseDataISO,
  parseDataPagamento,
  parseHorario,
  parseId,
  parsePreco,
  parseQuantidade,
  parseTexto,
  semAcento,
} from './validate.js';

export const AGUARDANDO_CONFIRMACAO = 'aguardando confirmação do usuário';
const STATUS_LANCAMENTO = ['pendente', 'vencido', 'pago'];
export const STATUS_OS = ['Aberto', 'Aprovado', 'Em Andamento', 'Aguardando Peças', 'Finalizado'];
const FERRAMENTAS_DE_LEITURA = new Set(['buscar_clientes', 'buscar_servicos', 'listar_lancamentos', 'listar_agenda', 'listar_atendimentos', 'ver_recebimentos']);
const MAX_DIAS_AGENDA = 366;
const MAX_AGENDA_EXIBIDA = 50;
const MAX_ATENDIMENTOS_EXIBIDOS = 15;
const ATENDIMENTOS_POR_PAGINA = 30;
const OS_POR_PAGINA_DUPLICADOS = 50;

const CAMPOS_CLIENTE = {
  documento: { type: 'string', description: 'CPF ou CNPJ, só se informado' },
  celular: { type: 'string' },
  telefone: { type: 'string' },
  email: { type: 'string' },
  rua: { type: 'string' },
  numero: { type: 'string' },
  complemento: { type: 'string' },
  bairro: { type: 'string' },
  cidade: { type: 'string' },
  estado: { type: 'string', description: 'UF, ex.: PR' },
  cep: { type: 'string' },
};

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
  fn('listar_agenda', 'Lista horários da agenda (compromissos agendados, passados e futuros) por período e/ou texto. Sem datas: hoje + 6 dias. Retorna cliente, título, profissional, data e hora.', {
    texto: { type: 'string', description: 'Filtro opcional: nome do cliente/beneficiário ou título' },
    de: { type: 'string', description: 'Data inicial YYYY-MM-DD' },
    ate: { type: 'string', description: 'Data final YYYY-MM-DD (período máximo de 366 dias)' },
  }),
  fn('listar_atendimentos', 'Lista atendimentos (OS) já registrados, por nome/documento do cliente, período e/ou status. Retorna id da OS, cliente, datas, status e valores.', {
    texto: { type: 'string', description: 'Nome ou documento do cliente' },
    de: { type: 'string', description: 'Data inicial YYYY-MM-DD' },
    ate: { type: 'string', description: 'Data final YYYY-MM-DD' },
    status: { type: 'string', description: 'Um status da OS, ex.: Aberto, Finalizado, Cancelado' },
  }),
  fn('ver_recebimentos', 'Mostra total, já recebido, saldo e histórico de recebimentos de um atendimento (OS).', {
    os_id: { type: 'integer', description: 'id da OS (idOs retornado por listar_atendimentos)' },
  }, ['os_id']),
  fn('criar_cliente', 'Propõe cadastrar um cliente novo (só o nome é obrigatório). NÃO executa: pede confirmação ao usuário. Use só depois de buscar_clientes não achar a pessoa.', {
    nome: { type: 'string', description: 'Nome completo do cliente' },
    ...CAMPOS_CLIENTE,
  }, ['nome']),
  fn('criar_os', 'Propõe o registro de um atendimento (OS) com serviços, opcionalmente cadastrando o cliente novo e registrando recebimentos já feitos, tudo numa única confirmação. NÃO executa: pede confirmação ao usuário.', {
    cliente_id: { type: 'integer', description: 'id retornado por buscar_clientes; omita se for cliente novo (use cliente_novo)' },
    cliente_novo: {
      type: 'object',
      description: 'Cliente a cadastrar junto, quando buscar_clientes não achou. Só "nome" é obrigatório.',
      properties: { nome: { type: 'string' }, ...CAMPOS_CLIENTE },
      required: ['nome'],
    },
    data_atendimento: { type: 'string', description: 'YYYY-MM-DD do atendimento; omita para hoje' },
    horario: { type: 'string', description: 'HH:MM do atendimento, se a mensagem trouxe (ex.: "às 09:00"). Com horário, o atendimento também é reservado na agenda (exige ao menos um serviço).' },
    recebimentos: {
      type: 'array',
      description: 'Pagamentos já recebidos desse atendimento (sinal, saldo...). A soma não pode passar do total.',
      items: {
        type: 'object',
        properties: {
          valor: { type: 'number', description: 'Valor recebido em reais' },
          forma_pgto: { type: 'string', enum: FORMAS_RECEBIMENTO },
          data_pagamento: { type: 'string', description: 'YYYY-MM-DD; omita para hoje' },
        },
        required: ['valor', 'forma_pgto'],
      },
    },
    menor: { type: 'boolean', description: 'OBRIGATÓRIO. true se quem é atendido é menor de idade (bebê, criança, adolescente); false se for adulto. Se não ficou claro, pergunte à usuária.' },
    nome_menor: { type: 'string', description: 'Nome do bebê/criança atendido. Obrigatório quando menor=true.' },
    parentesco: { type: 'string', description: 'Relação do menor com o cliente responsável, ex.: filha, filho. Padrão: filha(o).' },
    descricao: { type: 'string', description: 'Descrição curta do atendimento/equipamento' },
    defeito: { type: 'string' },
    observacoes: { type: 'string' },
    confirmar_duplicado: { type: 'boolean', description: 'Só true depois que a usuária disse que é OUTRO atendimento, quando a ferramenta avisou que o cliente já tem OS nesse dia. Nunca por conta própria.' },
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
  }, ['menor', 'descricao', 'servicos']),
  fn('adicionar_anotacao', 'Propõe adicionar uma anotação (informação extra) a um atendimento (OS). NÃO executa: pede confirmação ao usuário.', {
    os_id: { type: 'integer', description: 'id da OS retornado por listar_atendimentos' },
    texto: { type: 'string', description: 'Texto da anotação, curto e fiel ao que a usuária disse' },
  }, ['os_id', 'texto']),
  fn('agendar_atendimento', 'Propõe reservar na agenda o horário de um atendimento (OS) já registrado. A duração vem dos serviços da OS. NÃO executa: pede confirmação ao usuário.', {
    os_id: { type: 'integer', description: 'id da OS retornado por listar_atendimentos' },
    data: { type: 'string', description: 'YYYY-MM-DD' },
    horario: { type: 'string', description: 'HH:MM' },
    duracao_min: { type: 'integer', description: 'Duração em minutos, só se a usuária informou' },
  }, ['os_id', 'data', 'horario']),
  fn('atualizar_status', 'Propõe mudar o status de um atendimento (OS). Não cancela nem fatura. NÃO executa: pede confirmação ao usuário.', {
    os_id: { type: 'integer', description: 'id da OS retornado por listar_atendimentos' },
    status: { type: 'string', enum: STATUS_OS },
  }, ['os_id', 'status']),
  fn('registrar_recebimento', 'Propõe registrar um pagamento recebido de um atendimento (OS). NÃO executa: pede confirmação ao usuário.', {
    os_id: { type: 'integer', description: 'id da OS retornado por listar_atendimentos' },
    valor: { type: 'number', description: 'Valor recebido em reais (ex.: 180 ou 180.50)' },
    forma_pgto: { type: 'string', enum: FORMAS_RECEBIMENTO },
    data_pagamento: { type: 'string', description: 'YYYY-MM-DD; omita para hoje' },
  }, ['os_id', 'valor', 'forma_pgto']),
  fn('estornar_recebimento', 'Propõe estornar (desfazer) um recebimento já registrado de um atendimento (OS), só quando a usuária pede para desfazer ou corrigir um pagamento. NÃO executa: pede confirmação ao usuário.', {
    os_id: { type: 'integer', description: 'id da OS retornado por listar_atendimentos' },
    lancamento_id: { type: 'integer', description: 'id do recebimento no histórico de ver_recebimentos' },
  }, ['os_id', 'lancamento_id']),
  fn('baixar_insumos_padrao', 'Propõe baixar do estoque os insumos padrão dos serviços de um atendimento (OS) já registrado, ex.: OS criada antes da baixa automática. Itens já baixados são pulados. NÃO executa: pede confirmação ao usuário.', {
    os_id: { type: 'integer', description: 'id da OS retornado por listar_atendimentos' },
  }, ['os_id']),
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

  /**
   * A API procura o texto inteiro como um trecho contínuo ("perfuração baby" não acha
   * "Perfuração Humanizada — Baby"). Busca cada palavra, junta e prefere quem tem todas.
   */
  async function buscaPorPalavras(buscar, texto, campos, chave) {
    const palavras = [...new Set(semAcento(texto).split(/[^\p{L}\p{N}]+/u).filter((p) => p.length >= 2))].slice(0, 4);
    if (palavras.length <= 1 || /\d/.test(texto)) return buscar(texto);
    const porId = new Map();
    for (const p of palavras) {
      for (const item of await buscar(p)) porId.set(item[chave], item);
    }
    const pontos = (item) => {
      const alvo = semAcento(campos.map((c) => item[c] ?? '').join(' '));
      return palavras.filter((p) => alvo.includes(p)).length;
    };
    const todos = [...porId.values()].map((i) => ({ i, n: pontos(i) })).sort((a, b) => b.n - a.n);
    const completos = todos.filter((x) => x.n === palavras.length);
    return (completos.length ? completos : todos).map((x) => x.i).slice(0, 10);
  }

  async function buscarClientes(args) {
    const itens = await buscaPorPalavras((t) => mapos.buscarClientes(t), textoBusca(args.texto, true), ['nomeCliente', 'documento'], 'idClientes');
    return resultado({
      resultados: itens.map((c) => ({
        id: c.idClientes,
        nome: c.nomeCliente,
        documento: c.documento,
        celular: c.celular,
        telefone: c.telefone,
      })),
      ...(itens.length === 0
        ? { observacao: 'Nenhum cliente com esse nome. Para registrar o atendimento, NÃO pergunte se deve cadastrar: chame criar_os com cliente_novo; a confirmação já mostra o cadastro novo para ela aprovar.' }
        : {}),
    });
  }

  async function buscarServicos(args) {
    const itens = await buscaPorPalavras((t) => mapos.buscarServicos(t), textoBusca(args.texto, true), ['nome', 'descricao'], 'idServicos');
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

  function intervaloDatas(args, { exigeAmbas = false } = {}) {
    let de = parseDataISO(args.de, 'de');
    let ate = parseDataISO(args.ate, 'ate');
    if (exigeAmbas && (de || ate)) {
      de ||= hoje();
      ate ||= addDays(de, 6);
    }
    if (de && ate) {
      const dias = diffDays(ate, de);
      if (dias < 0) throw new ValidationError('A data final (ate) é anterior à data inicial (de).');
      if (exigeAmbas && dias > MAX_DIAS_AGENDA) throw new ValidationError(`O período da agenda pode ter no máximo ${MAX_DIAS_AGENDA} dias.`);
    }
    return { de, ate };
  }

  async function listarAgenda(args) {
    const search = textoBusca(args.texto, false);
    const { de, ate } = intervaloDatas(args, { exigeAmbas: true });
    const { itens, total } = await mapos.listarAgenda({ de, ate, search });
    const compromissos = itens.slice(0, MAX_AGENDA_EXIBIDA).map((a) => {
      const ini = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(String(a.inicio ?? ''));
      const fim = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(String(a.fim ?? ''));
      return {
        id: a.id,
        os_id: a.os_id ?? null,
        cliente: a.cliente ?? null,
        beneficiario: a.beneficiario ?? null,
        titulo: a.titulo ?? null,
        tipo: a.tipo ?? null,
        profissional: a.profissional ?? null,
        data: ini ? isoToBR(ini[1]) : null,
        dia_semana: ini ? diaSemana(ini[1]) : null,
        hora_inicio: ini ? ini[2] : null,
        hora_fim: fim ? fim[2] : null,
      };
    });
    return resultado({
      total,
      exibidos: compromissos.length,
      ...(de ? { periodo: `${isoToBR(de)} a ${isoToBR(ate)}` } : {}),
      compromissos,
      ...(compromissos.length === 0 ? { aviso: 'Nenhum compromisso encontrado na agenda neste filtro.' } : {}),
    });
  }

  async function listarAtendimentos(args) {
    const search = textoBusca(args.texto, false);
    const status = parseTexto(args.status, 'status', { max: 50 });
    const { de, ate } = intervaloDatas(args);
    const brutos = await mapos.listarAtendimentos({
      search,
      from: de ? isoToBR(de) : undefined,
      to: ate ? isoToBR(ate) : undefined,
      status,
      perPage: ATENDIMENTOS_POR_PAGINA,
    });
    const vistos = new Set();
    const unicos = brutos.filter((o) => {
      if (!o || o.idOs === undefined || o.idOs === null || vistos.has(String(o.idOs))) return false;
      vistos.add(String(o.idOs));
      return true;
    });
    const dinheiro = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : formatCents(toCents(v)));
    const atendimentos = unicos.slice(0, MAX_ATENDIMENTOS_EXIBIDOS).map((o) => ({
      id: o.idOs,
      cliente: o.nomeCliente ?? null,
      data_inicial: o.dataInicial ? isoToBR(o.dataInicial) : null,
      data_final: o.dataFinal ? isoToBR(o.dataFinal) : null,
      status: o.status ?? null,
      descricao: o.descricaoProduto ? String(o.descricaoProduto).slice(0, 200) : null,
      defeito: o.defeito ? String(o.defeito).slice(0, 200) : null,
      total_produtos: dinheiro(o.totalProdutos),
      total_servicos: dinheiro(o.totalServicos),
    }));
    return resultado({
      encontrados: unicos.length,
      exibidos: atendimentos.length,
      atendimentos,
      ...(unicos.length === 0 ? { aviso: 'Nenhum atendimento encontrado neste filtro.' } : {}),
    });
  }

  async function verRecebimentos(args) {
    const osId = parseId(args.os_id, 'os_id');
    const r = await mapos.getRecebimentos(osId);
    if (!r) throw new ValidationError(`Não encontrei o atendimento #${osId}.`);
    const d = lerRecebimentos(r);
    if (!d) throw new ValidationError(`O Map-OS não devolveu os valores de recebimento do atendimento #${osId}.`);
    return resultado({
      os_id: osId,
      cliente: d.cliente,
      status_os: d.statusOs,
      total: formatCents(d.totalCents),
      recebido: formatCents(d.recebidoCents),
      saldo: formatCents(d.saldoCents),
      pode_receber: d.podeReceber,
      legado: d.legado,
      historico: formatarHistorico(d.historico),
    });
  }

  /** Valida os campos de um cliente novo e garante que não existe outro com o mesmo nome. */
  async function lerClienteNovo(c) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw new ValidationError('cliente_novo deve ser um objeto com "nome".');
    const nomeCliente = parseTexto(c.nome, 'nome', { max: 100, obrigatorio: true });
    const cliente = { nomeCliente };
    for (const [campo, max] of [['documento', 20], ['celular', 20], ['telefone', 20], ['email', 100], ['rua', 70], ['numero', 15], ['complemento', 70], ['bairro', 45], ['cidade', 45], ['estado', 2], ['cep', 9]]) {
      const v = parseTexto(c[campo], campo, { max });
      if (v) cliente[campo] = v;
    }
    const existentes = await mapos.buscarClientes(nomeCliente);
    const igual = existentes.find((x) => semAcento(x.nomeCliente ?? '') === semAcento(nomeCliente));
    if (igual) {
      throw new ValidationError(
        `Já existe um cliente chamado "${igual.nomeCliente}" (#${igual.idClientes}). Pergunte à usuária se é a mesma pessoa; se for, use cliente_id ${igual.idClientes}.`,
      );
    }
    return cliente;
  }

  /**
   * OS não canceladas do cliente com data inicial no dia do atendimento. Busca só com `from`: o `to`
   * da API filtra a data FINAL, e uma OS do Map-OS pode terminar depois do dia em que começou.
   */
  async function osDoClienteNoDia(clienteId, nomeCliente, dataISO) {
    const brutos = await mapos.listarAtendimentos({ search: nomeCliente, from: isoToBR(dataISO), perPage: OS_POR_PAGINA_DUPLICADOS });
    const vistos = new Set();
    return brutos.filter((o) => {
      if (!o || vistos.has(String(o.idOs))) return false;
      vistos.add(String(o.idOs));
      return (
        String(o.clientes_id ?? o.idClientes) === String(clienteId) &&
        String(o.dataInicial ?? '').slice(0, 10) === dataISO &&
        semAcento(o.status ?? '') !== 'cancelado'
      );
    });
  }

  function descreverOs(o) {
    const total = toCents(Number(o.totalServicos) || 0) + toCents(Number(o.totalProdutos) || 0);
    return `OS #${o.idOs} (${isoToBR(String(o.dataInicial).slice(0, 10))}, ${o.status || 'sem status'}, total ${formatCents(total)})`;
  }

  function linhasCliente(c) {
    const linhas = [`Cliente NOVO (será cadastrado): ${c.nomeCliente}`];
    if (c.documento) linhas.push(`Documento: ${c.documento}`);
    const contato = [c.celular, c.telefone, c.email].filter(Boolean).join(' · ');
    if (contato) linhas.push(`Contato: ${contato}`);
    const end = [[c.rua, c.numero].filter(Boolean).join(', '), c.complemento, c.bairro, [c.cidade, c.estado].filter(Boolean).join('/'), c.cep && `CEP ${c.cep}`].filter(Boolean).join(' - ');
    if (end) linhas.push(`Endereço: ${end}`);
    return linhas;
  }

  async function prepararCriarCliente(args, ctx) {
    const cliente = await lerClienteNovo({ ...args });
    const linhas = ['Confirma cadastrar este cliente?', '', ...linhasCliente(cliente)];
    return criar(ctx, 'criar_cliente', { cliente }, linhas);
  }

  // Valida e confere tudo na API; o texto de confirmação sai só de dados reais.
  async function prepararCriarOs(args, ctx) {
    const novo = args.cliente_novo !== undefined && args.cliente_novo !== null;
    const temId = args.cliente_id !== undefined && args.cliente_id !== null;
    if (novo === temId) throw new ValidationError('Informe cliente_id (cliente existente) OU cliente_novo (para cadastrar), não os dois nem nenhum.');
    const clienteId = temId ? parseId(args.cliente_id, 'cliente_id') : null;
    const clienteNovo = novo ? await lerClienteNovo(args.cliente_novo) : null;
    const dataAtendimento = parseDataISO(args.data_atendimento, 'data_atendimento');
    const horario = parseHorario(args.horario, 'horario');
    if (typeof args.menor !== 'boolean') {
      throw new ValidationError('Informe "menor": true se quem é atendido é menor de idade (bebê, criança) ou false se for adulto. Se não ficou claro, pergunte à usuária.');
    }
    const menor = args.menor;
    const nomeMenor = menor ? parseTexto(args.nome_menor, 'nome_menor', { max: 255 }) : '';
    if (menor && (nomeMenor.length < 2 || !/\p{L}{2}/u.test(nomeMenor))) {
      throw new ValidationError('Atendimento de menor exige o nome do menor (nome_menor) e o nome da mãe/responsável (o cliente). Pergunte à usuária o que faltar.');
    }
    const parentesco = menor ? parseTexto(args.parentesco, 'parentesco', { max: 45 }) || 'filha(o)' : '';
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

    const cliente = novo ? { nomeCliente: clienteNovo.nomeCliente } : await mapos.getCliente(clienteId);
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
        doCatalogo: p.precoCents === null,
      });
    }
    if (horario && itens.length === 0) throw new ValidationError('Para reservar o horário na agenda o atendimento precisa de ao menos um serviço. Pergunte qual serviço.');
    let totalCents = itens.reduce((t, i) => t + i.quantidade * i.precoCents, 0);
    const clienteNome = cliente.nomeCliente || `Cliente #${clienteId}`;

    // Menor: o cliente é a mãe/responsável; o menor é um dependente dela (já cadastrado ou novo).
    let dependenteId = null;
    let dependenteNovo = null;
    if (menor) {
      if (!clienteNome || /^Cliente #\d+$/.test(clienteNome)) {
        throw new ValidationError('Atendimento de menor exige o nome da mãe/responsável. Pergunte à usuária.');
      }
      const existentes = novo ? [] : await mapos.listarDependentes(clienteId);
      const igual = existentes.find((d) => semAcento(d.nome ?? '') === semAcento(nomeMenor));
      if (igual) dependenteId = Number(igual.id);
      else dependenteNovo = { nome: nomeMenor, parentesco };
    }
    const brutos = args.recebimentos ?? [];
    if (!Array.isArray(brutos) || brutos.length > MAX_SERVICOS) throw new ValidationError('recebimentos deve ser uma lista pequena.');
    const recebimentos = brutos.map((r, i) => {
      if (!r || typeof r !== 'object') throw new ValidationError(`recebimentos[${i}] inválido.`);
      return {
        valorCents: parsePreco(r.valor),
        forma: normalizarFormaRecebimento(r.forma_pgto),
        dataPagamento: parseDataPagamento(r.data_pagamento, hoje()),
      };
    });
    const recebidoCents = recebimentos.reduce((t, r) => t + r.valorCents, 0);
    // Um serviço só, com o preço do catálogo, e ela recebeu mais: vale o que foi recebido, com aviso no resumo.
    let avisoPreco = null;
    if (recebidoCents > totalCents && itens.length === 1 && itens[0].quantidade === 1 && itens[0].doCatalogo) {
      avisoPreco = `⚠️ O valor recebido (${formatCents(recebidoCents)}) é maior que o preço do catálogo (${formatCents(totalCents)}): usei o valor recebido como preço.`;
      itens[0].precoCents = recebidoCents;
      totalCents = recebidoCents;
    }
    if (recebimentos.length && recebidoCents > totalCents) {
      throw new ValidationError(
        `Os recebimentos somam ${formatCents(recebidoCents)}, mais que o total dos serviços (${formatCents(totalCents)}). Confirme os valores com a usuária.`,
      );
    }

    // Mensagem repetida (ou reenviada porque o bot demorou) não pode virar duas OS com dois recebimentos.
    const avisos = avisoPreco ? [avisoPreco] : [];
    // O modelo não pode calcular nem ajustar valores: o que não está no texto dela é destacado.
    if (ctx.textoUsuario) {
      const ditos = valoresNoTexto(ctx.textoUsuario);
      for (const r of recebimentos) {
        if (!ditos.has(r.valorCents)) avisos.push(`⚠️ Confira: o valor ${formatCents(r.valorCents)} não aparece no que você escreveu.`);
      }
    }
    if (!novo) {
      const dia = dataAtendimento || hoje();
      let mesmas = null;
      try {
        mesmas = await osDoClienteNoDia(clienteId, cliente.nomeCliente ?? '', dia);
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        avisos.push('⚠️ Não consegui verificar se já existe OS deste cliente nesse dia.');
      }
      if (mesmas?.length) {
        const lista = mesmas.map(descreverOs).join('; ');
        if (args.confirmar_duplicado !== true) {
          throw new ValidationError(
            `${clienteNome} já tem atendimento registrado em ${isoToBR(dia)}: ${lista}. Nada foi criado. Pergunte à usuária se é o mesmo atendimento; só se ela disser que é OUTRO atendimento, chame criar_os de novo com confirmar_duplicado: true.`,
          );
        }
        avisos.push(`⚠️ Atenção: este cliente já tem outra OS nesse dia: ${lista}.`);
      }
    }

    const linhas = [
      'Confirma registrar este atendimento (OS)?',
      '',
      ...(avisos.length ? [...avisos, ''] : []),
      ...(menor
        ? [
            ...(novo ? linhasCliente(clienteNovo).map((l, i) => (i === 0 ? `Mãe/responsável NOVA (será cadastrada): ${clienteNovo.nomeCliente}` : l)) : [`Mãe/responsável: ${clienteNome} (#${clienteId})`]),
            `Bebê/criança atendida: ${nomeMenor}${dependenteNovo ? ` (novo cadastro, ${parentesco})` : ''}`,
          ]
        : novo
          ? linhasCliente(clienteNovo)
          : [`Cliente: ${clienteNome} (#${clienteId})`]),
      ...(dataAtendimento || horario ? [`Data do atendimento: ${isoToBR(dataAtendimento || hoje())}${horario ? ` às ${horario} (reservado na agenda)` : ''}`] : []),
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
    // A prévia com custo é por OS (GET /os/{id}/insumos-padrao) e a OS ainda não existe.
    if (itens.length) linhas.push('Insumos: os insumos padrão dos serviços serão baixados do estoque (o custo sai na resposta).');
    if (recebimentos.length) {
      linhas.push('Recebimentos a registrar:');
      for (const r of recebimentos) linhas.push(`- ${formatCents(r.valorCents)} (${r.forma}, ${isoToBR(r.dataPagamento)})`);
      linhas.push(`Saldo restante: ${formatCents(totalCents - recebidoCents)}`);
    }

    return criar(
      ctx,
      'criar_os',
      { clienteId, clienteNovo, clienteNome, dependenteId, dependenteNovo, dataAtendimento, horario, descricao, defeito, observacoes, itens, totalCents, recebimentos },
      linhas,
    );
  }

  async function prepararRecebimento(args, ctx) {
    const osId = parseId(args.os_id, 'os_id');
    const valorCents = parsePreco(args.valor);
    const forma = normalizarFormaRecebimento(args.forma_pgto);
    const dataPagamento = parseDataPagamento(args.data_pagamento, hoje());

    const bruto = await mapos.getRecebimentos(osId);
    if (!bruto) throw new ValidationError(`Não encontrei o atendimento #${osId}.`);
    const r = lerRecebimentos(bruto);
    if (!r) throw new ValidationError(`O Map-OS não devolveu os valores de recebimento do atendimento #${osId}.`);
    if (r.legado) {
      throw new ValidationError(
        `O atendimento #${osId} é um caso legado (já faturado) e não aceita recebimento pelo bot. Avise que deve ser feito pelo Map-OS.`,
      );
    }
    if (!r.podeReceber) {
      throw new ValidationError(
        `O atendimento #${osId}${r.statusOs ? ` (${r.statusOs})` : ''} não pode receber pagamentos agora. Avise que deve ser tratado pelo Map-OS.`,
      );
    }
    if (valorCents > r.saldoCents) {
      throw new ValidationError(
        `O valor ${formatCents(valorCents)} é maior que o saldo a receber do atendimento #${osId} (${formatCents(r.saldoCents)}). Confirme o valor com o usuário.`,
      );
    }
    const cliente = r.cliente || 'Cliente não informado';

    const linhas = [
      'Confirma registrar este recebimento?',
      '',
      `Cliente: ${cliente}`,
      `Atendimento: OS #${osId}`,
      `Total do atendimento: ${formatCents(r.totalCents)}`,
      `Já recebido: ${formatCents(r.recebidoCents)}`,
      `Valor a receber agora: ${formatCents(valorCents)}`,
      `Saldo após o pagamento: ${formatCents(r.saldoCents - valorCents)}`,
      `Forma de pagamento: ${forma}`,
      `Data do pagamento: ${isoToBR(dataPagamento)}`,
    ];
    return criar(
      ctx,
      'registrar_recebimento',
      {
        osId,
        cliente,
        forma,
        dataPagamento,
        valorCents,
        // situação confirmada pela usuária: se mudar até o clique, nada é enviado
        totalCents: r.totalCents,
        recebidoCents: r.recebidoCents,
        saldoCents: r.saldoCents,
      },
      linhas,
    );
  }

  async function prepararEstorno(args, ctx) {
    const osId = parseId(args.os_id, 'os_id');
    const lancamentoId = parseId(args.lancamento_id, 'lancamento_id');

    const bruto = await mapos.getRecebimentos(osId);
    if (!bruto) throw new ValidationError(`Não encontrei o atendimento #${osId}.`);
    const r = lerRecebimentos(bruto);
    if (!r) throw new ValidationError(`O Map-OS não devolveu os valores de recebimento do atendimento #${osId}.`);
    const pagamento = lerPagamento(r.historico, lancamentoId);
    if (!pagamento || pagamento.valorCents === null) {
      throw new ValidationError(`O recebimento #${lancamentoId} não está no histórico do atendimento #${osId}. Confira com ver_recebimentos.`);
    }
    if (pagamento.estornado) throw new ValidationError(`O recebimento #${lancamentoId} do atendimento #${osId} já foi estornado. Avise a usuária; nada a fazer.`);
    if (r.statusOs === 'Cancelado') {
      throw new ValidationError(`O atendimento #${osId} está cancelado e o recebimento não pode ser estornado pelo bot. Avise que deve ser feito pelo Map-OS.`);
    }
    const cliente = r.cliente || 'Cliente não informado';
    const recebidoDepois = r.recebidoCents - pagamento.valorCents;

    const linhas = [
      'Confirma ESTORNAR este recebimento?',
      '',
      `Cliente: ${cliente}`,
      `Atendimento: OS #${osId}`,
      `Recebimento a estornar: ${formatCents(pagamento.valorCents)} (${pagamento.forma}, ${isoToBR(pagamento.data)})`,
      `Total do atendimento: ${formatCents(r.totalCents)}`,
      `Recebido após o estorno: ${formatCents(recebidoDepois)}`,
      `Saldo após o estorno: ${formatCents(Math.max(0, r.totalCents - recebidoDepois))}`,
      'O registro continua no histórico, marcado como estornado.',
    ];
    return criar(
      ctx,
      'estornar_recebimento',
      {
        osId,
        lancamentoId,
        cliente,
        forma: pagamento.forma,
        data: pagamento.data,
        valorCents: pagamento.valorCents,
        // situação confirmada pela usuária: se mudar até o clique, nada é enviado
        totalCents: r.totalCents,
        recebidoCents: r.recebidoCents,
        saldoCents: r.saldoCents,
      },
      linhas,
    );
  }

  async function prepararAnotacao(args, ctx) {
    const osId = parseId(args.os_id, 'os_id');
    const texto = parseTexto(args.texto, 'texto', { max: 500, obrigatorio: true });
    const bruto = await mapos.getRecebimentos(osId);
    if (!bruto) throw new ValidationError(`Não encontrei o atendimento #${osId}.`);
    const r = lerRecebimentos(bruto);
    const status = r?.statusOs || String(bruto.status_os ?? '');
    if (status === 'Cancelado' || status === 'Faturado' || r?.legado) {
      throw new ValidationError(`O atendimento #${osId} está fechado (${r?.legado ? 'faturado no fluxo anterior' : status.toLowerCase()}) e não aceita anotações pelo bot. Avise que deve ser feito pelo Map-OS.`);
    }
    const cliente = r?.cliente || bruto.cliente || '';
    return criar(ctx, 'adicionar_anotacao', { osId, texto, cliente }, [
      'Confirma adicionar esta anotação?',
      '',
      `Cliente: ${cliente || '—'}`,
      `Atendimento: OS #${osId}`,
      `Anotação: ${texto}`,
    ]);
  }

  async function prepararAgendamento(args, ctx) {
    const osId = parseId(args.os_id, 'os_id');
    const data = parseDataISO(args.data, 'data');
    if (!data) throw new ValidationError('data é obrigatória (YYYY-MM-DD).');
    const horario = parseHorario(args.horario, 'horario');
    if (!horario) throw new ValidationError('horario é obrigatório (HH:MM).');
    let duracaoMin = null;
    if (args.duracao_min !== undefined && args.duracao_min !== null && args.duracao_min !== '') {
      duracaoMin = Number(args.duracao_min);
      if (!Number.isInteger(duracaoMin) || duracaoMin < 1 || duracaoMin > 1440) throw new ValidationError('duracao_min deve ser de 1 a 1440 minutos.');
    }
    const bruto = await mapos.getRecebimentos(osId);
    if (!bruto) throw new ValidationError(`Não encontrei o atendimento #${osId}.`);
    const r = lerRecebimentos(bruto);
    const status = r?.statusOs || String(bruto.status_os ?? '');
    if (status === 'Cancelado') throw new ValidationError(`O atendimento #${osId} está cancelado e não pode ser agendado.`);
    const cliente = r?.cliente || bruto.cliente || '';
    return criar(ctx, 'agendar_atendimento', { osId, data, horario, duracaoMin, cliente }, [
      'Confirma reservar este horário na agenda?',
      '',
      `Cliente: ${cliente || '—'}`,
      `Atendimento: OS #${osId}`,
      `Data: ${isoToBR(data)} (${diaSemana(data)}) às ${horario}`,
      `Duração: ${duracaoMin ? `${duracaoMin} min` : 'a dos serviços da OS'}`,
    ]);
  }

  async function prepararStatus(args, ctx) {
    const osId = parseId(args.os_id, 'os_id');
    const pedido = typeof args.status === 'string' ? semAcento(args.status) : '';
    const status = STATUS_OS.find((s) => semAcento(s) === pedido);
    if (!status) throw new ValidationError(`Status inválido. Opções: ${STATUS_OS.join(', ')}. Cancelar e faturar não são feitos pelo bot.`);

    const bruto = await mapos.getRecebimentos(osId);
    if (!bruto) throw new ValidationError(`Não encontrei o atendimento #${osId}.`);
    const r = lerRecebimentos(bruto);
    const atual = r?.statusOs || String(bruto.status_os ?? '');
    if (r?.legado) {
      throw new ValidationError(`O atendimento #${osId} foi faturado no fluxo anterior e o status não pode ser mudado pelo bot. Avise que deve ser feito pelo Map-OS.`);
    }
    if (['Cancelado', 'Faturado'].includes(atual)) {
      throw new ValidationError(`O atendimento #${osId} está ${atual.toLowerCase()} e o status não pode ser mudado pelo bot. Avise que deve ser feito pelo Map-OS.`);
    }
    if (atual === status) throw new ValidationError(`O atendimento #${osId} já está como ${status}. Avise a usuária; nada a fazer.`);

    const linhas = [
      'Confirma mudar o status deste atendimento?',
      '',
      `Cliente: ${r?.cliente || bruto.cliente || '—'}`,
      `Atendimento: OS #${osId}`,
      `Status: ${atual || '—'} → ${status}`,
    ];
    return criar(ctx, 'atualizar_status', { osId, status, anterior: atual, cliente: r?.cliente || bruto.cliente || '' }, linhas);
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

  async function prepararInsumos(args, ctx) {
    const osId = parseId(args.os_id, 'os_id');
    let bruto;
    try {
      bruto = await mapos.getInsumosPadrao(osId);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 403 || e.status === 409)) {
        throw new ValidationError(`Não dá para baixar os insumos padrão da OS #${osId} pelo bot: ${e.message} Avise a usuária; dá para conferir pela tela de custos da OS.`);
      }
      throw e;
    }
    if (!bruto) throw new ValidationError(`Não encontrei o atendimento #${osId}.`);
    const d = lerInsumos(bruto);
    if (!d) throw new ValidationError(`O Map-OS não devolveu a prévia dos insumos do atendimento #${osId}.`);
    const motivos = motivosSemBaixa(d);
    if (!d.consumidos.length) {
      return { content: resultado({ os_id: osId, aviso: `Nada a baixar na OS #${osId}${motivos ? ` (${motivos})` : ''}. Avise a usuária; nada foi feito.` }) };
    }
    const linhas = [
      'Confirma baixar do estoque os insumos padrão deste atendimento?',
      '',
      `Cliente: ${d.cliente || '—'}`,
      `Atendimento: OS #${osId}`,
      'Insumos a baixar:',
      ...d.consumidos.map((c) => `- ${c.insumo}: ${c.quantidade} (${formatCents(c.custoCents)})`),
      `Custo estimado: ${formatCents(d.custoCents)}`,
      ...(motivos ? [`Não baixa nada: ${motivos}`] : []),
      'O valor cobrado e o financeiro não mudam.',
    ];
    return criar(ctx, 'baixar_insumos_padrao', { osId, cliente: d.cliente }, linhas);
  }

  function criar(ctx, kind, payload, linhas) {
    const actionId = pending.create({ chatId: ctx.chatId, userId: ctx.userId, kind, payload });
    const minutos = Math.round(pending.ttlMs / 60_000);
    const text = [...linhas, '', `Válido por ${minutos} minutos.`].join('\n');
    return { content: AGUARDANDO_CONFIRMACAO, confirmation: { actionId, text, linhas } };
  }

  const handlers = {
    buscar_clientes: async (a) => ({ content: await buscarClientes(a) }),
    buscar_servicos: async (a) => ({ content: await buscarServicos(a) }),
    listar_lancamentos: async (a) => ({ content: await listarLancamentos(a) }),
    listar_agenda: async (a) => ({ content: await listarAgenda(a) }),
    listar_atendimentos: async (a) => ({ content: await listarAtendimentos(a) }),
    ver_recebimentos: async (a) => ({ content: await verRecebimentos(a) }),
    registrar_recebimento: prepararRecebimento,
    estornar_recebimento: prepararEstorno,
    criar_os: prepararCriarOs,
    criar_cliente: prepararCriarCliente,
    atualizar_status: prepararStatus,
    adicionar_anotacao: prepararAnotacao,
    agendar_atendimento: prepararAgendamento,
    baixar_lancamento: prepararBaixa,
    baixar_insumos_padrao: prepararInsumos,
  };

  return {
    definitions: toolDefinitions,

    /**
     * Executa uma tool do modelo. Ferramentas de escrita NUNCA chamam escrita na API:
     * só validam, consultam e registram uma ação pendente.
     * Retorna { content, confirmation?, falha? }; ValidationError vira conteúdo de erro para o modelo
     * e, numa ferramenta de escrita, também `falha` (o registro que não pôde ser montado).
     */
    async execute(name, args, ctx) {
      const handler = handlers[name];
      if (!handler) return { content: resultado({ erro: `ferramenta desconhecida: ${name}` }) };
      try {
        return await handler(args ?? {}, ctx);
      } catch (e) {
        if (e instanceof ValidationError) {
          return { content: resultado({ erro: e.message }), ...(FERRAMENTAS_DE_LEITURA.has(name) ? {} : { falha: e.message }) };
        }
        throw e;
      }
    },
  };
}
