<?php

require_once APPPATH . 'helpers/dependentes_helper.php';
require_once APPPATH . 'models/Dependentes_model.php';
require_once APPPATH . 'controllers/api/v1/DependentesController.php';

/** Dependentes de um cliente pela API: executa o controller real sobre um SQLite. */
final class ApiDependentesTest extends MaposTestCase
{
    private object $permission;

    protected function setUp(): void
    {
        parent::setUp();

        foreach ([
            'CREATE TABLE clientes (idClientes INTEGER PRIMARY KEY, nomeCliente TEXT, fornecedor INTEGER DEFAULT 0)',
            'CREATE TABLE dependentes (id INTEGER PRIMARY KEY AUTOINCREMENT, clientes_id INTEGER, nome TEXT, nascimento TEXT, parentesco TEXT)',
            "INSERT INTO clientes VALUES (1, 'Gabrielly', 0), (2, 'Outra Mãe', 0), (3, 'Fornecedor X', 1)",
            "INSERT INTO dependentes (clientes_id, nome, nascimento, parentesco) VALUES (1, 'Cecília', NULL, 'filha'), (2, 'Helena', NULL, 'filha')",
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
    }

    private function controller(array $corpo = []): object
    {
        $clientes = new class($this->db) {
            public function __construct(private object $db)
            {
            }

            public function getById($id)
            {
                return $this->db->where('idClientes', $id)->get('clientes')->row();
            }
        };
        $dependentes = $this->makeInstance(Dependentes_model::class);
        $this->setPrivateProperty($dependentes, 'db', $this->db);

        return new class($clientes, $dependentes, $this->permission, $this->db, $corpo) extends DependentesController {
            public $clientes_model;

            public $dependentes_model;

            public $permission;

            public $db;

            public $load;

            public function __construct($clientes, $dependentes, $permission, $db, private array $entrada)
            {
                $this->clientes_model = $clientes;
                $this->dependentes_model = $dependentes;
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
    private function chamar(string $metodo, int|string $cliente, array $corpo = []): array
    {
        try {
            $this->controller($corpo)->{$metodo}($cliente);
        } catch (RuntimeException $e) {
            return json_decode($e->getMessage(), true);
        }
        self::fail('response() não foi chamado');
    }

    private function total(int $cliente): int
    {
        return $this->db->where('clientes_id', $cliente)->count_all_results('dependentes');
    }

    public function testListaSoOsDependentesDoCliente(): void
    {
        $r = $this->chamar('index_get', 1);

        $this->assertSame(200, $r['code']);
        $this->assertSame(['Cecília'], array_column($r['data']['result'], 'nome'));
    }

    public function testCadastraDependenteNoClienteDaUrl(): void
    {
        $r = $this->chamar('index_post', 1, ['nome' => ' Maria Clara ', 'parentesco' => 'filha', 'nascimento' => '2026-10-01']);

        $this->assertSame(201, $r['code']);
        $this->assertSame('Maria Clara', $r['data']['result']['nome']);
        $this->assertSame(1, $r['data']['result']['clientes_id']);
        $this->assertSame(2, $this->total(1));
        $this->assertSame(1, $this->total(2));
    }

    public function testNomeRepetidoNoMesmoClienteDa409ComODependenteExistente(): void
    {
        $r = $this->chamar('index_post', 1, ['nome' => 'cecília', 'parentesco' => 'filha']);

        $this->assertSame(409, $r['code']);
        $this->assertSame('Cecília', $r['data']['result']['nome']);
        $this->assertSame(1, $this->total(1));
    }

    public function testMesmoNomeEmOutroClienteEPermitido(): void
    {
        $this->assertSame(201, $this->chamar('index_post', 2, ['nome' => 'Cecília', 'parentesco' => 'filha'])['code']);
    }

    public function testDadosInvalidosNaoGravam(): void
    {
        $r = $this->chamar('index_post', 1, ['nome' => '', 'parentesco' => '', 'nascimento' => '2999-01-01']);

        $this->assertSame(400, $r['code']);
        $this->assertSame(1, $this->total(1));
    }

    public function testSemPermissaoDeEdicaoNegaESemGravar(): void
    {
        $this->permission->negadas = ['eCliente'];

        $this->assertSame(403, $this->chamar('index_post', 1, ['nome' => 'Nova', 'parentesco' => 'filha'])['code']);
        $this->assertSame(1, $this->total(1));

        $this->permission->negadas = ['vCliente'];
        $this->assertSame(403, $this->chamar('index_get', 1)['code']);
    }

    public function testClienteInexistenteOuFornecedorDa404(): void
    {
        $this->assertSame(404, $this->chamar('index_get', 99)['code']);
        $this->assertSame(404, $this->chamar('index_post', 3, ['nome' => 'X', 'parentesco' => 'filha'])['code']);
        $this->assertSame(404, $this->chamar('index_get', 'abc')['code']);
    }
}
