<?php

require_once APPPATH . 'helpers/agenda_helper.php';
require_once APPPATH . 'models/Agenda_model.php';
require_once APPPATH . 'controllers/api/v1/AgendaController.php';

/** Reserva de horário pela API (POST /agenda): controller e model reais sobre um SQLite. */
final class ApiAgendaReservaTest extends MaposTestCase
{
    private object $permission;

    protected function setUp(): void
    {
        parent::setUp();

        foreach ([
            'CREATE TABLE usuarios (idUsuarios INTEGER PRIMARY KEY AUTOINCREMENT, nome TEXT, situacao INTEGER DEFAULT 1)',
            'CREATE TABLE clientes (idClientes INTEGER PRIMARY KEY, nomeCliente TEXT)',
            'CREATE TABLE dependentes (id INTEGER PRIMARY KEY, nome TEXT)',
            'CREATE TABLE os (idOs INTEGER PRIMARY KEY, clientes_id INTEGER, dependente_id INTEGER, status TEXT, deslocamento_min INTEGER DEFAULT 0)',
            'CREATE TABLE servicos (idServicos INTEGER PRIMARY KEY, nome TEXT, duracao_min INTEGER DEFAULT 0)',
            'CREATE TABLE servicos_os (idServicos_os INTEGER PRIMARY KEY AUTOINCREMENT, os_id INTEGER, servicos_id INTEGER)',
            'CREATE TABLE agenda (id INTEGER PRIMARY KEY AUTOINCREMENT, os_id INTEGER, usuarios_id INTEGER, tipo TEXT, titulo TEXT, inicio TEXT, fim TEXT, ocupado_inicio TEXT, ocupado_fim TEXT, duracao_min INTEGER, deslocamento_min INTEGER DEFAULT 0, intervalo_min INTEGER DEFAULT 0, servicos_json TEXT, cancelado INTEGER DEFAULT 0)',
            "INSERT INTO usuarios (nome, situacao) VALUES ('Rafaela', 1), ('Inativa', 0)",
            "INSERT INTO clientes VALUES (1, 'Gabrielly')",
            "INSERT INTO servicos VALUES (1, 'Perfuração Humanizada — Baby', 60), (2, 'Brinco extra', 15), (3, 'Sem duração', 0)",
            // OS 1: dois serviços, 30 min de deslocamento; OS 2: cancelada; OS 3: sem serviços; OS 4: serviço sem duração.
            "INSERT INTO os (idOs, clientes_id, status, deslocamento_min) VALUES (1, 1, 'Aberto', 30), (2, 1, 'Cancelado', 0), (3, 1, 'Aberto', 0), (4, 1, 'Aberto', 0)",
            'INSERT INTO servicos_os (os_id, servicos_id) VALUES (1, 1), (1, 2), (2, 1), (4, 3)',
        ] as $sql) {
            $this->db->query($sql);
        }

        $this->permission = new class() {
            /** @var list<string> */
            public array $negadas = [];

            public function checkPermission($nivel, $acao): bool
            {
                return ! in_array($acao, $this->negadas, true);
            }
        };
    }

    /** @return array{code: int, data: array} */
    private function reservar(array $corpo): array
    {
        $model = $this->makeInstance(Agenda_model::class);
        $this->setPrivateProperty($model, 'db', $this->db);
        $controller = new class($model, $this->permission, $this->db, $corpo) extends AgendaController {
            public $agenda_model;

            public $permission;

            public $db;

            public $load;

            public function __construct($model, $permission, $db, private array $entrada)
            {
                $this->agenda_model = $model;
                $this->permission = $permission;
                $this->db = $db;
                $this->load = new class() {
                    public function __call($nome, $args)
                    {
                        return null;
                    }
                };
            }

            public function __destruct()
            {
            }

            public function response($data = null, $http_code = null, $continue = false)
            {
                throw new RuntimeException(json_encode(['code' => $http_code, 'data' => $data]));
            }

            public function logged_user($reGenToken = false)
            {
                return (object) ['level' => 1, 'usuario' => (object) ['idUsuarios' => 9]];
            }

            public function log_app($task, $nome_usuario = '')
            {
            }

            protected function corpo(): array
            {
                return $this->entrada;
            }
        };

        try {
            $controller->index_post();
        } catch (RuntimeException $e) {
            return json_decode($e->getMessage(), true);
        }
        self::fail('response() não foi chamado');
    }

    private function reservas(): int
    {
        return $this->db->where('cancelado', 0)->count_all_results('agenda');
    }

    public function testReservaComDuracaoEServicosDaOsEDeslocamentoDaOs(): void
    {
        $r = $this->reservar(['os_id' => 1, 'usuarios_id' => 1, 'inicio' => '2026-12-09T09:00']);

        $this->assertSame(201, $r['code']);
        $this->assertSame('2026-12-09 09:00:00', $r['data']['result']['inicio']);
        $this->assertSame('2026-12-09 10:15:00', $r['data']['result']['fim']);
        $this->assertSame('Perfuração Humanizada — Baby + Brinco extra', $r['data']['result']['titulo']);

        $linha = $this->db->where('id', $r['data']['result']['id'])->get('agenda')->row();
        $this->assertSame('atendimento', $linha->tipo);
        $this->assertSame('2026-12-09 08:30:00', $linha->ocupado_inicio);
        $this->assertSame([1, 2], array_column(json_decode($linha->servicos_json, true), 'id'));
    }

    public function testDuracaoInformadaSubstituiASomaDosServicos(): void
    {
        $r = $this->reservar(['os_id' => 1, 'usuarios_id' => 1, 'inicio' => '2026-12-09 14:00', 'duracao_min' => 40, 'deslocamento_min' => 0]);

        $this->assertSame(201, $r['code']);
        $this->assertSame('2026-12-09 14:40:00', $r['data']['result']['fim']);
    }

    public function testMesmoHorarioRepetidoOuConflitanteNaoGravaDeNovo(): void
    {
        $this->assertSame(201, $this->reservar(['os_id' => 1, 'usuarios_id' => 1, 'inicio' => '2026-12-09T09:00'])['code']);

        $repetida = $this->reservar(['os_id' => 1, 'usuarios_id' => 1, 'inicio' => '2026-12-09T09:00']);
        $this->assertSame(409, $repetida['code']);
        $this->assertArrayHasKey('id', $repetida['data']['result']);

        // Outra OS no mesmo período da mesma profissional (incluindo o deslocamento) conflita.
        $this->db->query('INSERT INTO servicos_os (os_id, servicos_id) VALUES (3, 1)');
        $this->assertSame(409, $this->reservar(['os_id' => 3, 'usuarios_id' => 1, 'inicio' => '2026-12-09T08:45'])['code']);
        $this->assertSame(1, $this->reservas());
    }

    public function testRegrasDoAtendimentoNaoGravam(): void
    {
        $this->assertSame(404, $this->reservar(['os_id' => 99, 'usuarios_id' => 1, 'inicio' => '2026-12-09T09:00'])['code']);
        $this->assertSame(409, $this->reservar(['os_id' => 2, 'usuarios_id' => 1, 'inicio' => '2026-12-09T09:00'])['code']);
        $this->assertSame(409, $this->reservar(['os_id' => 3, 'usuarios_id' => 1, 'inicio' => '2026-12-09T09:00'])['code']);
        $this->assertSame(400, $this->reservar(['os_id' => 4, 'usuarios_id' => 1, 'inicio' => '2026-12-09T09:00'])['code']);
        $this->assertSame(0, $this->reservas());
    }

    public function testCamposInvalidosDao400(): void
    {
        foreach ([
            [],
            ['os_id' => 1, 'usuarios_id' => 1, 'inicio' => '09/12/2026 09:00'],
            ['os_id' => 1, 'usuarios_id' => 1, 'inicio' => '2026-02-30T09:00'],
            ['os_id' => 1, 'usuarios_id' => 2, 'inicio' => '2026-12-09T09:00'],
            ['os_id' => 1, 'usuarios_id' => 1, 'inicio' => '2026-12-09T09:00', 'duracao_min' => -5],
            ['os_id' => 'abc', 'usuarios_id' => 1, 'inicio' => '2026-12-09T09:00'],
        ] as $corpo) {
            $this->assertSame(400, $this->reservar($corpo)['code'], json_encode($corpo));
        }
        $this->assertSame(0, $this->reservas());
    }

    public function testSemPermissaoDeEditarOsNaoReserva(): void
    {
        $this->permission->negadas = ['eOs'];

        $this->assertSame(403, $this->reservar(['os_id' => 1, 'usuarios_id' => 1, 'inicio' => '2026-12-09T09:00'])['code']);
        $this->assertSame(0, $this->reservas());
    }
}
