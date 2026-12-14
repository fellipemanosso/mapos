<?php

if (! defined('BASEPATH')) {
    exit('No direct script access allowed');
}

require_once __DIR__ . '/../../../libraries/REST_Controller.php';

/**
 * Recebimentos de um atendimento (OS) pela API: o mesmo fluxo de "Orçamento e
 * recebimentos" do painel (Recebimentos_model), com as mesmas permissões e regras.
 */
class RecebimentosController extends REST_Controller
{
    public function __construct()
    {
        parent::__construct();

        $this->load->model(['os_model', 'recebimentos_model']);
        $this->load->helper(['general', 'status', 'financeiro', 'os', 'recebimentos']);
    }

    /** Total, recebido, saldo e histórico do atendimento. */
    public function index_get($id)
    {
        $this->exigirPermissoes(['vOs'], 'Visualizar OS');

        $this->response([
            'status' => true,
            'message' => 'Recebimentos do atendimento',
            'result' => $this->estado($this->atendimento($id)),
        ], REST_Controller::HTTP_OK);
    }

    /**
     * Registra um recebimento: valor, forma (Pix, Dinheiro, Cartão de Crédito ou Cartão de Débito),
     * data (AAAA-MM-DD, padrão hoje), tipo (padrão: calculado), chave (32 hex; repetir a mesma chave
     * não registra duas vezes) e observacoes.
     */
    public function index_post($id)
    {
        $this->exigirPermissoes(['eOs', 'aLancamento'], 'registrar recebimentos (é preciso editar OS e adicionar lançamentos)');
        $os = $this->atendimento($id);

        [$dados, $erros] = recebimentoApiDoPayload($this->corpo(), [
            'hoje' => date('Y-m-d'),
            'total' => $this->recebimentos_model->total($os),
            'recebido' => $this->recebimentos_model->recebido((int) $os->idOs),
        ]);
        if ($erros !== []) {
            $this->response([
                'status' => false,
                'message' => implode(' ', $erros),
                'errors' => $erros,
            ], REST_Controller::HTTP_BAD_REQUEST);
        }

        try {
            $this->recebimentos_model->receber((int) $os->idOs, $dados, (int) $this->logged_user()->usuario->idUsuarios);
        } catch (DomainException $e) {
            $this->response([
                'status' => false,
                'message' => $e->getMessage(),
            ], REST_Controller::HTTP_CONFLICT);

            return;
        }

        $this->log_app('Registrou recebimento no atendimento #' . (int) $os->idOs . ' pela API.');

        $this->response([
            'status' => true,
            'message' => 'Recebimento registrado.',
            'result' => $this->estado($this->atendimento($id)),
        ], REST_Controller::HTTP_CREATED);
    }

    /**
     * Estorna um recebimento do atendimento, como "Estornar" na tela: o registro fica no histórico
     * com o valor original e o saldo é recalculado. Estornar de novo responde 409.
     */
    public function estorno_post($id, $lancamentoId)
    {
        $this->exigirPermissoes(['eOs', 'eLancamento'], 'estornar recebimentos (é preciso editar OS e lançamentos)');
        $os = $this->atendimento($id);

        $pagamento = null;
        if (ctype_digit((string) $lancamentoId)) {
            foreach ($this->recebimentos_model->historico((int) $os->idOs) as $linha) {
                if ((int) $linha->idLancamentos === (int) $lancamentoId) {
                    $pagamento = $linha;
                    break;
                }
            }
        }
        if (! $pagamento) {
            $this->response(['status' => false, 'message' => 'Recebimento não encontrado neste atendimento.'], REST_Controller::HTTP_NOT_FOUND);
        }
        if ($pagamento->estornado_em !== null) {
            $this->response(['status' => false, 'message' => 'Este recebimento já foi estornado.'], REST_Controller::HTTP_CONFLICT);
        }

        try {
            $this->recebimentos_model->estornar((int) $os->idOs, (int) $pagamento->idLancamentos, (int) $this->logged_user()->usuario->idUsuarios);
        } catch (DomainException $e) {
            $this->response([
                'status' => false,
                'message' => $e->getMessage(),
            ], REST_Controller::HTTP_CONFLICT);

            return;
        }

        $this->log_app('Estornou o recebimento #' . (int) $pagamento->idLancamentos . ' do atendimento #' . (int) $os->idOs . ' pela API.');

        $this->response([
            'status' => true,
            'message' => 'Recebimento estornado. O saldo foi recalculado.',
            'result' => $this->estado($this->atendimento($id)),
        ], REST_Controller::HTTP_OK);
    }

    protected function corpo(): array
    {
        $corpo = json_decode((string) file_get_contents('php://input'), true);

        return is_array($corpo) ? $corpo : [];
    }

    private function atendimento($id): object
    {
        $os = ctype_digit((string) $id) ? $this->os_model->getById((int) $id) : null;
        if (! $os) {
            $this->response(['status' => false, 'message' => 'OS não encontrada.'], REST_Controller::HTTP_NOT_FOUND);
        }
        if (! $this->recebimentos_model->disponivel()) {
            $this->response(['status' => false, 'message' => 'Atualize o banco de dados antes de usar os recebimentos.'], REST_Controller::HTTP_SERVICE_UNAVAILABLE);
        }

        return $os;
    }

    /** @return array<string, mixed> */
    private function estado(object $os): array
    {
        $total = $this->recebimentos_model->total($os);
        $recebido = $this->recebimentos_model->recebido((int) $os->idOs);
        $legado = (int) $os->faturado === 1 && ! (int) $os->financeiro_confirmado;

        return [
            'os_id' => (int) $os->idOs,
            'cliente' => (string) $os->nomeCliente,
            'status_os' => (string) $os->status,
            'total' => financeiroDecimal($total),
            'recebido' => financeiroDecimal($recebido),
            'saldo' => financeiroDecimal(max(0, $total - $recebido)),
            'legado' => $legado,
            'pode_receber' => ! $legado && $os->status !== 'Cancelado',
            'historico' => array_map(static fn ($p) => [
                'id' => (int) $p->idLancamentos,
                'tipo' => (string) $p->recebimento_tipo,
                'valor' => (string) $p->recebimento_valor,
                'data' => substr((string) $p->data_pagamento, 0, 10),
                'forma' => $p->forma_pgto,
                'estornado' => $p->estornado_em !== null,
            ], $this->recebimentos_model->historico((int) $os->idOs)),
        ];
    }

    /** @param list<string> $permissoes todas são exigidas */
    private function exigirPermissoes(array $permissoes, string $acao): void
    {
        $nivel = $this->logged_user()->level;
        foreach ($permissoes as $permissao) {
            if (! $this->permission->checkPermission($nivel, $permissao)) {
                $this->response([
                    'status' => false,
                    'message' => 'Você não está autorizado a ' . $acao . '.',
                ], REST_Controller::HTTP_FORBIDDEN);
            }
        }
    }
}
