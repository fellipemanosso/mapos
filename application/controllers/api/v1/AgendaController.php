<?php

if (! defined('BASEPATH')) {
    exit('No direct script access allowed');
}

require_once __DIR__ . '/../../../libraries/REST_Controller.php';

/** Horários da agenda de atendimentos pela API: consulta e reserva de horário para um atendimento existente. */
class AgendaController extends REST_Controller
{
    private const DIAS_MAXIMO = 366;

    private const ITENS_MAXIMO = 100;

    public function __construct()
    {
        parent::__construct();

        $this->load->model('agenda_model');
        $this->load->helper(['general', 'agenda']);
    }

    /**
     * Reserva o horário de um atendimento (OS) existente, com as regras da tela da agenda:
     * os_id, usuarios_id (profissional ativa), inicio (AAAA-MM-DDTHH:MM, horário de São Paulo)
     * e, opcionais, duracao_min (padrão: soma das durações dos serviços da OS),
     * deslocamento_min (padrão: o da OS) e intervalo_min. Os serviços vêm da própria OS.
     */
    public function index_post()
    {
        if (! $this->permission->checkPermission($this->logged_user()->level, 'eOs')) {
            $this->response([
                'status' => false,
                'message' => 'Você não está autorizado a editar a agenda.',
            ], REST_Controller::HTTP_FORBIDDEN);
        }
        if (! $this->db->table_exists('agenda')) {
            $this->response(['status' => false, 'message' => 'Atualize o banco de dados antes de usar a agenda.'], REST_Controller::HTTP_SERVICE_UNAVAILABLE);
        }

        $corpo = $this->corpo();
        $erros = [];
        $inteiro = static function ($valor): ?int {
            if (is_int($valor)) {
                return $valor;
            }

            return is_string($valor) && ctype_digit(trim($valor)) ? (int) trim($valor) : null;
        };
        $osId = $inteiro($corpo['os_id'] ?? null);
        if (! $osId) {
            $erros['os_id'] = 'Informe o atendimento (os_id).';
        }
        $profissional = $inteiro($corpo['usuarios_id'] ?? null);
        if (! $profissional) {
            $erros['usuarios_id'] = 'Informe a profissional (usuarios_id).';
        }
        $inicio = is_string($corpo['inicio'] ?? null) ? str_replace(' ', 'T', trim($corpo['inicio'])) : '';
        $minutos = [];
        foreach (['duracao_min', 'deslocamento_min', 'intervalo_min'] as $campo) {
            if (! array_key_exists($campo, $corpo) || $corpo[$campo] === null || $corpo[$campo] === '') {
                continue;
            }
            $valor = $inteiro($corpo[$campo]);
            if ($valor === null || $valor < 0) {
                $erros[$campo] = 'Use minutos inteiros, sem valores negativos.';
            } else {
                $minutos[$campo] = $valor;
            }
        }
        if ($erros !== []) {
            $this->recusar($erros);
        }

        $os = $this->db->where('idOs', $osId)->get('os')->row();
        if (! $os) {
            $this->response(['status' => false, 'message' => 'Atendimento não encontrado.'], REST_Controller::HTTP_NOT_FOUND);
        }
        if ($os->status === 'Cancelado') {
            $this->response(['status' => false, 'message' => 'Este atendimento está cancelado.'], REST_Controller::HTTP_CONFLICT);
        }
        if (! $this->db->where('idUsuarios', $profissional)->where('situacao', 1)->get('usuarios')->row()) {
            $this->recusar(['usuarios_id' => 'Escolha uma profissional ativa.']);
        }

        $servicos = [];
        foreach ($this->db->select('servicos.idServicos, servicos.nome, servicos.duracao_min')->from('servicos_os')
            ->join('servicos', 'servicos.idServicos = servicos_os.servicos_id')
            ->where('servicos_os.os_id', $osId)->order_by('servicos_os.idServicos_os', 'asc')->get()->result() as $servico) {
            $servicos[(int) $servico->idServicos] ??= $servico;
        }
        if ($servicos === []) {
            $this->response(['status' => false, 'message' => 'Adicione ao menos um serviço ao atendimento antes de agendar.'], REST_Controller::HTTP_CONFLICT);
        }

        $duracao = $minutos['duracao_min'] ?? (int) array_sum(array_map(static fn ($s) => (int) $s->duracao_min, $servicos));
        if ($duracao < 1) {
            $this->recusar(['duracao_min' => 'Os serviços deste atendimento não têm duração cadastrada; informe duracao_min.']);
        }
        $deslocamento = $minutos['deslocamento_min'] ?? (int) ($os->deslocamento_min ?? 0);
        $intervalo = $minutos['intervalo_min'] ?? 0;
        $periodo = agendaPeriodo($inicio, $duracao, $deslocamento, $intervalo);
        if ($periodo === null) {
            $this->recusar(['inicio' => 'Informe inicio como AAAA-MM-DDTHH:MM, duração de 1 a 1.440 minutos e intervalos de até 720 minutos.']);
        }

        $repetida = $this->db->where('os_id', $osId)->where('inicio', $periodo['inicio'])->where('cancelado', 0)->get('agenda')->row();
        if ($repetida) {
            $this->response([
                'status' => false,
                'message' => 'Este atendimento já está agendado neste horário.',
                'result' => ['id' => (int) $repetida->id],
            ], REST_Controller::HTTP_CONFLICT);
        }

        $titulo = implode(' + ', array_map(static fn ($s) => (string) $s->nome, $servicos));
        if (mb_strlen($titulo) > 255) {
            $titulo = mb_substr($titulo, 0, 252) . '...';
        }
        $dados = $periodo + [
            'os_id' => $osId,
            'usuarios_id' => $profissional,
            'tipo' => 'atendimento',
            'titulo' => $titulo,
            'duracao_min' => $duracao,
            'deslocamento_min' => $deslocamento,
            'intervalo_min' => $intervalo,
            'pacote_sessao_id' => null,
            'servicos_json' => json_encode(array_values(array_map(static fn ($s) => ['id' => (int) $s->idServicos, 'nome' => $s->nome, 'duracao_min' => (int) $s->duracao_min], $servicos))),
        ];
        if (! $this->db->field_exists('pacote_sessao_id', 'agenda')) {
            unset($dados['pacote_sessao_id']);
        }

        $id = null;
        try {
            $id = $this->agenda_model->reservar($dados, null);
        } catch (DomainException $e) {
            $this->response(['status' => false, 'message' => $e->getMessage()], REST_Controller::HTTP_CONFLICT);
        }
        if (! $id) {
            $this->response(['status' => false, 'message' => 'Não foi possível reservar. Tente novamente.'], REST_Controller::HTTP_INTERNAL_SERVER_ERROR);
        }

        $this->log_app('Reservou o horário #' . $id . ' do atendimento #' . $osId . ' pela API.');

        $this->response([
            'status' => true,
            'message' => 'Horário reservado.',
            'result' => [
                'id' => $id,
                'os_id' => $osId,
                'usuarios_id' => $profissional,
                'titulo' => $titulo,
                'inicio' => $periodo['inicio'],
                'fim' => $periodo['fim'],
                'duracao_min' => $duracao,
            ],
        ], REST_Controller::HTTP_CREATED);
    }

    protected function corpo(): array
    {
        $corpo = json_decode((string) file_get_contents('php://input'), true);

        return is_array($corpo) ? $corpo : [];
    }

    /** @param array<string, string> $erros */
    private function recusar(array $erros): void
    {
        $this->response([
            'status' => false,
            'message' => implode(' ', $erros),
            'errors' => $erros,
        ], REST_Controller::HTTP_BAD_REQUEST);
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
