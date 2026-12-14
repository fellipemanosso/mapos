import { todayISO } from './dates.js';
import { buildSystemPrompt } from './prompt.js';
import { describeError, silentLogger } from './log.js';

const RESPOSTA_VAZIA = 'Não entendi. Pode repetir de outro jeito?';
const LIMITE_ITERACOES = 'Não consegui concluir essa solicitação. Pode reformular ou dar mais detalhes?';

/** Laço de tool calling com limite de iterações e memória por chat. */
export function createAgent({ llm, tools, memory, log = silentLogger, now = Date.now, timeZone, maxIterations = 6 }) {
  async function runTool(call, ctx, confirmations) {
    let args;
    try {
      args = JSON.parse(call.function?.arguments || '{}');
    } catch {
      return JSON.stringify({ erro: 'argumentos inválidos (JSON malformado)' });
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return JSON.stringify({ erro: 'argumentos devem ser um objeto' });
    }
    const out = await tools.execute(call.function?.name, args, ctx);
    if (out.confirmation) confirmations.push(out.confirmation);
    return out.content;
  }

  return {
    /**
     * Retorna { text, confirmations }. Lança em falha de LLM/API (sem confirmações já criadas);
     * nesse caso o histórico volta ao estado anterior.
     */
    async runTurn({ chatId, userId, text }) {
      const history = memory.get(chatId);
      const snapshot = history.length;
      history.push({ role: 'user', content: text });
      const confirmations = [];
      const ctx = { chatId, userId };

      try {
        for (let i = 0; i < maxIterations; i++) {
          const system = { role: 'system', content: buildSystemPrompt(todayISO(now(), timeZone)) };
          const msg = await llm.chat({ messages: [system, ...history], tools: tools.definitions });
          const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

          if (calls.length === 0) {
            const reply = typeof msg.content === 'string' ? msg.content.trim() : '';
            history.push({ role: 'assistant', content: reply });
            memory.trim(chatId);
            return { text: reply || RESPOSTA_VAZIA, confirmations };
          }

          history.push({ role: 'assistant', content: msg.content ?? null, tool_calls: calls });
          for (const call of calls) {
            history.push({ role: 'tool', tool_call_id: call.id, content: await runTool(call, ctx, confirmations) });
          }
        }
        history.push({ role: 'assistant', content: LIMITE_ITERACOES });
        memory.trim(chatId);
        return { text: LIMITE_ITERACOES, confirmations };
      } catch (e) {
        history.length = snapshot;
        if (confirmations.length) {
          log.error('erro após criar confirmação; confirmações serão enviadas', { chatId, erro: describeError(e) });
          return { text: null, confirmations };
        }
        throw e;
      }
    },
  };
}
