<?php
/**
 * Fluxo curto para registrar um atendimento já realizado, o serviço cobrado e
 * o pagamento que chegou. O agendamento continua na agenda.
 *
 * @var list<object> $servicos
 * @var list<object> $dependentes
 * @var array<string, string> $valores
 * @var array<string, string> $erros
 */
$erroGeral = $erros['_geral'] ?? null;
$opcoesServicos = [];
$precosServicos = [];
foreach ($servicos as $servico) {
    $opcoesServicos[] = [
        'value' => (string) $servico->idServicos,
        'label' => $servico->nome . ' · ' . dinheiro($servico->preco),
    ];
    $precosServicos[(string) $servico->idServicos] = (float) $servico->preco;
}
$campoCliente = static fn (string $nome, array $extras = []) => $extras + [
    'name' => $nome,
    'value' => $valores[$nome] !== '' ? $valores[$nome] : null,
    'error' => $erros[$nome] ?? null,
    'autocomplete' => 'off',
];
?>
<div class="flex max-w-3xl flex-col gap-4 pt-2 pb-8" <?= js_module('os/atendimento-rapido') ?>>
    <header class="flex flex-wrap items-end justify-between gap-3">
        <div>
            <h1 class="font-display text-heading-xl text-text">Registrar atendimento</h1>
            <p class="text-caption text-muted">Registre o serviço e o que já recebeu. A agenda é separada.</p>
        </div>
        <?= component('link', ['label' => 'Abrir cadastro completo', 'href' => site_url('os/cadastroCompleto')]) ?>
    </header>

    <?php if ($erroGeral !== null) { ?>
        <?= component('alert', ['variant' => 'danger', 'message' => $erroGeral]) ?>
    <?php } elseif ($erros !== []) { ?>
        <?= component('alert', ['variant' => 'danger', 'message' => 'Confira os campos destacados.']) ?>
    <?php } ?>

    <form method="post" action="<?= e(site_url('os/adicionar')) ?>" class="flex flex-col gap-4" novalidate <?= js_module('formulario/padrao') ?>>
        <input type="hidden" name="<?= e($this->security->get_csrf_token_name()) ?>" value="<?= e($this->security->get_csrf_hash()) ?>">
        <input type="hidden" name="chave" value="<?= e($valores['chave']) ?>">
        <section class="grid gap-4 rounded-xl border border-border bg-surface p-4 sm:grid-cols-2 sm:p-6">
            <div class="sm:col-span-2" <?= componenteAtributos(['class' => 'relative', 'data-autocomplete' => site_url('os/autoCompleteCliente'), 'data-autocomplete-alvo' => componenteId('clientes_id')] + ($pode_cadastrar_cliente ? ['data-autocomplete-novo' => site_url('clientes/adicionar'), 'data-autocomplete-novo-modal' => 'cliente-rapido', 'data-autocomplete-novo-rotulo' => 'Cadastrar novo cliente'] : [])) ?>>
                <?= component('input', $campoCliente('cliente', ['label' => 'Cliente ou responsável', 'required' => true, 'placeholder' => 'Digite para buscar pelo nome ou telefone', 'attrs' => ['autofocus' => true]])) ?>
                <input type="hidden" id="<?= e(componenteId('clientes_id')) ?>" name="clientes_id" value="<?= e($valores['clientes_id']) ?>">
            </div>
            <?= component('select', ['name' => 'dependente_id', 'label' => 'Quem recebe o atendimento', 'placeholder' => 'A própria cliente', 'options' => array_column($dependentes, 'nome', 'id'), 'selected' => $valores['dependente_id'] !== '' ? $valores['dependente_id'] : null, 'error' => $erros['dependente_id'] ?? null, 'attrs' => ['data-dependentes-url' => site_url('os/dependentes')]]) ?>
            <?= component('input', ['name' => 'data', 'label' => 'Data do atendimento', 'type' => 'date', 'value' => $valores['data'], 'required' => true, 'error' => $erros['data'] ?? null]) ?>
        </section>

        <section class="grid gap-4 rounded-xl border border-border bg-surface p-4 sm:grid-cols-2 sm:p-6">
            <div class="sm:col-span-2">
                <?= component('select', ['name' => 'servico_id', 'label' => 'Serviço', 'options' => $opcoesServicos, 'placeholder' => 'Selecione o serviço', 'selected' => $valores['servico_id'] !== '' ? $valores['servico_id'] : null, 'required' => true, 'error' => $erros['servico_id'] ?? null, 'attrs' => ['data-servico' => true, 'data-precos' => json_encode($precosServicos, JSON_THROW_ON_ERROR)]]) ?>
            </div>
            <?= component('input', ['name' => 'preco', 'label' => 'Valor do serviço (R$)', 'value' => $valores['preco'], 'required' => true, 'error' => $erros['preco'] ?? null, 'help' => 'Preenchido com o preço cadastrado; pode ajustar este atendimento.', 'attrs' => ['inputmode' => 'decimal', 'data-preco' => true]]) ?>
            <?= component('input', ['name' => 'deslocamento', 'label' => 'Taxa de deslocamento (R$)', 'value' => $valores['deslocamento'], 'error' => $erros['deslocamento'] ?? null, 'help' => 'Deixe em branco quando não houver taxa.', 'attrs' => ['inputmode' => 'decimal', 'data-deslocamento' => true]]) ?>
            <p class="text-label-md text-text sm:col-span-2" data-total aria-live="polite">Total: R$ 0,00</p>
        </section>

        <?php if ($pode_receber) { ?>
            <section class="grid gap-4 rounded-xl border border-border bg-surface p-4 sm:grid-cols-2 sm:p-6">
                <div class="sm:col-span-2">
                    <?= component('select', ['name' => 'pagamento', 'label' => 'Pagamento recebido', 'options' => ['nao_recebido' => 'Ainda não recebeu', 'sinal' => 'Sinal', 'integral' => 'Integral'], 'selected' => $valores['pagamento'], 'attrs' => ['data-pagamento' => true]]) ?>
                </div>
                <div class="grid gap-4 sm:col-span-2 sm:grid-cols-2" data-dados-pagamento <?= componenteAtributos(['hidden' => $valores['pagamento'] === 'nao_recebido']) ?>>
                    <?= component('input', ['name' => 'valor_recebido', 'label' => 'Valor recebido (R$)', 'value' => $valores['valor_recebido'], 'error' => $erros['valor_recebido'] ?? $erros['valor'] ?? null, 'attrs' => ['inputmode' => 'decimal', 'data-valor-recebido' => true]]) ?>
                    <?= component('select', ['name' => 'forma', 'label' => 'Forma de pagamento', 'options' => RECEBIMENTOS_FORMAS, 'selected' => $valores['forma'], 'error' => $erros['forma'] ?? null]) ?>
                    <?= component('input', ['name' => 'data_recebimento', 'label' => 'Recebido em', 'type' => 'date', 'value' => $valores['data_recebimento'], 'error' => $erros['data_recebimento'] ?? $erros['data'] ?? null, 'attrs' => ['max' => date('Y-m-d')]]) ?>
                </div>
            </section>
        <?php } ?>

        <div class="flex flex-wrap justify-end gap-2">
            <?= component('button', ['label' => 'Cancelar', 'variant' => 'ghost', 'href' => site_url('os')]) ?>
            <?= component('button', ['label' => 'Salvar atendimento', 'type' => 'submit', 'icon' => 'save']) ?>
        </div>
    </form>
    <?php if ($pode_cadastrar_cliente) { ?>
        <?php $this->load->view('clientes/partes/cadastro-rapido') ?>
    <?php } ?>
</div>
