import { iniciarAutocompletes } from '../../lib/autocomplete.js';
import { get } from '../../lib/http.js';

const dinheiro = valor => {
    const texto = String(valor ?? '').trim().replace(/\s/g, '');
    if (!texto) return 0;
    const normalizado = texto.includes(',') ? texto.replace(/\./g, '').replace(',', '.') : texto;
    const numero = Number(normalizado);
    return Number.isFinite(numero) && numero >= 0 ? numero : 0;
};

const formatoDinheiro = valor => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(valor);

export default function iniciar(form) {
    iniciarAutocompletes(form);

    const cliente = form.querySelector('[name="clientes_id"]');
    const dependente = form.querySelector('[name="dependente_id"]');
    const servico = form.querySelector('[data-servico]');
    const preco = form.querySelector('[data-preco]');
    const deslocamento = form.querySelector('[data-deslocamento]');
    const total = form.querySelector('[data-total]');
    const pagamento = form.querySelector('[data-pagamento]');
    const valorRecebido = form.querySelector('[data-valor-recebido]');
    const dadosPagamento = form.querySelector('[data-dados-pagamento]');
    const precos = JSON.parse(servico?.dataset.precos || '{}');
    let consulta = 0;

    cliente?.addEventListener('change', async () => {
        const atual = ++consulta;
        dependente.replaceChildren(new Option('A própria cliente', ''));
        dependente.disabled = true;
        if (!cliente.value) return;
        try {
            const url = new URL(dependente.dataset.dependentesUrl);
            url.searchParams.set('cliente', cliente.value);
            const dados = await get(url);
            if (atual !== consulta) return;
            for (const item of dados.dependentes) dependente.add(new Option(item.nome, String(item.id)));
            dependente.disabled = false;
        } catch {
            if (atual !== consulta) return;
            dependente.replaceChildren(new Option('Selecione a responsável novamente para carregar', ''));
            dependente.disabled = false;
        }
    });

    const atualizar = () => {
        if (servico?.value && precos[servico.value] !== undefined && !preco.dataset.alterado) {
            preco.value = Number(precos[servico.value]).toFixed(2).replace('.', ',');
        }
        const valorTotal = dinheiro(preco?.value) + dinheiro(deslocamento?.value);
        total.textContent = `Total: ${formatoDinheiro(valorTotal)}`;

        if (pagamento) {
            const recebeu = pagamento.value !== 'nao_recebido';
            dadosPagamento.hidden = !recebeu;
            for (const campo of dadosPagamento.querySelectorAll('input, select')) {
                campo.disabled = !recebeu;
                campo.required = recebeu && campo.name !== 'valor_recebido';
            }
            valorRecebido.required = pagamento.value === 'sinal';
            valorRecebido.readOnly = pagamento.value === 'integral';
            if (pagamento.value === 'integral') {
                valorRecebido.value = valorTotal.toFixed(2).replace('.', ',');
            } else if (pagamento.value === 'sinal' && !valorRecebido.value) {
                valorRecebido.value = (valorTotal * 0.3).toFixed(2).replace('.', ',');
            }
        }
    };

    servico?.addEventListener('change', () => {
        delete preco.dataset.alterado;
        if (precos[servico.value] !== undefined) preco.value = Number(precos[servico.value]).toFixed(2).replace('.', ',');
        atualizar();
    });
    preco?.addEventListener('input', () => { preco.dataset.alterado = '1'; atualizar(); });
    deslocamento?.addEventListener('input', atualizar);
    pagamento?.addEventListener('change', atualizar);
    atualizar();
}
