<?php

require_once APPPATH . 'controllers/api/v1/OsStatusController.php';

/** Mudança de status de uma OS pela API: executa o método real sobre um SQLite. */
final class ApiOsStatusTest extends MaposTestCase
{
    private object $permission;

    /** @var list<array> */
    private array $historico = [];

    protected function setUp(): void
    {
        parent::setUp();

        foreach ([
            'CREATE TABLE os (idOs INTEGER PRIMARY KEY, status TEXT, faturado INTEGER DEFAULT 0, financeiro_confirmado INTEGER DEFAULT 0)',
            "INSERT INTO os VALUES (1, 'Aberto', 0, 0), (2, 'Cancelado', 0, 0), (3, 'Aberto', 1, 0), (4, 'Aberto', 1, 1), (5, 'Faturado', 1, 1)",
        ] as $sql) {
            $this->db->query($sql);
        }

        $this->permission = new class() {
            public array $negadas = [];

            public function checkPermission($nivel, $acao): bool
            {
                return ! in_array($acao, $this->negadas, true);
            }
        };
        $this->historico = [];
    }

    private function controller(array $corpo): object
    {
        $db = $this->db;
        $historico = &$this->historico;
        $osModel = new class($db, $historico) {
            public function __construct(private object $db, private array &$historico)
            {
            }

            public function getById($id)
            {
                return $this->db->where('idOs', $id)->get('os')->row();
            }

            public function registrarStatus($id, $antes, $depois, $usuario): void
            {
                $this->historico[] = [$id, $antes, $depois, $usuario];
            }
        };

        return new class($osModel, $this->permission, $db, $corpo) extends OsStatusController {
            public $os_model;

            public $permission;

            public $db;

            public $load;

            public function __construct($osModel, $permission, $db, private array $entrada)
            {
                $this->os_model = $osModel;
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
    }

    /** @return array{code: int, data: array} */
    private function chamar(int|string $id, array $corpo): array
    {
        try {
            $this->controller($corpo)->index_post($id);
        } catch (RuntimeException $e) {
            return json_decode($e->getMessage(), true);
        }
        self::fail('response() não foi chamado');
    }

    private function statusDaOs(int $id): string
    {
        return (string) $this->db->where('idOs', $id)->get('os')->row()->status;
    }

    public function testFinalizaEGravaHistorico(): void
    {
        $r = $this->chamar(1, ['status' => 'finalizado']);

        $this->assertSame(200, $r['code']);
        $this->assertSame('Finalizado', $this->statusDaOs(1));
        $this->assertSame([[1, 'Aberto', 'Finalizado', 9]], $this->historico);
    }

    /** Os recebimentos marcam faturado=1 junto com financeiro_confirmado=1: não é o faturamento antigo. */
    public function testFuncionaComValoresConfirmadosPorRecebimentos(): void
    {
        $this->assertSame(200, $this->chamar(4, ['status' => 'Finalizado'])['code']);
        $this->assertSame('Finalizado', $this->statusDaOs(4));
    }

    public function testStatusIgualNaoGravaHistorico(): void
    {
        $this->assertSame(200, $this->chamar(1, ['status' => 'Aberto'])['code']);
        $this->assertSame([], $this->historico);
    }

    /** @return array<string, array{int, string}> */
    public static function recusados(): array
    {
        return [
            'cancelada não reabre' => [2, 'Aberto'],
            'faturada no fluxo antigo' => [3, 'Finalizado'],
            'status Faturado' => [5, 'Aberto'],
        ];
    }

    #[PHPUnit\Framework\Attributes\DataProvider('recusados')]
    public function testOsFechadaNaoMudaDeStatus(int $id, string $novo): void
    {
        $antes = $this->statusDaOs($id);
        $this->assertSame(409, $this->chamar($id, ['status' => $novo])['code']);
        $this->assertSame($antes, $this->statusDaOs($id));
        $this->assertSame([], $this->historico);
    }

    #[PHPUnit\Framework\Attributes\DataProvider('invalidos')]
    public function testStatusForaDaListaECancelarNaoPassam(string $pedido): void
    {
        $this->assertSame(400, $this->chamar(1, ['status' => $pedido])['code']);
        $this->assertSame('Aberto', $this->statusDaOs(1));
    }

    /** @return array<string, array{string}> */
    public static function invalidos(): array
    {
        return ['cancelar' => ['Cancelado'], 'faturar' => ['Faturado'], 'vazio' => [''], 'inventado' => ['Perdido']];
    }

    public function testSemPermissaoDeEdicaoNegaESemMudar(): void
    {
        $this->permission->negadas = ['eOs'];
        $this->assertSame(403, $this->chamar(1, ['status' => 'Finalizado'])['code']);
        $this->assertSame('Aberto', $this->statusDaOs(1));
    }

    public function testOsInexistente(): void
    {
        $this->assertSame(404, $this->chamar(99, ['status' => 'Finalizado'])['code']);
        $this->assertSame(404, $this->chamar('abc', ['status' => 'Finalizado'])['code']);
    }
}
