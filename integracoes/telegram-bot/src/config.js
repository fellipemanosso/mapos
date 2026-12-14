import { dirname, join } from 'node:path';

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

  const notifyUserIds = new Set();
  for (const parte of get('BOT_NOTIFY_USER_IDS').split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!/^\d+$/.test(parte)) erros.push(`BOT_NOTIFY_USER_IDS contém um id inválido (use apenas números): "${parte}"`);
    else if (!allowedUserIds.has(Number(parte))) erros.push(`BOT_NOTIFY_USER_IDS: o id ${parte} não está em TELEGRAM_ALLOWED_USER_IDS`);
    else notifyUserIds.add(Number(parte));
  }
  const adminUserIds = new Set();
  for (const parte of get('BOT_ADMIN_USER_IDS').split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!/^\d+$/.test(parte)) erros.push(`BOT_ADMIN_USER_IDS contém um id inválido (use apenas números): "${parte}"`);
    else if (!allowedUserIds.has(Number(parte))) erros.push(`BOT_ADMIN_USER_IDS: o id ${parte} não está em TELEGRAM_ALLOWED_USER_IDS`);
    else adminUserIds.add(Number(parte));
  }
  const resumoHora = get('BOT_RESUMO_HORA') || '07:30';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(resumoHora)) erros.push('BOT_RESUMO_HORA deve ser HH:MM (ex.: 07:30)');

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

  const pendingFile = get('BOT_PENDING_FILE');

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
    transcribeModel: get('OPENAI_TRANSCRIBE_MODEL') || 'gpt-4o-mini-transcribe',
    timeZone,
    pendingFile,
    // padrão: ao lado do arquivo de pendentes; sem nenhum dos dois, o histórico fica só em memória
    historyFile: get('BOT_HISTORY_FILE') || (pendingFile ? join(dirname(pendingFile), 'historico.json') : ''),
    adminUserIds,
    notifyUserIds,
    resumoHora,
    remindersFile: get('BOT_REMINDERS_FILE'),
  };
}
