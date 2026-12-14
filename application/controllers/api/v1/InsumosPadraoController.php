<?php

if (! defined('BASEPATH')) {
    exit('No direct script access allowed');
}

require_once __DIR__ . '/../../../libraries/REST_Controller.php';

/**
 * Insumos padrão de um atendimento (OS) pela API: a mesma baixa por item de serviço do
 * Custos_model (servico_insumos e atendimento_insumos_padrao), com as permissões da tela de custos.
 */
class InsumosPadraoController extends REST_Controller
{
    public function __construct()
    {
        parent::__construct();

        $this->load->model('custos_model');
        $this->load->helper(['general', 'financeiro', 'insumos']);
    }

    /** Prévia: o que seria baixado agora e o custo pelos lotes atuais. Nada é gravado. */
    public function index_get($id)
    {
        $this->exigirPermissoes(['vOs', 'rFinanceiro'], 'ver os custos do atendimento (permissões vOs e rFinanceiro)');
        $os = $this->atendimento($id);

        try {
            $resultado = $this->custos_model->simularPadroes((int) $os->idOs, (int) $this->logged_user()->usuario->idUsuarios);
        } catch (DomainException $e) {
            $this->response(['status' => false, 'message' => $e->getMessage()], REST_Controller::HTTP_CONFLICT);

            return;
        }

        $this->response([
            'status' => true,
            'message' => 'Prévia dos insumos padrão do atendimento',
            'result' => $this->resultado($os, $resultado, true),
        ], REST_Controller::HTTP_OK);
    }

    /**
     * Baixa do estoque os insumos padrão dos serviços do atendimento, uma vez por item de serviço:
     * itens já baixados são pulados, então repetir não baixa de novo. Tudo ou nada.
     */
    public function index_post($id)
    {
        $this->exigirPermissoes(['vOs', 'rFinanceiro', 'eOs', 'eInsumo'], 'baixar insumos padrão (permissões vOs, rFinanceiro, eOs e eInsumo)');
        $os = $this->atendimento($id);

        try {
            $resultado = $this->custos_model->aplicarPadroes((int) $os->idOs, (int) $this->logged_user()->usuario->idUsuarios);
        } catch (DomainException $e) {
            $this->response(['status' => false, 'message' => $e->getMessage()], REST_Controller::HTTP_CONFLICT);

            return;
        }

        if ($resultado['consumidos'] !== []) {
            $this->log_app('Baixou insumos padrão do atendimento #' . (int) $os->idOs . ' pela API (custo R$ ' . number_format($resultado['custo'] / 100, 2, ',', '.') . ').');
        }

        $this->response([
            'status' => true,
            'message' => $resultado['consumidos'] !== [] ? 'Insumos padrão baixados.' : 'Nenhum insumo padrão a baixar.',
            'result' => $this->resultado($os, $resultado, false),
        ], $resultado['consumidos'] !== [] ? REST_Controller::HTTP_CREATED : REST_Controller::HTTP_OK);
    }

    private function atendimento($id): object
    {
        if (! $this->db->table_exists('atendimento_insumos_padrao')) {
            $this->response(['status' => false, 'message' => 'Atualize o banco de dados antes de usar os insumos padrão.'], REST_Controller::HTTP_SERVICE_UNAVAILABLE);
        }
        $os = ctype_digit((string) $id)
            ? $this->db->select('os.idOs, os.status, clientes.nomeCliente')->from('os')
                ->join('clientes', 'clientes.idClientes = os.clientes_id', 'left')->where('os.idOs', (int) $id)->get()->row()
            : null;
        if (! $os) {
            $this->response(['status' => false, 'message' => 'OS não encontrada.'], REST_Controller::HTTP_NOT_FOUND);
        }
        if ($os->status === 'Cancelado') {
            $this->response(['status' => false, 'message' => 'Atendimento cancelado: os insumos padrão não são baixados.'], REST_Controller::HTTP_CONFLICT);
        }

        return $os;
    }

    /**
     * @param array{consumidos: list<array{insumo_id: int, insumo: string, unidade: string, quantidade: int, custo: int}>, servicos: list<array{item_id: int, servico_id: int, servico: string, situacao: string}>, custo: int} $resultado
     *
     * @return array<string, mixed>
     */
    private function resultado(object $os, array $resultado, bool $previa): array
    {
        return [
            'os_id' => (int) $os->idOs,
            'cliente' => (string) ($os->nomeCliente ?? ''),
            'previa' => $previa,
            'consumidos' => array_map(static fn (array $c) => [
                'insumo_id' => $c['insumo_id'],
                'insumo' => $c['insumo'],
                'unidade' => $c['unidade'],
                'quantidade' => insumoDecimal($c['quantidade']),
                'custo' => financeiroDecimal($c['custo']),
            ], $resultado['consumidos']),
            'custo_total' => financeiroDecimal($resultado['custo']),
            'servicos' => array_map(static fn (array $s) => [
                'item_id' => $s['item_id'],
                'servico_id' => $s['servico_id'],
                'servico' => $s['servico'],
                'situacao' => $previa && $s['situacao'] === 'baixado' ? 'a_baixar' : $s['situacao'],
            ], $resultado['servicos']),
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
