import { monitorMudo } from './alertas.js';

export class LlmError extends Error {
  constructor(message, { status = 0 } = {}) {
    super(message);
    this.name = 'LlmError';
    this.status = status;
  }
}

/**
 * Motivo curto (sem o texto do provedor, que pode ecoar parte da chave) e se a falha é fatal:
 * chave recusada, cota esgotada ou modelo inexistente não se resolvem sozinhos.
 */
function motivoFalha(status, codigo) {
  if (status === 401 || status === 403) return { motivo: `chave recusada (HTTP ${status})`, fatal: true };
  if (status === 429 && codigo === 'insufficient_quota') return { motivo: 'cota esgotada (HTTP 429)', fatal: true };
  if (status === 429) return { motivo: 'limite de requisições (HTTP 429)', fatal: false };
  if (status === 404) return { motivo: 'modelo ou endereço não encontrado (HTTP 404)', fatal: true };
  return { motivo: `HTTP ${status}`, fatal: false };
}

export function createLlmClient({ baseUrl, apiKey, model, fetch: fetchFn = globalThis.fetch, timeoutMs = 60_000, monitor = monitorMudo }) {
  return {
    /** Uma chamada de Chat Completions com tools; devolve a `message` do assistente. */
    async chat({ messages, tools }) {
      let res;
      try {
        res = await fetchFn(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model, messages, tools, tool_choice: 'auto' }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        monitor.falha('falha de rede');
        throw new LlmError(`falha de rede no LLM (${e?.name ?? 'erro'})`);
      }
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const { motivo, fatal } = motivoFalha(res.status, data?.error?.code);
        monitor.falha(motivo, { fatal });
        throw new LlmError(`LLM respondeu HTTP ${res.status}: ${data?.error?.message ?? 'sem detalhe'}`, {
          status: res.status,
        });
      }
      const message = data?.choices?.[0]?.message;
      if (!message) {
        monitor.falha('resposta sem mensagem');
        throw new LlmError('resposta do LLM sem mensagem');
      }
      monitor.ok();
      return message;
    },
  };
}
