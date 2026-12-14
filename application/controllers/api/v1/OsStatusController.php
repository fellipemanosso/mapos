<?php

if (! defined('BASEPATH')) {
    exit('No direct script access allowed');
}

require_once __DIR__ . '/../../../libraries/REST_Controller.php';

/**
 * Muda só o status de um atendimento (OS) pela API. Cancelar e faturar ficam fora (mexem em
 * estoque e faturamento) e a OS cancelada ou faturada não é reaberta por aqui. Itens, valores
 * e pagamentos não são tocados, então vale também para atendimentos com valores confirmados.
 */
class OsStatusController extends REST_Controller
{
    public const STATUS_PERMITIDOS = ['Aberto', 'Aprovado', 'Em Andamento', 'Aguardando Peças', 'Finalizado'];

    public function __construct()
    {
        parent::__construct();

        $this->load->model('os_model');
    }

    /** Corpo JSON: {"status": "Finalizado"}. */
    public function index_post($id)
    {
        $usuario = $this->logged_user();
        if (! $this->permission->checkPermission($usuario->level, 'eOs')) {
            $this->response([
                'status' => false,
                'message' => 'Você não está autorizado a editar OS.',
            ], REST_Controller::HTTP_FORBIDDEN);
        }

        $os = ctype_digit((string) $id) ? $this->os_model->getById((int) $id) : null;
        if (! $os) {
            $this->response(['status' => false, 'message' => 'OS não encontrada.'], REST_Controller::HTTP_NOT_FOUND);
        }

        $pedido = (string) ($this->corpo()['status'] ?? '');
        $novo = null;
        foreach (self::STATUS_PERMITIDOS as $permitido) {
            if (mb_strtolower($permitido) === mb_strtolower(trim($pedido))) {
                $novo = $permitido;
            }
        }
        if ($novo === null) {
            $this->response([
                'status' => false,
                'message' => 'Status inválido. Use: ' . implode(', ', self::STATUS_PERMITIDOS) . '.',
            ], REST_Controller::HTTP_BAD_REQUEST);
        }

        // "faturado" também fica 1 quando os recebimentos confirmam os valores; só o faturamento do
        // fluxo anterior (faturado sem valores confirmados) e o status Faturado/Cancelado bloqueiam.
        $legado = (int) $os->faturado === 1 && ! (int) $os->financeiro_confirmado;
        if ($os->status === 'Cancelado' || $os->status === 'Faturado' || $legado) {
            $this->response([
                'status' => false,
                'message' => 'Este atendimento está ' . ($os->status === 'Cancelado' ? 'cancelado' : 'faturado') . ' e o status não pode ser mudado por aqui.',
            ], REST_Controller::HTTP_CONFLICT);
        }

        if ($os->status !== $novo) {
            $this->db->where('idOs', (int) $os->idOs)->update('os', ['status' => $novo]);
            $this->os_model->registrarStatus((int) $os->idOs, (string) $os->status, $novo, (int) $usuario->usuario->idUsuarios);
            $this->log_app('Mudou o status da OS #' . (int) $os->idOs . ' de ' . $os->status . ' para ' . $novo . ' pela API.');
        }

        $this->response([
            'status' => true,
            'message' => 'Status do atendimento atualizado.',
            'result' => ['os_id' => (int) $os->idOs, 'status_os' => $novo, 'status_anterior' => (string) $os->status],
        ], REST_Controller::HTTP_OK);
    }

    protected function corpo(): array
    {
        $corpo = json_decode((string) file_get_contents('php://input'), true);

        return is_array($corpo) ? $corpo : [];
    }
}
