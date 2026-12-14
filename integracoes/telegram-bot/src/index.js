import { createTranscriber } from './audio.js';
import { ConfigError, loadConfig } from './config.js';
import { createBot } from './bot.js';
import { createReminders } from './lembretes.js';
import { createLlmClient } from './llm.js';
import { createLogger, describeError } from './log.js';
import { createMapOsClient } from './mapos.js';
import { runPolling } from './poller.js';
import { createTelegramClient } from './telegram.js';
import { sleep } from './util.js';

const ESPERA_SHUTDOWN_MS = 15_000;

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

  const mapos = createMapOsClient({
    baseUrl: config.maposApiUrl,
    email: config.maposEmail,
    password: config.maposPassword,
    tecnicoId: config.tecnicoId,
    log,
  });
  try {
    await mapos.connect();
    const tecnico = await mapos.getTecnicoId();
    log.info('login no Map-OS ok', { tecnicoId: tecnico });
  } catch (e) {
    log.error('não foi possível iniciar a sessão no Map-OS', { erro: describeError(e) });
    process.exit(1);
  }

  const telegram = createTelegramClient({ token: config.telegramToken });
  const llm = createLlmClient({ baseUrl: config.llmBaseUrl, apiKey: config.llmApiKey, model: config.llmModel });
  const transcriber = createTranscriber({ baseUrl: config.llmBaseUrl, apiKey: config.llmApiKey, model: config.transcribeModel });
  const bot = createBot({ config, telegram, llm, mapos, transcriber, log });

  const lembretes = createReminders({ config, telegram, mapos, memory: bot.memory, log });
  const abort = new AbortController();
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

  log.info('bot iniciado', { usuariosPermitidos: config.allowedUserIds.size, modelo: config.llmModel, lembretes: lembretes.enabled });
  await runPolling({
    telegram,
    log,
    signal: abort.signal,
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
