<?php

if (! defined('BASEPATH')) {
    exit('No direct script access allowed');
}

require_once __DIR__ . '/../../../libraries/REST_Controller.php';

/**
 * Lançamentos financeiros pela API: consulta e baixa (marcar como pago) de um
 * lançamento que já existe. Criar, editar e excluir continuam só no painel.
 */
class LancamentosController extends REST_Controller
{
    private const POR_PAGINA_MAXIMO = 50;

    public function __construct()
    {
        parent::__construct();

        $this->load->model('financeiro_model');
        $this->load->helper(['general', 'status', 'financeiro']);
    }

    /** Lista com os filtros da listagem do painel: search, status, tipo, de, ate (AAAA-MM-DD), perPage e page (começa em 0). */
    public function index_get($id = '')
    {
        $this->exigirPermissao('vLancamento', 'Visualizar Lançamentos');

        if ($id !== '') {
            $lancamento = $this->financeiro_model->getLancamento((int) $id);
            if (! $lancamento) {
                $this->response([
                    'status' => false,
                    'message' => 'Lançamento não encontrado.',
                ], REST_Controller::HTTP_NOT_FOUND);
            }

            $this->response([
                'status' => true,
                'message' => 'Detalhes do lançamento',
                'result' => financeiroLancamentoParaApi($lancamento),
            ], REST_Controller::HTTP_OK);
        }

        $filtros = [
            'pesquisa' => trim((string) $this->get('search', true)),
            'tipo' => (string) $this->get('tipo', true),
            'status' => (string) $this->get('status', true),
            'de' => (string) (dataIsoParaYmd((string) $this->get('de', true)) ?? ''),
            'ate' => (string) (dataIsoParaYmd((string) $this->get('ate', true)) ?? ''),
        ];

        $porPagina = max(1, min(self::POR_PAGINA_MAXIMO, (int) ($this->get('perPage', true) ?: 20)));
        $pagina = max(0, (int) $this->get('page', true));
        $hoje = date('Y-m-d');

        $itens = $this->financeiro_model->listar($filtros, $porPagina, $pagina * $porPagina, $hoje);

        $this->response([
            'status' => true,
            'message' => 'Listando lançamentos',
            'result' => [
                'itens' => array_map('financeiroLancamentoParaApi', $itens),
                'total' => $this->financeiro_model->contar($filtros, $hoje),
            ],
        ], REST_Controller::HTTP_OK);
    }

    /**
     * Baixa o lançamento {id}: forma_pgto (obrigatória), data_pagamento
     * (AAAA-MM-DD, padrão hoje) e valor (o líquido conferido por quem baixa).
     */
    public function baixa_post($id)
    {
        $this->exigirPermissao('eLancamento', 'Editar Lançamentos');

        [$dados, $erros] = financeiroBaixaDoPayload($this->corpo(), [
            'hoje' => date('Y-m-d'),
            'controle_baixa' => $this->getConfig('control_baixa') == '1',
        ]);
        if ($erros !== []) {
            $this->response([
                'status' => false,
                'message' => implode(' ', $erros),
                'errors' => $erros,
            ], REST_Controller::HTTP_BAD_REQUEST);
        }

        try {
            $lancamento = $this->financeiro_model->baixar(
                (int) $id,
                $dados['data_pagamento'],
                $dados['forma_pgto'],
                (int) $this->logged_user()->usuario->idUsuarios ?: null,
                $dados['valor']
            );
        } catch (DomainException $e) {
            $this->response([
                'status' => false,
                'message' => $e->getMessage(),
            ], $e->getCode() ?: REST_Controller::HTTP_CONFLICT);

            return;
        }

        $this->log_app('Baixou o lançamento #' . (int) $id . ' pela API.');

        $this->response([
            'status' => true,
            'message' => 'Lançamento baixado com sucesso!',
            'result' => financeiroLancamentoParaApi($lancamento),
        ], REST_Controller::HTTP_OK);
    }

    protected function corpo(): array
    {
        $corpo = json_decode((string) file_get_contents('php://input'), true);

        return is_array($corpo) ? $corpo : [];
    }

    private function exigirPermissao(string $permissao, string $acao): void
    {
        if (! $this->permission->checkPermission($this->logged_user()->level, $permissao)) {
            $this->response([
                'status' => false,
                'message' => 'Você não está autorizado a ' . $acao . '.',
            ], REST_Controller::HTTP_FORBIDDEN);
        }
    }
}
