import { todayISO } from './dates.js';
import { buildSystemPrompt } from './prompt.js';
import { describeError, silentLogger } from './log.js';

const RESPOSTA_VAZIA = 'Não entendi. Pode repetir de outro jeito?';
const LIMITE_ITERACOES = 'Não consegui concluir essa solicitação. Pode reformular ou dar mais detalhes?';

/** Nome que identifica, para a usuária, o registro pedido pelo modelo. */
function rotuloDe(args) {
  if (typeof args.nome_menor === 'string' && args.nome_menor) return args.nome_menor;
  if (typeof args.cliente_novo?.nome === 'string' && args.cliente_novo.nome) return args.cliente_novo.nome;
  if (args.os_id !== undefined) return `OS #${args.os_id}`;
  if (args.cliente_id !== undefined) return `cliente #${args.cliente_id}`;
  return '';
}

/** Laço de tool calling com limite de iterações e memória por chat. */
export function createAgent({ llm, tools, memory, log = silentLogger, now = Date.now, timeZone, maxIterations = 6 }) {
  async function runTool(call, ctx, confirmations, falhas) {
    let args;
    try {
      args = JSON.parse(call.function?.arguments || '{}');
    } catch {
      return JSON.stringify({ erro: 'argumentos inválidos (JSON malformado)' });
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return JSON.stringify({ erro: 'argumentos devem ser um objeto' });
    }
    const inicio = now();
    const out = await tools.execute(call.function?.name, args, ctx);
    const rotulo = rotuloDe(args);
    if (out.confirmation) {
      confirmations.push(out.confirmation);
      // o modelo corrigiu e conseguiu: a falha anterior do mesmo registro deixa de valer
      for (let i = falhas.length - 1; i >= 0; i--) if (rotulo && falhas[i].rotulo === rotulo) falhas.splice(i, 1);
    } else if (out.falha) {
      falhas.push({ rotulo, erro: out.falha });
    }
    // Só metadados: nome da ferramenta, resultado e duração; nunca argumentos nem conteúdo.
    let erro;
    try {
      const parsed = JSON.parse(out.content);
      if (parsed && typeof parsed === 'object' && typeof parsed.erro === 'string') erro = parsed.erro;
    } catch {
      // conteúdo não-JSON: tratado como sucesso
    }
    log.info('ferramenta executada', {
      chatId: ctx.chatId,
      userId: ctx.userId,
      ferramenta: call.function?.name,
      resultado: out.confirmation ? 'aguardando_confirmacao' : erro ? 'erro' : 'ok',
      ...(erro ? { erro: erro.slice(0, 200) } : {}),
      ms: now() - inicio,
    });
    return out.content;
  }

  return {
    /**
     * Retorna { text, confirmations, falhas }. Lança em falha de LLM/API (sem confirmações já criadas);
     * nesse caso o histórico volta ao estado anterior. `falhas` são os registros que o modelo tentou
     * montar e o sistema recusou ({ rotulo, erro }), para a usuária saber o que ficou de fora.
     */
    async runTurn({ chatId, userId, text }) {
      const history = memory.get(chatId);
      const snapshot = history.length;
      history.push({ role: 'user', content: text });
      const confirmations = [];
      const falhas = [];
      // texto que ela escreveu na conversa (sem os avisos do sistema), para conferir valores extraídos
      const textoUsuario = history
        .filter((m) => m.role === 'user' && typeof m.content === 'string' && !m.content.startsWith('[Aviso do sistema]'))
        .map((m) => m.content)
        .join('\n');
      const ctx = { chatId, userId, textoUsuario };
      const inicioTurno = now();
      log.info('mensagem recebida', { chatId, userId, caracteres: text.length });

      try {
        for (let i = 0; i < maxIterations; i++) {
          const system = { role: 'system', content: buildSystemPrompt(todayISO(now(), timeZone)) };
          const msg = await llm.chat({ messages: [system, ...history], tools: tools.definitions });
          const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

          if (calls.length === 0) {
            const reply = typeof msg.content === 'string' ? msg.content.trim() : '';
            history.push({ role: 'assistant', content: reply });
            memory.trim(chatId);
            log.info('resposta enviada', { chatId, userId, iteracoes: i + 1, confirmacoes: confirmations.length, ms: now() - inicioTurno });
            return { text: reply || RESPOSTA_VAZIA, confirmations, falhas };
          }

          history.push({ role: 'assistant', content: msg.content ?? null, tool_calls: calls });
          for (const call of calls) {
            history.push({ role: 'tool', tool_call_id: call.id, content: await runTool(call, ctx, confirmations, falhas) });
          }
        }
        log.warn('limite de iterações atingido', { chatId, userId, ms: now() - inicioTurno });
        history.push({ role: 'assistant', content: LIMITE_ITERACOES });
        memory.trim(chatId);
        return { text: LIMITE_ITERACOES, confirmations, falhas };
      } catch (e) {
        history.length = snapshot;
        if (confirmations.length) {
          log.error('erro após criar confirmação; confirmações serão enviadas', { chatId, erro: describeError(e) });
          return { text: null, confirmations, falhas };
        }
        throw e;
      }
    },
  };
}
