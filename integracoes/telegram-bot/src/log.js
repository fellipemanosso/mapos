// Logger simples com redação de segredos. Nunca logar tokens, senhas nem stack para o usuário.

export function describeError(e) {
  if (!e) return 'erro desconhecido';
  const partes = [e.name ?? 'Error', e.message ?? String(e)];
  if (e.status) partes.push(`status=${e.status}`);
  if (e.cause?.code) partes.push(`causa=${e.cause.code}`);
  return partes.join(' ');
}

export function createLogger({ secrets = [], sink = console } = {}) {
  const ocultos = secrets.filter((s) => typeof s === 'string' && s.length >= 4);
  const redact = (texto) => ocultos.reduce((acc, s) => acc.split(s).join('***'), texto);
  const emit = (nivel, msg, campos) => {
    const linha = `${new Date().toISOString()} ${nivel} ${msg}${campos ? ' ' + JSON.stringify(campos) : ''}`;
    const fn = nivel === 'error' ? sink.error : nivel === 'warn' ? sink.warn : sink.log;
    fn.call(sink, redact(linha));
  };
  return {
    info: (msg, campos) => emit('info', msg, campos),
    warn: (msg, campos) => emit('warn', msg, campos),
    error: (msg, campos) => emit('error', msg, campos),
  };
}

export const silentLogger = { info() {}, warn() {}, error() {} };
