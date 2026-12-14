import { createTranscriber } from './audio.js';
import { createAlerts } from './alertas.js';
import { ConfigError, loadConfig } from './config.js';
import { createBot } from './bot.js';
import { createReminders } from './lembretes.js';
import { createLlmClient } from './llm.js';
import { createLogger, describeError } from './log.js';
import { ApiError, createMapOsClient } from './mapos.js';
import { runPolling } from './poller.js';
import { createTelegramClient } from './telegram.js';
import { sleep } from './util.js';

const ESPERA_SHUTDOWN_MS = 15_000;
const NOVA_TENTATIVA_LOGIN_MS = 60_000;
// credencial recusada não se resolve sozinha: espera mais para não esbarrar no limite de tentativas de login
const NOVA_TENTATIVA_LOGIN_RECUSADO_MS = 15 * 60_000;

async function main() {
  try {
    process.loadEnvFile();
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }

  let config;
  try {
    config = loadConfig(process.env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    console.error(`Configuração inválida:\n${e.message}`);
    process.exit(1);
  }

  const log = createLogger({
    secrets: [config.telegramToken, config.llmApiKey, config.maposPassword],
  });

  const telegram = createTelegramClient({ token: config.telegramToken });
  const alertas = createAlerts({ telegram, adminIds: config.adminUserIds, log });
  const mapos = createMapOsClient({
    baseUrl: config.maposApiUrl,
    email: config.maposEmail,
    password: config.maposPassword,
    tecnicoId: config.tecnicoId,
    log,
    monitor: alertas.monitor('mapos'),
  });
  const llm = createLlmClient({
    baseUrl: config.llmBaseUrl,
    apiKey: config.llmApiKey,
    model: config.llmModel,
    monitor: alertas.monitor('llm'),
  });
  const transcriber = createTranscriber({ baseUrl: config.llmBaseUrl, apiKey: config.llmApiKey, model: config.transcribeModel });
  const bot = createBot({ config, telegram, llm, mapos, transcriber, log });

  const lembretes = createReminders({ config, telegram, mapos, memory: bot.memory, log });
  const abort = new AbortController();

  // Map-OS fora do ar ou login recusado não derruba o bot (reiniciar em laço só repetiria a falha sem
  // avisar ninguém): tenta de novo periodicamente e o monitor alerta os administradores.
  // Erro que não é da API (ex.: falta MAPOS_TECNICO_ID) é configuração: encerra.
  (async () => {
    while (!abort.signal.aborted) {
      try {
        await mapos.connect();
        const tecnico = await mapos.getTecnicoId();
        log.info('login no Map-OS ok', { tecnicoId: tecnico });
        return;
      } catch (e) {
        if (!(e instanceof ApiError)) {
          log.error('não foi possível iniciar a sessão no Map-OS', { erro: describeError(e) });
          process.exit(1);
        }
        const recusado = e.kind === 'auth' && e.status > 0 && e.status < 500 && e.status !== 429;
        const espera = recusado ? NOVA_TENTATIVA_LOGIN_RECUSADO_MS : NOVA_TENTATIVA_LOGIN_MS;
        log.error(`não foi possível iniciar a sessão no Map-OS; nova tentativa em ${espera / 60_000} min`, { erro: describeError(e) });
        await sleep(espera, abort.signal);
      }
    }
  })();

  let relogio;
  if (lembretes.enabled) {
    relogio = setInterval(() => lembretes.tick(), 60_000);
    lembretes.tick();
  }
  const emAndamento = new Set();
  const encerrar = (sinal) => {
    if (abort.signal.aborted) return;
    log.info(`recebido ${sinal}; encerrando`);
    abort.abort();
    if (relogio) clearInterval(relogio);
  };
  process.on('SIGINT', () => encerrar('SIGINT'));
  process.on('SIGTERM', () => encerrar('SIGTERM'));

  log.info('bot iniciado', {
    usuariosPermitidos: config.allowedUserIds.size,
    modelo: config.llmModel,
    lembretes: lembretes.enabled,
    administradores: config.adminUserIds.size,
    historicoEmDisco: Boolean(config.historyFile),
  });
  await runPolling({
    telegram,
    log,
    signal: abort.signal,
    monitor: alertas.monitor('telegram'),
    onUpdate: (update) => {
      const p = bot.handleUpdate(update);
      emAndamento.add(p);
      p.finally(() => emAndamento.delete(p));
    },
  });

  await Promise.race([Promise.allSettled([...emAndamento]), sleep(ESPERA_SHUTDOWN_MS)]);
  log.info('bot encerrado');
  process.exit(0);
}

main().catch((e) => {
  console.error(`Erro fatal: ${describeError(e)}`);
  process.exit(1);
});
