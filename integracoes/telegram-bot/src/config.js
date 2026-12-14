export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function semBarraFinal(url) {
  return url.replace(/\/+$/, '');
}

export function loadConfig(env = process.env) {
  const erros = [];
  const get = (nome) => (env[nome] ?? '').trim();
  const obrigatorio = (nome) => {
    const v = get(nome);
    if (!v) erros.push(`${nome} é obrigatório`);
    return v;
  };

  const telegramToken = obrigatorio('TELEGRAM_BOT_TOKEN');
  const llmApiKey = obrigatorio('LLM_API_KEY');
  const maposEmail = obrigatorio('MAPOS_EMAIL');
  const maposPassword = obrigatorio('MAPOS_PASSWORD');

  const allowedUserIds = new Set();
  const brutoIds = get('TELEGRAM_ALLOWED_USER_IDS');
  for (const parte of brutoIds.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (/^\d+$/.test(parte)) allowedUserIds.add(Number(parte));
    else erros.push(`TELEGRAM_ALLOWED_USER_IDS contém um id inválido (use apenas números): "${parte}"`);
  }
  if (allowedUserIds.size === 0 && !erros.some((e) => e.startsWith('TELEGRAM_ALLOWED_USER_IDS'))) {
    erros.push('TELEGRAM_ALLOWED_USER_IDS é obrigatório (ao menos um id numérico de usuário do Telegram)');
  }

  let maposApiUrl = obrigatorio('MAPOS_API_URL');
  if (maposApiUrl) {
    maposApiUrl = semBarraFinal(maposApiUrl);
    try {
      const u = new URL(maposApiUrl);
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname))) {
        erros.push('MAPOS_API_URL deve usar HTTPS (http só é aceito para localhost)');
      }
    } catch {
      erros.push('MAPOS_API_URL não é uma URL válida');
    }
  }

  let tecnicoId = null;
  const brutoTecnico = get('MAPOS_TECNICO_ID');
  if (brutoTecnico) {
    if (/^\d+$/.test(brutoTecnico) && Number(brutoTecnico) > 0) tecnicoId = Number(brutoTecnico);
    else erros.push('MAPOS_TECNICO_ID deve ser um número inteiro positivo');
  }

  const timeZone = get('BOT_TIMEZONE') || 'America/Sao_Paulo';
  try {
    new Intl.DateTimeFormat('en', { timeZone });
  } catch {
    erros.push(`BOT_TIMEZONE inválido: ${timeZone}`);
  }

  if (erros.length) throw new ConfigError(erros.join('\n'));

  return {
    telegramToken,
    allowedUserIds,
    maposApiUrl,
    maposEmail,
    maposPassword,
    tecnicoId,
    llmBaseUrl: semBarraFinal(get('LLM_BASE_URL') || 'https://api.openai.com/v1'),
    llmApiKey,
    llmModel: get('LLM_MODEL') || 'gpt-4.1-mini',
    timeZone,
    pendingFile: get('BOT_PENDING_FILE'),
  };
}
