import { createActions } from './actions.js';
import { createAgent } from './agent.js';
import { MAX_DURACAO_S, createVoiceHandler } from './audio.js';
import { LlmError } from './llm.js';
import { describeError, silentLogger } from './log.js';
import { ApiError } from './mapos.js';
import { createMemory } from './memory.js';
import { createPendingStore } from './pending.js';
import { createTools } from './tools.js';

const AJUDA = `Olá! Escreva em texto livre o que aconteceu, por exemplo:
"atendi o João, troquei a tela, R$ 300 no Pix"
"quando atendi a Fulana?" · "tem atendimento essa semana?" · "a Fulana pagou R$ 180 no Pix"
Pode mandar áudio também (até ${MAX_DURACAO_S / 60} minutos); fotos e comprovantes eu não leio.
Eu busco os registros no Map-OS e peço sua confirmação antes de gravar qualquer coisa.
/novo — começa um atendimento novo e eu pergunto o que faltar, uma coisa por vez.
/limpar — esquece a conversa atual.`;

const AVISO_SO_TEXTO = 'Só entendo texto e áudio. Não leio fotos nem comprovantes: digite os valores de pagamento, por favor.';
const MAX_GRUPOS_AVISADOS = 50;

const AVISOS_CALLBACK = {
  not_found: 'Confirmação não encontrada.',
  foreign: 'Esta confirmação não é sua.',
  used: 'Esta ação já foi processada.',
  expired: 'Esta confirmação expirou. Peça de novo.',
};

function mensagemDeErro(e) {
  if (e instanceof LlmError) return 'Não consegui falar com o assistente de IA agora. Tente novamente em instantes.';
  if (e instanceof ApiError) {
    if (e.kind === 'http' && e.status >= 400 && e.status < 500 && e.status !== 429 && e.message) {
      return `O Map-OS recusou a consulta: ${e.message}`;
    }
    return 'Não consegui falar com o Map-OS agora. Tente novamente em instantes.';
  }
  return 'Tive um problema ao processar sua mensagem. Tente novamente em instantes.';
}

export function createBot({ config, telegram, llm, mapos, transcriber, log = silentLogger, now = Date.now, maxIterations = 6 }) {
  const timeZone = config.timeZone ?? 'America/Sao_Paulo';
  const pending = createPendingStore({
    now,
    file: config.pendingFile || undefined,
    onError: (e) => log.warn('falha ao gravar/ler confirmações pendentes', { erro: describeError(e) }),
  });
  const memory = createMemory({
    now,
    file: config.historyFile || undefined,
    onError: (e) => log.warn('falha ao gravar/ler o histórico das conversas', { erro: describeError(e) }),
  });
  const tools = createTools({ mapos, pending, now, timeZone });
  const actions = createActions({ mapos, now, timeZone });
  const agent = createAgent({ llm, tools, memory, log, now, timeZone, maxIterations });
  const transcrever = transcriber ? createVoiceHandler({ telegram, transcriber, log }) : null;
  // Álbum de fotos chega como várias mensagens com o mesmo media_group_id: avisa uma vez só.
  const gruposAvisados = new Set();

  const queues = new Map();

  // Processa um chat por vez (evita corrida na memória e em cliques repetidos).
  function enqueue(chatId, tarefa) {
    const anterior = queues.get(chatId) ?? Promise.resolve();
    const proxima = anterior.then(tarefa);
    queues.set(chatId, proxima);
    proxima.then(() => {
      if (queues.get(chatId) === proxima) queues.delete(chatId);
    });
    return proxima;
  }

  async function safe(rotulo, fn) {
    try {
      return await fn();
    } catch (e) {
      log.warn(`${rotulo} falhou`, { erro: describeError(e) });
      return undefined;
    }
  }

  async function handleMessage(msg) {
    const chatId = msg.chat.id;
    const userId = msg.from.id;
    let texto = typeof msg.text === 'string' ? msg.text.trim() : '';

    // Voz/áudio vira texto e segue exatamente o caminho de uma mensagem digitada.
    if (!texto && transcrever && (msg.voice || msg.audio)) {
      const r = await transcrever(msg);
      if (!r.ok) {
        await safe('aviso de áudio', () => telegram.sendMessage(chatId, r.resposta));
        return;
      }
      await safe('eco da transcrição', () => telegram.sendMessage(chatId, `Entendi: “${r.texto}”`));
      texto = r.texto;
    }

    if (!texto) {
      const grupo = msg.media_group_id;
      if (grupo !== undefined) {
        if (gruposAvisados.has(grupo)) return;
        gruposAvisados.add(grupo);
        if (gruposAvisados.size > MAX_GRUPOS_AVISADOS) gruposAvisados.delete(gruposAvisados.values().next().value);
      }
      await safe('resposta de tipo não suportado', () => telegram.sendMessage(chatId, AVISO_SO_TEXTO));
      return;
    }
    if (/^\/start(@\w+)?$/i.test(texto) || /^\/ajuda(@\w+)?$/i.test(texto)) {
      await safe('envio da ajuda', () => telegram.sendMessage(chatId, AJUDA));
      return;
    }
    if (/^\/limpar(@\w+)?$/i.test(texto)) {
      memory.reset(chatId);
      await safe('envio de limpeza', () => telegram.sendMessage(chatId, 'Conversa reiniciada.'));
      return;
    }

    // /novo reinicia a conversa e entrega ao modelo o pedido de coleta guiada (regras no prompt).
    let entrada = texto;
    if (/^\/novo(@\w+)?$/i.test(texto)) {
      memory.reset(chatId);
      entrada = 'Quero registrar um novo atendimento. Comece pelo roteiro de perguntas guiado.';
    }

    let resultado;
    try {
      resultado = await agent.runTurn({ chatId, userId, text: entrada });
    } catch (e) {
      log.error('erro ao processar mensagem', { chatId, userId, erro: describeError(e) });
      await safe('envio de erro', () => telegram.sendMessage(chatId, mensagemDeErro(e)));
      return;
    }

    // Com confirmação pendente, só o texto montado pelo código é mostrado (nunca a fala do modelo).
    if (resultado.confirmations.length === 0) {
      await safe('envio da resposta', () => telegram.sendMessage(chatId, resultado.text));
      return;
    }
    for (const c of resultado.confirmations) {
      await safe('envio da confirmação', () =>
        telegram.sendMessage(chatId, c.text, {
          replyMarkup: {
            inline_keyboard: [
              [
                { text: '✅ Confirmar', callback_data: `ok:${c.actionId}` },
                { text: '❌ Cancelar', callback_data: `no:${c.actionId}` },
              ],
            ],
          },
        }),
      );
    }
  }

  async function handleCallback(cq) {
    const userId = cq.from.id;
    const chatId = cq.message?.chat?.id;
    const messageId = cq.message?.message_id;
    const original = cq.message?.text ?? '';
    const responder = (texto) => safe('answerCallbackQuery', () => telegram.answerCallbackQuery(cq.id, texto));
    const fecharBotoes = (sufixo) =>
      messageId === undefined
        ? undefined
        : safe('editMessageText', () =>
            telegram.editMessageText(chatId, messageId, `${original}\n\n${sufixo}`, { replyMarkup: { inline_keyboard: [] } }),
          );

    const [verbo, ...resto] = String(cq.data ?? '').split(':');
    const id = resto.join(':');
    if (chatId === undefined || !['ok', 'no'].includes(verbo) || !id) {
      await responder('Ação inválida.');
      return;
    }

    const r = pending.take(id, { chatId, userId });
    if (r.status !== 'ok') {
      log.info('confirmação não aplicada', { chatId, userId, motivo: r.status });
      await responder(AVISOS_CALLBACK[r.status]);
      if (r.status === 'expired') await fecharBotoes('⌛ Expirada.');
      return;
    }

    if (verbo === 'no') {
      log.info('ação cancelada', { chatId, userId, tipo: r.action.kind });
      await responder('Cancelado.');
      await fecharBotoes('❌ Cancelado.');
      memory.append(chatId, { role: 'user', content: '[Aviso do sistema] A usuária cancelou a ação pendente. Nada foi gravado.' });
      return;
    }

    await responder('Executando…');
    let resultado;
    try {
      resultado = await actions.run(r.action);
      log.info('ação confirmada executada', { chatId, userId, tipo: r.action.kind, resultado: resultado.text.startsWith('✅') ? 'ok' : 'falha' });
    } catch (e) {
      log.error('erro ao executar ação confirmada', { chatId, userId, tipo: r.action.kind, erro: describeError(e) });
      resultado = { text: '⚠️ Erro inesperado ao executar. Confira no Map-OS antes de repetir.' };
    }
    await fecharBotoes('Confirmado.');
    await safe('envio do resultado', () => telegram.sendMessage(chatId, resultado.text));
    memory.append(chatId, { role: 'user', content: `[Aviso do sistema] Resultado da ação confirmada: ${resultado.text}` });
  }

  return {
    memory,
    /** Trata um update do Telegram. Nunca rejeita. */
    handleUpdate(update) {
      const msg = update.message;
      const cq = update.callback_query;
      const from = msg?.from ?? cq?.from;
      const chatId = msg?.chat?.id ?? cq?.message?.chat?.id ?? from?.id;
      if (!from || chatId === undefined) return Promise.resolve();

      if (!config.allowedUserIds.has(from.id)) {
        log.warn('update ignorado: usuário fora da allowlist', { userId: from.id });
        return Promise.resolve();
      }

      const tarefa = msg ? () => handleMessage(msg) : cq ? () => handleCallback(cq) : null;
      if (!tarefa) return Promise.resolve();
      return enqueue(chatId, () =>
        tarefa().catch((e) => log.error('erro inesperado no update', { chatId, userId: from.id, erro: describeError(e) })),
      );
    },
  };
}
