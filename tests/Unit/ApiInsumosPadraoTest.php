<?php

require_once APPPATH . 'helpers/financeiro_helper.php';
require_once APPPATH . 'helpers/insumos_helper.php';
require_once APPPATH . 'helpers/fichas_helper.php';
require_once APPPATH . 'models/Custos_model.php';
require_once APPPATH . 'models/Insumos_model.php';
require_once APPPATH . 'controllers/api/v1/InsumosPadraoController.php';

/**
 * Insumos padrão de um atendimento pela API (GET prévia e POST baixa): controller e models
 * reais sobre um SQLite; response() vira exceção (na API ele encerra a requisição).
 */
final class ApiInsumosPadraoTest extends MaposTestCase
{
    private object $permission;

    private Custos_model $custos;

    /** @var list<string> */
    private array $logs = [];

    protected function setUp(): void
    {
        parent::setUp();

        foreach ([
            'clientes (idClientes INTEGER PRIMARY KEY, nomeCliente TEXT)',
            'os (idOs INTEGER PRIMARY KEY, clientes_id INTEGER, status TEXT)',
            'insumos (id INTEGER PRIMARY KEY AUTOINCREMENT, nome TEXT, unidade TEXT, minimo NUMERIC)',
            'insumo_lotes (id INTEGER PRIMARY KEY AUTOINCREMENT, insumo_id INTEGER, lote TEXT, validade TEXT, saldo NUMERIC, custo_unitario NUMERIC, criado_em TEXT)',
            'insumo_movimentos (id INTEGER PRIMARY KEY AUTOINCREMENT, lote_id INTEGER, os_id INTEGER, tipo TEXT, quantidade NUMERIC, custo NUMERIC, nota TEXT, usuarios_id INTEGER, criado_em TEXT, estornado_em TEXT, estornado_por INTEGER, chave TEXT UNIQUE)',
            'servicos (idServicos INTEGER PRIMARY KEY, nome TEXT)',
            'servicos_os (idServicos_os INTEGER PRIMARY KEY, os_id INTEGER, servicos_id INTEGER, quantidade NUMERIC)',
            'servico_insumos (id INTEGER PRIMARY KEY AUTOINCREMENT, servico_id INTEGER, insumo_id INTEGER, quantidade NUMERIC, UNIQUE(servico_id, insumo_id))',
            'atendimento_insumos_padrao (id INTEGER PRIMARY KEY AUTOINCREMENT, os_id INTEGER, item_id INTEGER, criado_em TEXT, UNIQUE(os_id, item_id))',
        ] as $sql) {
            $this->db->query('CREATE TABLE ' . $sql);
        }
        $this->db->query("INSERT INTO clientes VALUES (1, 'Gabrielly')");
        // OS 1: Perfuração (2×, com composição) e Brinco extra (sem composição); OS 2: cancelada.
        $this->db->query("INSERT INTO os VALUES (1, 1, 'Aberto'), (2, 1, 'Cancelado')");
        $this->db->query("INSERT INTO servicos VALUES (1, 'Perfuração'), (2, 'Brinco extra')");
        $this->db->query('INSERT INTO servicos_os VALUES (1, 1, 1, 2), (2, 1, 2, 1), (3, 2, 1, 1)');

        $estoque = $this->makeInstance(Insumos_model::class);
        $this->setPrivateProperty($estoque, 'db', $this->db);
        $estoque->cadastrar(['nome' => 'Gaze', 'unidade' => 'un', 'minimo' => 0]);
        $estoque->cadastrar(['nome' => 'Luva', 'unidade' => 'par', 'minimo' => 0]);
        // 10 gazes por R$ 20,00: R$ 2,00 cada.
        $estoque->movimentar(1, 'entrada', 10000, ['lote' => 'G-1', 'nota' => 'Compra', 'validade' => '2099-01-01', 'custo' => '20,00'], 1, str_repeat('a', 32));
        $this->custos = $this->makeInstance(Custos_model::class);
        $this->setPrivateProperty($this->custos, 'db', $this->db);
        $this->custos->estoque = $estoque;
        $this->custos->salvarPadrao(1, 1, 2000);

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
    private function chamar(string $metodo, $os): array
    {
        $teste = $this;
        $controller = new class($this->custos, $this->permission, $this->db, $teste) extends InsumosPadraoController {
            public $custos_model;

            public $permission;

            public $db;

            public $load;

            public function __construct($custos, $permission, $db, private ApiInsumosPadraoTest $teste)
            {
                $this->custos_model = $custos;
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
                $this->teste->registrarLog($task);
            }
        };

        try {
            $controller->{$metodo}($os);
        } catch (RuntimeException $e) {
            return json_decode($e->getMessage(), true);
        }
        self::fail('response() não foi chamado');
    }

    public function registrarLog(string $tarefa): void
    {
        $this->logs[] = $tarefa;
    }

    private function saldoGaze(): float
    {
        return (float) $this->db->where('insumo_id', 1)->get('insumo_lotes')->row()->saldo;
    }

    private function consumos(): int
    {
        return $this->db->where('tipo', 'consumo')->count_all_results('insumo_movimentos');
    }

    private function assertNadaGravado(): void
    {
        $this->assertSame(10.0, $this->saldoGaze());
        $this->assertSame(0, $this->consumos());
        $this->assertSame(0, $this->db->count_all('atendimento_insumos_padrao'));
        $this->assertSame([], $this->logs);
    }

    public function testBaixaOsInsumosERegistraOCusto(): void
    {
        $r = $this->chamar('index_post', 1);

        $this->assertSame(201, $r['code']);
        $this->assertSame([['insumo_id' => 1, 'insumo' => 'Gaze', 'unidade' => 'un', 'quantidade' => '4.000', 'custo' => '8.00']], $r['data']['result']['consumidos']);
        $this->assertSame('8.00', $r['data']['result']['custo_total']);
        $this->assertSame('Gabrielly', $r['data']['result']['cliente']);
        $this->assertFalse($r['data']['result']['previa']);
        $this->assertSame(6.0, $this->saldoGaze());
        $movimento = $this->db->where('tipo', 'consumo')->get('insumo_movimentos')->row();
        $this->assertSame(1, (int) $movimento->os_id);
        $this->assertSame(8.0, (float) $movimento->custo);
        $this->assertSame(9, (int) $movimento->usuarios_id);
        $this->assertCount(1, $this->logs);
        $this->assertStringContainsString('#1', $this->logs[0]);
    }

    public function testServicoSemComposicaoApareceComoPulado(): void
    {
        $r = $this->chamar('index_post', 1);

        $this->assertSame(
            [['servico' => 'Perfuração', 'situacao' => 'baixado'], ['servico' => 'Brinco extra', 'situacao' => 'sem_composicao']],
            array_map(static fn ($s) => ['servico' => $s['servico'], 'situacao' => $s['situacao']], $r['data']['result']['servicos'])
        );
        // O item sem composição não é marcado: se ganhar composição depois, ainda pode ser baixado.
        $this->assertSame(1, $this->db->count_all('atendimento_insumos_padrao'));
    }

    public function testSegundaChamadaNaoBaixaNadaAMais(): void
    {
        $this->assertSame(201, $this->chamar('index_post', 1)['code']);

        $r = $this->chamar('index_post', 1);

        $this->assertSame(200, $r['code']);
        $this->assertSame([], $r['data']['result']['consumidos']);
        $this->assertSame('0.00', $r['data']['result']['custo_total']);
        $this->assertSame('ja_baixado', $r['data']['result']['servicos'][0]['situacao']);
        $this->assertSame(6.0, $this->saldoGaze());
        $this->assertSame(1, $this->consumos());
        $this->assertCount(1, $this->logs);
    }

    public function testPreviaMostraOCustoSemGravar(): void
    {
        $r = $this->chamar('index_get', 1);

        $this->assertSame(200, $r['code']);
        $this->assertTrue($r['data']['result']['previa']);
        $this->assertSame('8.00', $r['data']['result']['custo_total']);
        $this->assertSame('4.000', $r['data']['result']['consumidos'][0]['quantidade']);
        $this->assertSame(['a_baixar', 'sem_composicao'], array_column($r['data']['result']['servicos'], 'situacao'));
        $this->assertNadaGravado();

        // A prévia não marca nada: a baixa de verdade ainda acontece depois.
        $this->assertSame(201, $this->chamar('index_post', 1)['code']);
    }

    public function testSemPermissaoNaoGrava(): void
    {
        foreach (['eInsumo', 'eOs', 'rFinanceiro', 'vOs'] as $negada) {
            $this->permission->negadas = [$negada];
            $this->assertSame(403, $this->chamar('index_post', 1)['code'], $negada);
        }
        foreach (['rFinanceiro', 'vOs'] as $negada) {
            $this->permission->negadas = [$negada];
            $this->assertSame(403, $this->chamar('index_get', 1)['code'], $negada);
        }
        $this->assertNadaGravado();
    }

    public function testCanceladaOuEstoqueInsuficienteDao409SemGravar(): void
    {
        $this->assertSame(409, $this->chamar('index_post', 2)['code']);
        $this->assertSame(409, $this->chamar('index_get', 2)['code']);

        // Perfuração passa a usar também uma luva, que não tem estoque: nenhuma gaze é baixada.
        $this->custos->salvarPadrao(1, 2, 1000);
        $r = $this->chamar('index_post', 1);
        $this->assertSame(409, $r['code']);
        $this->assertStringContainsString('Estoque insuficiente para Luva', $r['data']['message']);
        $this->assertSame(409, $this->chamar('index_get', 1)['code']);
        $this->assertNadaGravado();
    }

    public function testConsumoLancadoPelaTelaNaoEBaixadoEmDobro(): void
    {
        $this->custos->consumir(1, 1, 1000, 1, str_repeat('b', 32));

        $r = $this->chamar('index_post', 1);

        $this->assertSame(409, $r['code']);
        $this->assertStringContainsString('Gaze', $r['data']['message']);
        $this->assertSame(1, $this->consumos());
        $this->assertSame(9.0, $this->saldoGaze());
        $this->assertSame(0, $this->db->count_all('atendimento_insumos_padrao'));
    }

    public function testOsInexistenteDa404(): void
    {
        foreach (['index_post', 'index_get'] as $metodo) {
            $this->assertSame(404, $this->chamar($metodo, 99)['code']);
            $this->assertSame(404, $this->chamar($metodo, 'abc')['code']);
        }
        $this->assertNadaGravado();
    }
}
