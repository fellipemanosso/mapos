export class LlmError extends Error {
  constructor(message, { status = 0 } = {}) {
    super(message);
    this.name = 'LlmError';
    this.status = status;
  }
}

export function createLlmClient({ baseUrl, apiKey, model, fetch: fetchFn = globalThis.fetch, timeoutMs = 60_000 }) {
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
        throw new LlmError(`falha de rede no LLM (${e?.name ?? 'erro'})`);
      }
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new LlmError(`LLM respondeu HTTP ${res.status}: ${data?.error?.message ?? 'sem detalhe'}`, {
          status: res.status,
        });
      }
      const message = data?.choices?.[0]?.message;
      if (!message) throw new LlmError('resposta do LLM sem mensagem');
      return message;
    },
  };
}
