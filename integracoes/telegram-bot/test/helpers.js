import { createBot } from '../src/bot.js';
import { createMapOsClient } from '../src/mapos.js';

export const BASE = 'https://mapos.test/index.php/api/v1';
export const RAFAELA = 1001;
export const OUTRA_ALLOWED = 1002;
export const INTRUSO = 9999;

export function fakeClock(start = Date.parse('2026-12-14T15:00:00Z')) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => {
    t += ms;
  };
  return now;
}

export function jsonResponse(status, body, headers = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

export function makeJwt(payload) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.sig`;
}

/**
 * fetch falso do Map-OS. `handler(call)` devolve [status, body, headers?] ou undefined (404).
 * call = { method, path, query, body, auth }.
 */
export function createFakeMapOsFetch(handler) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const call = {
      method: init.method ?? 'GET',
      path: u.pathname.replace(new URL(BASE).pathname, ''),
      query: Object.fromEntries(u.searchParams),
      body: init.body ? JSON.parse(init.body) : undefined,
      auth: init.headers?.authorization,
    };
    calls.push(call);
    const r = await handler(call);
    return r ? jsonResponse(r[0], r[1], r[2]) : jsonResponse(404, { status: false, message: 'rota inexistente' });
  };
  fetch.calls = calls;
  fetch.writes = () => calls.filter((c) => c.method !== 'GET' && c.path !== '/login' && c.path !== '/refresh');
  return fetch;
}

export const CLIENTE_API = { idClientes: 12, nomeCliente: 'João da Silva Real', documento: '123', celular: '1199' };
export const SERVICO_API = { idServicos: 5, nome: 'Troca de Tela Premium', descricao: 'Troca de tela', preco: '300.00' };
export const SERVICO2_API = { idServicos: 6, nome: 'Película', descricao: 'Película 3D', preco: '40.50' };
export const LANC_API = {
  id: 45,
  tipo: 'receita',
  descricao: 'Mensalidade manutenção',
  cliente_fornecedor: 'Cliente Real Ltda',
  valor_liquido: '1250.00',
  data_vencimento: '2026-12-10',
  baixado: 0,
  vinculado_a_atendimento: false,
  atendimento_id: null,
};

export const REC_API = {
  os_id: 88,
  cliente: 'Fulana de Tal',
  status_os: 'Aberto',
  total: '230.00',
  recebido: '50.00',
  saldo: '180.00',
  legado: false,
  pode_receber: true,
  historico: [{ id: 3, tipo: 'sinal', valor: '50.00', data: '2026-12-01', forma: 'Pix', estornado: false }],
};
export const REC_DEPOIS = { ...REC_API, recebido: '230.00', saldo: '0.00', historico: [] };
export const AGENDA_API = {
  id: 9,
  os_id: 88,
  cliente: 'Fulana de Tal',
  beneficiario: 'Fulana de Tal',
  titulo: 'Troca de tela',
  tipo: 'Atendimento',
  profissional: 'Rafaela',
  inicio: '2026-12-15 09:30:00',
  fim: '2026-12-15 10:30:00',
};
export const OS_LISTA_API = {
  idOs: 88,
  nomeCliente: 'Fulana de Tal',
  dataInicial: '2026-12-01',
  dataFinal: '2026-12-01',
  status: 'Aberto',
  descricaoProduto: 'Notebook',
  defeito: 'Tela quebrada',
  totalProdutos: '30.00',
  totalServicos: '200.00',
};

export const INSUMOS_API = {
  os_id: 77,
  cliente: 'João da Silva Real',
  previa: false,
  consumidos: [{ insumo_id: 1, insumo: 'Gaze', unidade: 'un', quantidade: '4.000', custo: '8.00' }],
  custo_total: '8.00',
  servicos: [{ item_id: 1, servico_id: 5, servico: 'Troca de Tela Premium', situacao: 'baixado' }],
};

/** Rotas padrão do Map-OS; `over` sobrescreve por "METODO /caminho". */
export function standardHandler(over = {}) {
  return (call) => {
    const key = `${call.method} ${call.path}`;
    if (over[key]) return typeof over[key] === 'function' ? over[key](call) : over[key];
    switch (key) {
      case 'POST /login':
        return [
          200,
          { status: true, result: { access_token: makeJwt({ uid: 7 }), refresh_token: 'ref-1', expires_in: 3600, token_type: 'Bearer' } },
        ];
      case 'GET /clientes/12':
        return [200, { status: true, result: CLIENTE_API }];
      case 'GET /servicos/5':
        return [200, { status: true, result: SERVICO_API }];
      case 'GET /servicos/6':
        return [200, { status: true, result: SERVICO2_API }];
      case 'GET /lancamentos':
        return [200, { status: true, result: { itens: [LANC_API], total: 1 } }];
      case 'GET /lancamentos/45':
        return [200, { status: true, result: LANC_API }];
      case 'GET /os/88/recebimentos':
        return [200, { status: true, result: REC_API }];
      case 'POST /os/88/recebimentos':
        return [201, { status: true, message: 'ok', result: REC_DEPOIS }];
      case 'GET /agenda':
        return [200, { status: true, result: { itens: [AGENDA_API], total: 1 } }];
      case 'GET /os':
        return [200, { status: true, result: [OS_LISTA_API] }];
      case 'POST /os':
        return [201, { status: true, result: { idOs: 77 } }];
      case 'POST /os/77/servicos':
        return [201, { status: true, message: 'ok' }];
      case 'POST /os/77/insumos-padrao':
        return [201, { status: true, message: 'Insumos padrão baixados.', result: INSUMOS_API }];
      case 'POST /lancamentos/45/baixa':
        return [200, { status: true, result: { id: 45, valor_liquido: '1250.00', data_pagamento: '2026-12-14', forma_pgto: 'Pix' } }];
      default:
        return undefined;
    }
  };
}

export function fakeTelegram() {
  const t = {
    sent: [],
    answers: [],
    edits: [],
    async sendMessage(chatId, text, opts = {}) {
      t.sent.push({ chatId, text, replyMarkup: opts.replyMarkup });
    },
    async answerCallbackQuery(id, text) {
      t.answers.push({ id, text });
    },
    async editMessageText(chatId, messageId, text, opts = {}) {
      t.edits.push({ chatId, messageId, text, replyMarkup: opts.replyMarkup });
    },
  };
  return t;
}

/** LLM roteirizado: cada passo é uma `message` ou função (req) => message; `calls` guarda os pedidos. */
export function scriptedLlm(steps) {
  const llm = {
    calls: [],
    async chat(req) {
      llm.calls.push(JSON.parse(JSON.stringify(req)));
      const step = steps[Math.min(llm.calls.length - 1, steps.length - 1)];
      return typeof step === 'function' ? step(req) : step;
    },
  };
  return llm;
}

export const toolCall = (name, args, id = `call_${name}`) => ({
  role: 'assistant',
  content: null,
  tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});

export const finalText = (content) => ({ role: 'assistant', content });

export const msgUpdate = (userId, text, chatId = userId) => ({
  update_id: 1,
  message: { message_id: 10, from: { id: userId }, chat: { id: chatId }, text },
});

export const cbUpdate = (userId, data, { chatId = userId, messageId = 55, text = 'texto original' } = {}) => ({
  update_id: 2,
  callback_query: { id: `cb-${Math.random()}`, from: { id: userId }, data, message: { message_id: messageId, chat: { id: chatId }, text } },
});

export function makeConfig(over = {}) {
  return { allowedUserIds: new Set([RAFAELA, OUTRA_ALLOWED]), timeZone: 'America/Sao_Paulo', tecnicoId: null, ...over };
}

/** Logger que guarda [nivel, mensagem, campos] para inspeção. */
export function captureLogger() {
  const linhas = [];
  const add = (nivel) => (msg, campos) => linhas.push([nivel, msg, campos]);
  return { linhas, info: add('info'), warn: add('warn'), error: add('error') };
}

export function setup({ llmSteps = [finalText('ok')], routes = {}, config = makeConfig(), now = fakeClock(), log, transcriber } = {}) {
  const fetch = createFakeMapOsFetch(standardHandler(routes));
  const mapos = createMapOsClient({
    baseUrl: BASE,
    email: 'bot@x.com',
    password: 'segredo',
    fetch,
    sleep: async () => {},
    tecnicoId: null,
  });
  const telegram = fakeTelegram();
  const llm = scriptedLlm(llmSteps);
  const bot = createBot({ config, telegram, llm, mapos, transcriber, now, log });
  return { bot, telegram, llm, mapos, fetch, now };
}

/** Extrai o callback_data de um botão da última confirmação enviada. */
export function botoes(telegram, indice = -1) {
  const msg = telegram.sent.at(indice);
  const [ok, no] = msg.replyMarkup.inline_keyboard[0];
  return { ok: ok.callback_data, no: no.callback_data };
}
