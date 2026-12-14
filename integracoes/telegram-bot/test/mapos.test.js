import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, createMapOsClient } from '../src/mapos.js';
import { BASE, createFakeMapOsFetch, jsonResponse, makeJwt } from './helpers.js';

const sessao = (n) => [
  200,
  { status: true, result: { access_token: makeJwt({ uid: 7, n }), refresh_token: `ref-${n}`, expires_in: 3600 } },
];

function client(handler, extra = {}) {
  const fetch = createFakeMapOsFetch(handler);
  const sleeps = [];
  const c = createMapOsClient({
    baseUrl: BASE,
    email: 'a@b.c',
    password: 'pw',
    fetch,
    sleep: async (ms) => sleeps.push(ms),
    ...extra,
  });
  return { c, fetch, sleeps };
}

test('login único mesmo com chamadas paralelas; envia Bearer', async () => {
  const { c, fetch } = client((call) => {
    if (call.path === '/login') return sessao(1);
    return [200, { status: true, result: [{ idClientes: 1 }] }];
  });
  await Promise.all([c.buscarClientes('a'), c.buscarClientes('b'), c.buscarClientes('c')]);
  assert.equal(fetch.calls.filter((x) => x.path === '/login').length, 1);
  assert.ok(fetch.calls.filter((x) => x.path === '/clientes').every((x) => x.auth?.startsWith('Bearer ')));
});

test('401 em chamadas paralelas: refresh single-flight (uma só chamada) e retry', async () => {
  let refreshes = 0;
  let renovado = false;
  const { c, fetch } = client((call) => {
    if (call.path === '/login') return sessao(1);
    if (call.path === '/refresh') {
      refreshes++;
      assert.equal(call.body.refresh_token, 'ref-1');
      renovado = true;
      return sessao(2);
    }
    // o token antigo (n=1) é rejeitado; o renovado funciona
    if (!renovado) return [401, { status: false, message: 'Token expirado' }];
    return [200, { status: true, result: [{ idClientes: 1 }] }];
  });
  const rs = await Promise.all([c.buscarClientes('a'), c.buscarClientes('b'), c.buscarClientes('c')]);
  assert.equal(refreshes, 1);
  assert.deepEqual(rs, [[{ idClientes: 1 }], [{ idClientes: 1 }], [{ idClientes: 1 }]]);
  assert.equal(fetch.calls.filter((x) => x.path === '/login').length, 1);
});

test('refresh token é de uso único: o novo é guardado e usado no refresh seguinte', async () => {
  const usados = [];
  let fase = 0;
  const { c } = client((call) => {
    if (call.path === '/login') return sessao(1);
    if (call.path === '/refresh') {
      usados.push(call.body.refresh_token);
      return sessao(usados.length + 1);
    }
    // cada token só vale para uma chamada; a próxima sempre dá 401 até renovar
    const n = JSON.parse(Buffer.from(call.auth.split('.')[1], 'base64url')).n;
    return n === fase + 1 ? [200, { status: true, result: [] }] : [401, { status: false }];
  });
  await c.buscarClientes('a'); // token n=1 ok
  fase = 1; // agora só n=2 vale
  await c.buscarClientes('b');
  fase = 2; // agora só n=3 vale
  await c.buscarClientes('c');
  assert.deepEqual(usados, ['ref-1', 'ref-2']);
});

test('refresh recusado cai para novo login', async () => {
  let logins = 0;
  let renovado = false;
  const { c, fetch } = client((call) => {
    if (call.path === '/login') {
      logins++;
      renovado = logins > 1;
      return sessao(logins);
    }
    if (call.path === '/refresh') return [401, { status: false, message: 'refresh inválido' }];
    return renovado ? [200, { status: true, result: [] }] : [403, { status: false, message: 'Token inválido' }];
  });
  assert.deepEqual(await c.buscarClientes('x'), []);
  assert.equal(logins, 2);
  assert.equal(fetch.calls.filter((x) => x.path === '/refresh').length, 1);
});

test('401 persistente: tenta renovar uma vez só e devolve o erro', async () => {
  const { c, fetch } = client((call) => {
    if (call.path === '/login') return sessao(1);
    if (call.path === '/refresh') return sessao(2);
    return [401, { status: false, message: 'Você não está autorizado' }];
  });
  await assert.rejects(c.buscarClientes('x'), (e) => e instanceof ApiError && e.status === 401 && /autorizado/.test(e.message));
  assert.equal(fetch.calls.filter((x) => x.path === '/clientes').length, 2);
});

test('429: espera Retry-After (limitado a 30s) e tenta uma vez', async () => {
  let n = 0;
  const { c, sleeps } = client((call) => {
    if (call.path === '/login') return sessao(1);
    return ++n === 1 ? [429, { status: false }, { 'retry-after': '120' }] : [200, { status: true, result: [{ idClientes: 3 }] }];
  });
  assert.deepEqual(await c.buscarClientes('x'), [{ idClientes: 3 }]);
  assert.deepEqual(sleeps, [30_000]);
});

test('429: respeita Retry-After pequeno e desiste após uma nova tentativa', async () => {
  let n = 0;
  const { c, sleeps } = client((call) => {
    if (call.path === '/login') return sessao(1);
    n++;
    return [429, { status: false }, { 'retry-after': '2' }];
  });
  await assert.rejects(c.buscarClientes('x'), (e) => e.status === 429);
  assert.equal(n, 2);
  assert.deepEqual(sleeps, [2000]);
});

test('listas vazias: HTTP 200 com status:false e result:null viram []', async () => {
  const { c } = client((call) => {
    if (call.path === '/login') return sessao(1);
    return [200, { status: false, result: null }];
  });
  assert.deepEqual(await c.buscarClientes('x'), []);
  assert.deepEqual(await c.buscarServicos('x'), []);
  assert.deepEqual(await c.listarLancamentos({ status: 'pendente' }), { itens: [], total: 0 });
  assert.equal(await c.getCliente(99), null);
});

test('id do técnico: MAPOS_TECNICO_ID tem prioridade; senão vem do JWT do login', async () => {
  const h = (call) => (call.path === '/login' ? sessao(1) : undefined);
  assert.equal(await client(h).c.getTecnicoId(), 7);
  assert.equal(await client(h, { tecnicoId: 42 }).c.getTecnicoId(), 42);
});

test('falha de rede vira ApiError kind=network e não repete a chamada', async () => {
  let n = 0;
  const fetch = async (url) => {
    if (url.endsWith('/login')) return jsonResponse(...sessao(1));
    n++;
    throw new TypeError('fetch failed');
  };
  const c = createMapOsClient({ baseUrl: BASE, email: 'a', password: 'b', fetch, sleep: async () => {} });
  await assert.rejects(c.criarOs({}), (e) => e instanceof ApiError && e.kind === 'network');
  assert.equal(n, 1);
});

test('403 em escrita (recusa real) não é repetido; 403 em leitura renova a sessão', async () => {
  const { c, fetch } = client((call) => {
    if (call.path === '/login') return sessao(1);
    if (call.path === '/refresh') return sessao(2);
    return [403, { status: false, message: 'OS finalizada' }];
  });
  await assert.rejects(c.adicionarServicoOs(1, {}), (e) => e.status === 403 && e.message === 'OS finalizada');
  assert.equal(fetch.calls.filter((x) => x.path === '/os/1/servicos').length, 1);
  assert.equal(fetch.calls.filter((x) => x.path === '/refresh').length, 0);
  await assert.rejects(c.buscarClientes('x'), (e) => e.status === 403);
  assert.equal(fetch.calls.filter((x) => x.path === '/clientes').length, 2);
});

test('getLancamento: 404 vira null; sucesso devolve o item', async () => {
  const { c } = client((call) => {
    if (call.path === '/login') return sessao(1);
    if (call.path === '/lancamentos/1') return [200, { status: true, result: { id: 1 } }];
    return [404, { status: false, message: 'Lançamento não encontrado.' }];
  });
  assert.deepEqual(await c.getLancamento(1), { id: 1 });
  assert.equal(await c.getLancamento(2), null);
});
