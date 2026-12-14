<?php

const RECEBIMENTOS_FORMAS = ['Pix' => 'Pix', 'Dinheiro' => 'Dinheiro', 'Cartão de Crédito' => 'Cartão de crédito', 'Cartão de Débito' => 'Cartão de débito', 'Link de pagamento' => 'Link de pagamento'];

/** Validação monetária em centavos; não aceita zero, negativos ou casas excedentes. */
function recebimentoDoFormulario(array $post, string $hoje): array
{
    $texto = static fn ($campo) => is_string($post[$campo] ?? null) ? trim($post[$campo]) : '';
    $erros = [];
    $decimal = valorDecimal($texto('valor'));
    if ($decimal === null || financeiroCentavos($decimal) <= 0) {
        $erros['valor'] = 'Informe um valor maior que zero, com até duas casas decimais.';
    }
    $data = dataIsoParaYmd($texto('data'));
    if ($data === null || $data > $hoje) {
        $erros['data'] = 'Informe a data do recebimento, até hoje.';
    }
    if (! isset(RECEBIMENTOS_FORMAS[$texto('forma')])) {
        $erros['forma'] = 'Escolha uma forma de pagamento válida.';
    }
    if (! in_array($texto('tipo'), ['sinal', 'parcial', 'integral', 'quitacao'], true)) {
        $erros['tipo'] = 'Escolha o tipo de recebimento.';
    }
    if (! preg_match('/^[a-f0-9]{32}$/D', $texto('chave'))) {
        $erros['_geral'] = 'Recarregue a página antes de registrar o recebimento.';
    }
    if (mb_strlen($texto('observacoes')) > 1000) {
        $erros['observacoes'] = 'Use até 1.000 caracteres.';
    }
    return [[
        'centavos' => $decimal === null ? 0 : financeiroCentavos($decimal),
        'data' => $data, 'forma' => $texto('forma'), 'tipo' => $texto('tipo'),
        'chave' => $texto('chave'), 'observacoes' => $texto('observacoes'),
    ], $erros];
}

function recebimentoRotulo(string $tipo): string
{
    return ['sinal' => 'Sinal', 'parcial' => 'Pagamento parcial', 'integral' => 'Pagamento integral', 'quitacao' => 'Quitação', 'saldo' => 'Saldo a receber'][$tipo] ?? $tipo;
}

/** Tipo do recebimento que o valor representa, para a API não exigir que quem chama o calcule. */
function recebimentoTipoSugerido(int $total, int $recebido, int $valor): string
{
    if ($recebido === 0) {
        return $valor === $total ? 'integral' : 'sinal';
    }

    return $valor === $total - $recebido ? 'quitacao' : 'parcial';
}

/**
 * Corpo do POST /api/v1/os/{id}/recebimentos no formato do formulário: valor, forma, data (padrão
 * hoje), tipo (padrão: calculado), chave (32 hex; padrão: aleatória, sem proteção contra repetição) e observações.
 * $contexto: hoje (AAAA-MM-DD), total e recebido (centavos).
 *
 * @param  array<string, mixed>  $entrada
 * @param  array{hoje: string, total: int, recebido: int}  $contexto
 * @return array{0: array<string, mixed>, 1: array<string, string>}
 */
function recebimentoApiDoPayload(array $entrada, array $contexto): array
{
    $texto = static fn (string $campo): string => is_scalar($entrada[$campo] ?? null) ? trim((string) $entrada[$campo]) : '';
    $valor = valorDecimal($texto('valor'));
    $tipo = $texto('tipo');
    if ($tipo === '') {
        $tipo = $valor === null ? 'parcial' : recebimentoTipoSugerido($contexto['total'], $contexto['recebido'], financeiroCentavos($valor));
    }

    return recebimentoDoFormulario([
        'valor' => $texto('valor'),
        'data' => $texto('data') !== '' ? $texto('data') : $contexto['hoje'],
        'forma' => $texto('forma'),
        'tipo' => $tipo,
        'chave' => $texto('chave') !== '' ? $texto('chave') : bin2hex(random_bytes(16)),
        'observacoes' => $texto('observacoes'),
    ], $contexto['hoje']);
}
