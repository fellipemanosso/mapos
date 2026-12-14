import { Buffer } from 'node:buffer';
import { monitorMudo } from './alertas.js';
import { silentLogger } from './log.js';
import { sleep as sleepPadrao } from './util.js';

export class ApiError extends Error {
  /**
   * kind: 'http' (a API respondeu com erro), 'network' (sem resposta: resultado de escrita incerto),
   *       'auth' (falha de login).
   */
  constructor(message, { status = 0, kind = 'http' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.kind = kind;
  }
}

const MAX_RETRY_AFTER_S = 30;

function retryAfterMs(headers) {
  const bruto = headers.get('retry-after');
  let segundos = Number(bruto);
  if (!bruto || !Number.isFinite(segundos)) {
    const data = bruto ? Date.parse(bruto) : NaN;
    segundos = Number.isNaN(data) ? 1 : Math.max(0, (data - Date.now()) / 1000);
  }
  return Math.min(Math.max(segundos, 0), MAX_RETRY_AFTER_S) * 1000;
}

function userIdFromLogin(result) {
  const direto =
    result.usuario?.idUsuarios ?? result.user?.id ?? result.idUsuarios ?? result.usuarios_id ?? result.user_id ?? result.id;
  if (Number(direto) > 0) return Number(direto);
  // O login do Map-OS não devolve o id, mas o access_token (JWT) carrega `uid`.
  try {
    const payload = JSON.parse(Buffer.from(String(result.access_token).split('.')[1], 'base64url').toString('utf8'));
    const uid = Number(payload.uid ?? payload.data?.uid);
    return uid > 0 ? uid : null;
  } catch {
    return null;
  }
}

export function createMapOsClient({
  baseUrl,
  email,
  password,
  tecnicoId = null,
  fetch: fetchFn = globalThis.fetch,
  sleep = (ms) => sleepPadrao(ms),
  log = silentLogger,
  timeoutMs = 20_000,
  monitor = monitorMudo,
}) {
  let access = null;
  let refresh = null;
  let userId = null;
  let renewing = null;

  async function rawFetch(method, path, { query, body, token } = {}) {
    const url = new URL(baseUrl + path);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
    const headers = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token) headers.authorization = `Bearer ${token}`;
    try {
      const res = await fetchFn(url.toString(), {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const texto = await res.text();
      let data = null;
      try {
        data = texto ? JSON.parse(texto) : null;
      } catch {
        data = null;
      }
      return { status: res.status, headers: res.headers, data };
    } catch (e) {
      log.warn('falha de rede no Map-OS', { metodo: method, caminho: path, erro: e?.name, causa: e?.cause?.code });
      throw new ApiError('Não consegui falar com o Map-OS (falha de rede).', { kind: 'network' });
    }
  }

  // 429: espera Retry-After (máx. 30 s) e tenta uma única vez de novo.
  // Saúde para os alertas: rede, 5xx e 429 persistente são falhas; qualquer outra resposta mostra que o
  // Map-OS está de pé. Login e refresh são avaliados em `login` (recusa de credencial é fatal).
  async function send(method, path, opts) {
    let res;
    try {
      res = await rawFetch(method, path, opts);
      if (res.status === 429) {
        await sleep(retryAfterMs(res.headers));
        res = await rawFetch(method, path, opts);
      }
    } catch (e) {
      monitor.falha('falha de rede');
      throw e;
    }
    if (res.status >= 500 || res.status === 429) monitor.falha(`HTTP ${res.status}`);
    else if (path !== '/login' && path !== '/refresh') monitor.ok();
    return res;
  }

  function guardarSessao(result) {
    access = result.access_token;
    refresh = result.refresh_token ?? null;
  }

  async function login() {
    const res = await send('POST', '/login', { body: { email, password } });
    const result = res.data?.result;
    if (res.status < 200 || res.status >= 300 || !result?.access_token) {
      if (res.status < 500 && res.status !== 429) monitor.falha(`login recusado (HTTP ${res.status})`, { fatal: true });
      throw new ApiError(res.data?.message || `Falha no login do Map-OS (HTTP ${res.status}).`, {
        status: res.status,
        kind: 'auth',
      });
    }
    monitor.ok();
    guardarSessao(result);
    userId = userIdFromLogin(result) ?? userId;
  }

  async function doRenew() {
    if (refresh) {
      const usado = refresh;
      refresh = null; // uso único: nunca reutilizar
      const res = await send('POST', '/refresh', { body: { refresh_token: usado } });
      const result = res.data?.result;
      if (res.status >= 200 && res.status < 300 && result?.access_token) {
        guardarSessao(result);
        return;
      }
      log.info('refresh recusado; fazendo novo login');
    }
    await login();
  }

  // Single-flight: chamadas paralelas compartilham a mesma renovação.
  function renew(tokenFalho) {
    if (renewing) return renewing;
    if (tokenFalho && access && access !== tokenFalho) return Promise.resolve(); // já renovado por outra chamada
    renewing = doRenew().finally(() => {
      renewing = null;
    });
    return renewing;
  }

  async function ensureToken() {
    if (!access) await renew(null);
    return access;
  }

  async function call(method, path, opts = {}) {
    let reautenticou = false;
    for (;;) {
      const token = await ensureToken();
      const res = await send(method, path, { ...opts, token });
      // 401 sempre renova. 403 só em leitura: em escrita costuma ser recusa real (permissão, OS fechada) e
      // repetir um POST não deve acontecer sem necessidade.
      const tokenRecusado = res.status === 401 || (res.status === 403 && method === 'GET');
      if (tokenRecusado && !reautenticou) {
        reautenticou = true;
        await renew(token);
        continue;
      }
      return res;
    }
  }

  async function api(method, path, opts) {
    const res = await call(method, path, opts);
    if (res.status >= 200 && res.status < 300) return res.data ?? {};
    const msg =
      res.status === 429
        ? 'O Map-OS pediu para aguardar (muitas requisições). Tente de novo em instantes.'
        : res.data?.message || `O Map-OS respondeu HTTP ${res.status}.`;
    throw new ApiError(msg, { status: res.status });
  }

  async function porId(caminho) {
    let d;
    try {
      d = await api('GET', caminho);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
    return d.status === false || !d.result ? null : d.result;
  }

  const lista = (d) => (Array.isArray(d.result) ? d.result : []);

  async function listarLancamentos({ search, status, tipo = 'receita', perPage = 15, page } = {}) {
    const d = await api('GET', '/lancamentos', { query: { search, status, tipo, perPage, page } });
    const itens = Array.isArray(d.result?.itens) ? d.result.itens : [];
    return { itens, total: Number(d.result?.total ?? itens.length) };
  }

  return {
    /** Garante sessão válida (usado na inicialização para falhar cedo). */
    async connect() {
      await ensureToken();
    },

    async getTecnicoId() {
      if (tecnicoId) return tecnicoId;
      await ensureToken();
      if (userId) return userId;
      throw new Error('MAPOS_TECNICO_ID não definido e o id do usuário da API não veio no login.');
    },

    async buscarClientes(search, perPage = 10) {
      return lista(await api('GET', '/clientes', { query: { search, perPage } }));
    },
    getCliente: (id) => porId(`/clientes/${id}`),
    /** Dependentes (menores) de um cliente responsável (GET /clientes/{id}/dependentes). */
    async listarDependentes(clienteId) {
      return lista(await api('GET', `/clientes/${clienteId}/dependentes`));
    },
    /** Cadastra um dependente (POST /clientes/{id}/dependentes). Uma única tentativa, sem retry. */
    async criarDependente(clienteId, body) {
      return (await api('POST', `/clientes/${clienteId}/dependentes`, { body })).result ?? {};
    },
    /** Cadastra um cliente (POST /clientes). Uma única tentativa, sem retry. */
    async criarCliente(body) {
      return (await api('POST', '/clientes', { body })).result ?? {};
    },

    async buscarServicos(search, perPage = 10) {
      return lista(await api('GET', '/servicos', { query: { search, perPage } }));
    },
    getServico: (id) => porId(`/servicos/${id}`),

    listarLancamentos,

    /** Agenda (GET /agenda). Sem de/ate a API usa a semana padrão (hoje + 6 dias). */
    async listarAgenda({ de, ate, search } = {}) {
      const d = await api('GET', '/agenda', { query: { de, ate, search } });
      const itens = Array.isArray(d.result?.itens) ? d.result.itens : [];
      return { itens, total: Number(d.result?.total ?? itens.length) };
    },

    /** Reserva o horário de uma OS na agenda (POST /agenda). Uma única tentativa, sem retry. */
    async reservarAgenda(body) {
      return (await api('POST', '/agenda', { body })).result ?? {};
    },

    /** Atendimentos (OS) já registrados (GET /os). `from`/`to` em dd/mm/YYYY. Vazio ou status:false => []. */
    async listarAtendimentos({ search, from, to, status, perPage } = {}) {
      return lista(await api('GET', '/os', { query: { search, from, to, status, perPage } }));
    },

    /** Situação de recebimentos de uma OS (GET /os/{id}/recebimentos); null se a OS não existir. */
    getRecebimentos: (osId) => porId(`/os/${osId}/recebimentos`),

    /** Adiciona uma anotação à OS (POST /os/{id}/anotacoes). Uma única tentativa, sem retry. */
    async adicionarAnotacaoOs(osId, anotacao) {
      return (await api('POST', `/os/${osId}/anotacoes`, { body: { anotacao } })).result ?? {};
    },

    /** Muda só o status da OS (POST /os/{id}/status). Uma única tentativa, sem retry. */
    async atualizarStatusOs(osId, status) {
      return (await api('POST', `/os/${osId}/status`, { body: { status } })).result ?? {};
    },

    /** Registra um recebimento (POST /os/{id}/recebimentos). Uma única tentativa, sem retry. */
    async registrarRecebimento(osId, body) {
      return (await api('POST', `/os/${osId}/recebimentos`, { body })).result ?? {};
    },

    /** Estorna um recebimento (POST /os/{id}/recebimentos/{lancamentoId}/estorno). Uma única tentativa, sem retry. */
    async estornarRecebimento(osId, lancamentoId) {
      return (await api('POST', `/os/${osId}/recebimentos/${lancamentoId}/estorno`)).result ?? {};
    },

    /**
     * Prévia dos insumos padrão da OS (GET /os/{id}/insumos-padrao): o que seria baixado e o custo.
     * null se a OS não existir; 403/409 viram ApiError (sem permissão, cancelada, falta de estoque).
     */
    getInsumosPadrao: (osId) => porId(`/os/${osId}/insumos-padrao`),

    /** Baixa os insumos padrão dos serviços da OS (POST /os/{id}/insumos-padrao). Uma única tentativa, sem retry. */
    async baixarInsumosPadrao(osId) {
      return (await api('POST', `/os/${osId}/insumos-padrao`)).result ?? {};
    },

    /** Busca fresca de um lançamento por id (GET /lancamentos/{id}); null se não existir. */
    getLancamento: (id) => porId(`/lancamentos/${id}`),

    async criarOs(body) {
      return (await api('POST', '/os', { body })).result ?? {};
    },
    async adicionarServicoOs(idOs, body) {
      return (await api('POST', `/os/${idOs}/servicos`, { body })).result ?? {};
    },
    async baixarLancamento(id, body) {
      return (await api('POST', `/lancamentos/${id}/baixa`, { body })).result ?? {};
    },
  };
}
