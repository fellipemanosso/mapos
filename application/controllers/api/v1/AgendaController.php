<?php

if (! defined('BASEPATH')) {
    exit('No direct script access allowed');
}

require_once __DIR__ . '/../../../libraries/REST_Controller.php';

/** Horários da agenda de atendimentos pela API (somente leitura). */
class AgendaController extends REST_Controller
{
    private const DIAS_MAXIMO = 366;

    private const ITENS_MAXIMO = 100;

    public function __construct()
    {
        parent::__construct();

        $this->load->model('agenda_model');
        $this->load->helper('general');
    }

    /** Reservas com início entre de e ate (AAAA-MM-DD; padrão: hoje e os 6 dias seguintes). Filtro opcional: search. */
    public function index_get()
    {
        if (! $this->permission->checkPermission($this->logged_user()->level, 'vOs')) {
            $this->response([
                'status' => false,
                'message' => 'Você não está autorizado a Visualizar OS.',
            ], REST_Controller::HTTP_FORBIDDEN);
        }
        if (! $this->db->table_exists('agenda')) {
            $this->response(['status' => false, 'message' => 'Atualize o banco de dados antes de usar a agenda.'], REST_Controller::HTTP_SERVICE_UNAVAILABLE);
        }

        $hoje = date('Y-m-d');
        $de = $this->dataDaConsulta('de', $hoje);
        $ate = $this->dataDaConsulta('ate', date('Y-m-d', strtotime($de . ' +6 days')));
        if ($ate < $de) {
            $this->response(['status' => false, 'message' => 'A data final não pode ser anterior à inicial.'], REST_Controller::HTTP_BAD_REQUEST);
        }
        if ((strtotime($ate) - strtotime($de)) / 86400 > self::DIAS_MAXIMO) {
            $this->response(['status' => false, 'message' => 'O período pode ter no máximo ' . self::DIAS_MAXIMO . ' dias.'], REST_Controller::HTTP_BAD_REQUEST);
        }

        $busca = trim((string) $this->get('search', true));
        $itens = [];
        foreach ($this->agenda_model->listar($de . ' 00:00:00', date('Y-m-d', strtotime($ate . ' +1 day')) . ' 00:00:00') as $reserva) {
            $dia = substr((string) $reserva->inicio, 0, 10);
            if ($dia < $de || $dia > $ate) {
                continue;
            }
            if ($busca !== '' && ! $this->contem($busca, [$reserva->nomeCliente ?? '', $reserva->beneficiario ?? '', $reserva->titulo ?? ''])) {
                continue;
            }
            $itens[] = [
                'id' => (int) $reserva->id,
                'os_id' => $reserva->os_id !== null ? (int) $reserva->os_id : null,
                'cliente' => (string) ($reserva->nomeCliente ?? ''),
                'beneficiario' => $reserva->beneficiario,
                'titulo' => (string) $reserva->titulo,
                'tipo' => (string) $reserva->tipo,
                'profissional' => (string) $reserva->profissional,
                'inicio' => (string) $reserva->inicio,
                'fim' => (string) $reserva->fim,
            ];
        }

        $this->response([
            'status' => true,
            'message' => 'Listando a agenda',
            'result' => [
                'itens' => array_slice($itens, 0, self::ITENS_MAXIMO),
                'total' => count($itens),
            ],
        ], REST_Controller::HTTP_OK);
    }

    private function dataDaConsulta(string $campo, string $padrao): string
    {
        $valor = trim((string) $this->get($campo, true));
        if ($valor === '') {
            return $padrao;
        }
        $data = dataIsoParaYmd($valor);
        if ($data === null) {
            $this->response(['status' => false, 'message' => "Informe '{$campo}' como AAAA-MM-DD."], REST_Controller::HTTP_BAD_REQUEST);
        }

        return $data;
    }

    /** @param list<string> $campos */
    private function contem(string $busca, array $campos): bool
    {
        foreach ($campos as $campo) {
            if (mb_stripos((string) $campo, $busca) !== false) {
                return true;
            }
        }

        return false;
    }
}
