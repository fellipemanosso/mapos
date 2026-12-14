<?php

if (! defined('BASEPATH')) {
    exit('No direct script access allowed');
}

require_once __DIR__ . '/../../../libraries/REST_Controller.php';

/**
 * Dependentes (menores atendidos) de um cliente (a pessoa responsável, como a mãe) pela API:
 * as mesmas regras e permissões da tela do cliente.
 */
class DependentesController extends REST_Controller
{
    public function __construct()
    {
        parent::__construct();

        $this->load->model(['clientes_model', 'dependentes_model']);
        $this->load->helper('dependentes');
    }

    /** Lista os dependentes do cliente. */
    public function index_get($clienteId)
    {
        $this->exigirPermissao('vCliente', 'visualizar clientes');
        $cliente = $this->cliente($clienteId);

        $this->response([
            'status' => true,
            'message' => 'Dependentes do cliente',
            'result' => array_map([$this, 'linha'], $this->dependentes_model->doCliente((int) $cliente->idClientes)),
        ], REST_Controller::HTTP_OK);
    }

    /** Cadastra um dependente: nome, parentesco (ex.: filha) e nascimento (AAAA-MM-DD, opcional). */
    public function index_post($clienteId)
    {
        $this->exigirPermissao('eCliente', 'editar clientes');
        $cliente = $this->cliente($clienteId);

        [$dados, $erros] = dependenteDados($this->corpo(), date('Y-m-d'));
        if ($erros !== []) {
            $this->response([
                'status' => false,
                'message' => implode(' ', $erros),
                'errors' => $erros,
            ], REST_Controller::HTTP_BAD_REQUEST);
        }

        foreach ($this->dependentes_model->doCliente((int) $cliente->idClientes) as $existente) {
            if (mb_strtolower(trim((string) $existente->nome)) === mb_strtolower($dados['nome'])) {
                $this->response([
                    'status' => false,
                    'message' => 'Já existe um dependente com esse nome para este cliente.',
                    'result' => $this->linha($existente),
                ], REST_Controller::HTTP_CONFLICT);
            }
        }

        if (! $this->dependentes_model->salvar((int) $cliente->idClientes, null, $dados)) {
            $this->response([
                'status' => false,
                'message' => 'Não foi possível salvar o dependente.',
            ], REST_Controller::HTTP_INTERNAL_SERVER_ERROR);
        }

        $id = (int) $this->db->insert_id();
        $this->log_app('Cadastrou o dependente #' . $id . ' do cliente #' . (int) $cliente->idClientes . ' pela API.');

        $this->response([
            'status' => true,
            'message' => 'Dependente cadastrado.',
            'result' => $this->linha($this->dependentes_model->doResponsavel($id, (int) $cliente->idClientes)),
        ], REST_Controller::HTTP_CREATED);
    }

    protected function corpo(): array
    {
        $corpo = json_decode((string) file_get_contents('php://input'), true);

        return is_array($corpo) ? $corpo : [];
    }

    private function cliente($id): object
    {
        $cliente = ctype_digit((string) $id) ? $this->clientes_model->getById((int) $id) : null;
        if (! $cliente || $cliente->fornecedor) {
            $this->response(['status' => false, 'message' => 'Cliente não encontrado.'], REST_Controller::HTTP_NOT_FOUND);
        }

        return $cliente;
    }

    /** @return array<string, mixed> */
    private function linha(?object $d): array
    {
        return [
            'id' => (int) $d->id,
            'clientes_id' => (int) $d->clientes_id,
            'nome' => (string) $d->nome,
            'parentesco' => (string) $d->parentesco,
            'nascimento' => $d->nascimento,
        ];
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
