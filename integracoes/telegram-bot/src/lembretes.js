import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isoToBR, todayISO } from './dates.js';
import { describeError, silentLogger } from './log.js';
import { formatCents } from './money.js';
import { lerRecebimentos } from './recebimentos.js';

const DUAS_HORAS_MS = 2 * 60 * 60_000;
const LIMITE_ATRASO_MS = 12 * 60 * 60_000;
const CACHE_AGENDA_MS = 5 * 60_000;
const RETENCAO_DIAS = 3;

/** Relógio de parede no fuso (sem fuso): "YYYY-MM-DD HH:MM" → ms como se fosse UTC, para comparar com a agenda. */
function relogioLocalMs(ms, timeZone) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value]),
  );
  return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
}

function inicioMs(item) {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(String(item.inicio ?? ''));
  return m ? { ms: Date.parse(`${m[1]}T${m[2]}:00Z`), data: m[1], hora: m[2] } : null;
}

/**
 * Avisos automáticos para a atendente: resumo da agenda do dia (só se houver atendimentos) e, 2 horas
 * depois do início de cada atendimento, a pergunta sobre pagamento, informações e fechamento.
 * O estado (o que já foi enviado) fica em disco para não repetir após um reinício.
 */
export function createReminders({ config, telegram, mapos, memory, log = silentLogger, now = Date.now }) {
  const timeZone = config.timeZone ?? 'America/Sao_Paulo';
  const destinos = [...(config.notifyUserIds ?? [])];
  const [hResumo, mResumo] = String(config.resumoHora ?? '07:30').split(':').map(Number);
  const minutoResumo = hResumo * 60 + mResumo;
  const file = config.remindersFile || undefined;

  let estado = { resumo: '', enviados: {} };
  if (file) {
    try {
      const lido = JSON.parse(readFileSync(file, 'utf8'));
      estado = { resumo: String(lido.resumo ?? ''), enviados: lido.enviados && typeof lido.enviados === 'object' ? lido.enviados : {} };
    } catch (e) {
      if (e.code !== 'ENOENT') log.warn('falha ao ler o estado dos lembretes', { erro: describeError(e) });
    }
  }

  function salvar() {
    if (!file) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(estado), { mode: 0o600 });
      renameSync(tmp, file);
    } catch (e) {
      log.warn('falha ao gravar o estado dos lembretes', { erro: describeError(e) });
    }
  }

  let cache = { em: 0, dia: '', itens: [] };
  async function agendaDoDia(hoje) {
    if (cache.dia === hoje && now() - cache.em < CACHE_AGENDA_MS) return cache.itens;
    const { itens } = await mapos.listarAgenda({ de: hoje, ate: hoje });
    cache = { em: now(), dia: hoje, itens: itens.filter((i) => i && inicioMs(i)?.data === hoje) };
    return cache.itens;
  }

  /** Envia a todos os destinos; true se ao menos um recebeu. */
  async function enviar(texto) {
    let algum = false;
    for (const id of destinos) {
      try {
        await telegram.sendMessage(id, texto);
        algum = true;
        // a resposta dela vem sem contexto: o modelo precisa saber de qual atendimento se trata
        memory.get(id).push({ role: 'user', content: `[Aviso do sistema] Mensagem enviada automaticamente à usuária:\n${texto}` });
      } catch (e) {
        log.warn('falha ao enviar lembrete', { userId: id, erro: describeError(e) });
      }
    }
    return algum;
  }

  const nomeDe = (i) => i.beneficiario && i.beneficiario !== i.cliente ? `${i.cliente} (${i.beneficiario})` : i.cliente || 'sem cliente';

  async function resumoDoDia(hoje, minutosAgora, itens) {
    if (estado.resumo === hoje) return;
    if (minutosAgora < minutoResumo) return;
    // se o bot só subiu bem depois do horário, o resumo do dia já perdeu o sentido
    if (minutosAgora > minutoResumo + 4 * 60 || itens.length === 0) {
      estado.resumo = hoje;
      salvar();
      return;
    }
    const linhas = [...itens]
      .sort((a, b) => inicioMs(a).ms - inicioMs(b).ms)
      .map((i) => `• ${inicioMs(i).hora} — ${nomeDe(i)}${i.titulo ? `, ${i.titulo}` : ''}${i.os_id ? ` (OS #${i.os_id})` : ''}`);
    const texto = [`☀️ Agenda de hoje (${isoToBR(hoje)}): ${itens.length} atendimento${itens.length > 1 ? 's' : ''}`, '', ...linhas].join('\n');
    if (await enviar(texto)) {
      estado.resumo = hoje;
      salvar();
      log.info('resumo da agenda enviado', { atendimentos: itens.length });
    }
  }

  async function perguntaPosAtendimento(item, agoraLocal) {
    const chave = `a${item.id}`;
    const ini = inicioMs(item);
    if (estado.enviados[chave] || !item.os_id) return;
    const devidoEm = ini.ms + DUAS_HORAS_MS;
    if (agoraLocal < devidoEm) return;
    if (agoraLocal > devidoEm + LIMITE_ATRASO_MS) {
      estado.enviados[chave] = now();
      salvar();
      return;
    }

    let r;
    try {
      r = lerRecebimentos(await mapos.getRecebimentos(item.os_id));
    } catch (e) {
      log.warn('não consegui consultar o atendimento para o lembrete', { osId: item.os_id, erro: describeError(e) });
      return;
    }
    // nada a perguntar: cancelado ou (finalizado e sem saldo)
    if (!r || r.statusOs === 'Cancelado' || (r.statusOs === 'Finalizado' && r.saldoCents === 0)) {
      estado.enviados[chave] = now();
      salvar();
      return;
    }

    const linhas = [
      `⏰ O atendimento das ${ini.hora} com ${nomeDe(item)} (OS #${item.os_id}) já passou.`,
      `Total ${formatCents(r.totalCents)} · recebido ${formatCents(r.recebidoCents)} · saldo ${formatCents(r.saldoCents)} · status ${r.statusOs || '—'}.`,
      '',
      'Quer registrar o pagamento, adicionar alguma informação e finalizar o atendimento? Responda aqui, por exemplo: "recebi o saldo no Pix, cliente pediu retorno em 30 dias, finaliza".',
    ];
    if (await enviar(linhas.join('\n'))) {
      estado.enviados[chave] = now();
      salvar();
      log.info('lembrete pós-atendimento enviado', { osId: item.os_id });
    }
  }

  function podar(hoje) {
    const corte = now() - RETENCAO_DIAS * 86_400_000;
    for (const [k, v] of Object.entries(estado.enviados)) if (v < corte) delete estado.enviados[k];
    if (estado.resumo && estado.resumo < hoje && Object.keys(estado.enviados).length === 0) salvar();
  }

  return {
    enabled: destinos.length > 0,

    /** Uma passada: chamar a cada minuto. Nunca rejeita. */
    async tick() {
      if (destinos.length === 0) return;
      try {
        const hoje = todayISO(now(), timeZone);
        const agoraLocal = relogioLocalMs(now(), timeZone);
        const d = new Date(agoraLocal);
        const minutosAgora = d.getUTCHours() * 60 + d.getUTCMinutes();
        const itens = await agendaDoDia(hoje);
        await resumoDoDia(hoje, minutosAgora, itens);
        for (const item of itens) await perguntaPosAtendimento(item, agoraLocal);
        podar(hoje);
      } catch (e) {
        log.warn('falha no ciclo de lembretes', { erro: describeError(e) });
      }
    },
  };
}
