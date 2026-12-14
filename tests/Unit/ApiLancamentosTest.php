<?php

require_once APPPATH . 'models/Os_model.php';
require_once APPPATH . 'models/Financeiro_model.php';
require_once APPPATH . 'controllers/api/v1/LancamentosController.php';

/**
 * Baixa e consulta de lançamentos pela API: executa os métodos reais do
 * controller e do model sobre um SQLite; response() vira exceção (na API ele
 * encerra a requisição).
 */
final class ApiLancamentosTest extends MaposTestCase
{
    private object $controller;

    private mixed $chaveAnterior;

    protected function setUp(): void
    {
        parent::setUp();

        $this->chaveAnterior = $_ENV['APP_ENCRYPTION_KEY'] ?? null;
        $_ENV['APP_ENCRYPTION_KEY'] ??= 'chave-de-teste';

        foreach ([
            'CREATE TABLE usuarios (idUsuarios INTEGER PRIMARY KEY AUTOINCREMENT, nome TEXT)',
            'CREATE TABLE lancamentos (idLancamentos INTEGER PRIMARY KEY AUTOINCREMENT, descricao TEXT, valor REAL NOT NULL DEFAULT 0, data_vencimento TEXT NOT NULL,
                data_pagamento TEXT, baixado INTEGER DEFAULT 0, cliente_fornecedor TEXT, forma_pgto TEXT, tipo TEXT, clientes_id INTEGER, observacoes TEXT, usuarios_id INTEGER,
                desconto REAL DEFAULT 0, valor_desconto REAL DEFAULT 0, tipo_desconto TEXT, atendimento_id INTEGER)',
            "INSERT INTO usuarios (nome) VALUES ('Rafaela')",
            // 1 pendente (líquido 300), 2 já paga, 3 do fluxo de recebimentos do atendimento 9, 4 pendente com desconto (900 - 100), 5 despesa pendente.
            "INSERT INTO lancamentos (descricao, valor, data_vencimento, baixado, cliente_fornecedor, tipo, desconto, valor_desconto, atendimento_id, data_pagamento, forma_pgto) VALUES
                ('Troca de tela', 300, '2026-10-01', 0, 'João', 'receita', 0, 0, NULL, NULL, NULL),
                ('Formatação', 80, '2026-10-02', 1, 'Ana', 'receita', 0, 0, NULL, '2026-10-02', 'Pix'),
                ('Saldo · Atendimento #9', 180, '2026-10-03', 0, 'Bruno', 'receita', 0, 0, 9, NULL, NULL),
                ('Notebook', 900, '2026-10-04', 0, 'Carla', 'receita', 100, 800, NULL, NULL, NULL),
                ('Aluguel', 2000, '2026-10-05', 0, 'Imobiliária', 'despesa', 0, 0, NULL, NULL, NULL)",
        ] as $sql) {
            $this->db->query($sql);
        }

        $model = $this->makeInstance(Financeiro_model::class);
        $this->setPrivateProperty($model, 'db', $this->db);
        $permission = new class() {
            /** @var list<string> permissões negadas */
            public array $negadas = [];

            public function checkPermission($nivel, $acao): bool
            {
                return ! in_array($acao, $this->negadas, true);
            }
        };

        $this->controller = new class($model, $permission, $this->db) extends LancamentosController {
            public $financeiro_model;

            public $permission;

            public $db;

            public $load;

            public array $entrada = [];

            public array $consulta = [];

            public array $configs = ['control_baixa' => '0'];

            public function __construct($model, $permission, $db)
            {
                $this->financeiro_model = $model;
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
                return (object) ['level' => 1, 'usuario' => (object) ['idUsuarios' => 1, 'nome' => 'Rafaela']];
            }

            public function getConfig($config)
            {
                return $this->configs[$config] ?? null;
            }

            public function log_app($task, $nome_usuario = '')
            {
            }

            public function get($key = null, $xss_clean = null)
            {
                return $this->consulta[$key] ?? null;
            }

            protected function corpo(): array
            {
                return $this->entrada;
            }
        };
        $this->controller->permission = $permission;
    }

    protected function tearDown(): void
    {
        if ($this->chaveAnterior === null) {
            unset($_ENV['APP_ENCRYPTION_KEY']);
        }
        parent::tearDown();
    }

    /** @return array{code: int, data: array} */
    private function chamar(string $metodo, array $argumentos, array $entrada = [], array $consulta = []): array
    {
        $this->controller->entrada = $entrada;
        $this->controller->consulta = $consulta;

        try {
            $this->controller->$metodo(...$argumentos);
        } catch (RuntimeException $e) {
            return json_decode($e->getMessage(), true);
        }

        $this->fail("{$metodo} deveria ter respondido.");
    }

    private function lancamento(int $id): object
    {
        return $this->db->get_where('lancamentos', ['idLancamentos' => $id])->row();
    }

    public function testBaixaMarcaComoPagoComFormaDataEUsuario(): void
    {
        $hoje = date('Y-m-d');
        $resposta = $this->chamar('baixa_post', [1], ['forma_pgto' => 'Pix', 'valor' => '300.00']);

        $this->assertSame(200, $resposta['code']);
        $this->assertSame(1, $resposta['data']['result']['baixado']);
        $this->assertSame('300.00', $resposta['data']['result']['valor_liquido']);
        $linha = $this->lancamento(1);
        $this->assertSame(1, (int) $linha->baixado);
        $this->assertSame('Pix', $linha->forma_pgto);
        $this->assertSame($hoje, $linha->data_pagamento);
        $this->assertSame(1, (int) $linha->usuarios_id);
    }

    public function testBaixaDuasVezesRecusaASegundaSemAlterarOPagamento(): void
    {
        $this->chamar('baixa_post', [1], ['forma_pgto' => 'Pix', 'data_pagamento' => '2026-10-10']);

        $segunda = $this->chamar('baixa_post', [1], ['forma_pgto' => 'Dinheiro', 'data_pagamento' => '2026-10-11']);

        $this->assertSame(409, $segunda['code']);
        $linha = $this->lancamento(1);
        $this->assertSame('Pix', $linha->forma_pgto);
        $this->assertSame('2026-10-10', $linha->data_pagamento);
    }

    public function testLancamentoJaPagoDeOutraOrigemNaoEhSobrescrito(): void
    {
        $this->assertSame(409, $this->chamar('baixa_post', [2], ['forma_pgto' => 'Dinheiro'])['code']);
        $this->assertSame('Pix', $this->lancamento(2)->forma_pgto);
    }

    public function testLancamentoDoFluxoDeRecebimentosNaoEhBaixadoPorAqui(): void
    {
        $resposta = $this->chamar('baixa_post', [3], ['forma_pgto' => 'Pix']);

        $this->assertSame(409, $resposta['code']);
        $this->assertStringContainsString('atendimento #9', $resposta['data']['message']);
        $this->assertSame(0, (int) $this->lancamento(3)->baixado);
    }

    public function testValorConferidoDiferenteDoLiquidoRecusaABaixa(): void
    {
        // Lançamento 4: valor 900 com desconto de 100 = líquido 800.
        $this->assertSame(409, $this->chamar('baixa_post', [4], ['forma_pgto' => 'Pix', 'valor' => '900.00'])['code']);
        $this->assertSame(0, (int) $this->lancamento(4)->baixado);

        $this->assertSame(200, $this->chamar('baixa_post', [4], ['forma_pgto' => 'Pix', 'valor' => '800,00'])['code']);
        $this->assertSame(1, (int) $this->lancamento(4)->baixado);
    }

    public function testLancamentoInexistenteDa404(): void
    {
        $this->assertSame(404, $this->chamar('baixa_post', [999], ['forma_pgto' => 'Pix'])['code']);
    }

    public function testSemPermissaoDeEdicaoNaoBaixa(): void
    {
        $this->controller->permission->negadas = ['eLancamento'];

        $this->assertSame(403, $this->chamar('baixa_post', [1], ['forma_pgto' => 'Pix'])['code']);
        $this->assertSame(0, (int) $this->lancamento(1)->baixado);
    }

    public function testFormaDeOutraListaEDataFuturaSaoRecusadas(): void
    {
        $forma = $this->chamar('baixa_post', [1], ['forma_pgto' => 'Bitcoin']);
        $this->assertSame(400, $forma['code']);
        $this->assertArrayHasKey('forma_pgto', $forma['data']['errors']);

        $semForma = $this->chamar('baixa_post', [1], []);
        $this->assertSame(400, $semForma['code']);

        $futura = $this->chamar('baixa_post', [1], ['forma_pgto' => 'Pix', 'data_pagamento' => date('Y-m-d', strtotime('+1 day'))]);
        $this->assertSame(400, $futura['code']);
        $this->assertArrayHasKey('data_pagamento', $futura['data']['errors']);

        $this->assertSame(400, $this->chamar('baixa_post', [1], ['forma_pgto' => 'Pix', 'valor' => '0'])['code']);
        $this->assertSame(0, (int) $this->lancamento(1)->baixado);
    }

    public function testControleDeBaixaSoAceitaADataDeHoje(): void
    {
        $this->controller->configs['control_baixa'] = '1';

        $retroativa = $this->chamar('baixa_post', [1], ['forma_pgto' => 'Pix', 'data_pagamento' => '2020-01-01']);
        $this->assertSame(400, $retroativa['code']);
        $this->assertSame(0, (int) $this->lancamento(1)->baixado);

        $this->assertSame(200, $this->chamar('baixa_post', [1], ['forma_pgto' => 'Pix', 'data_pagamento' => date('Y-m-d')])['code']);
    }

    public function testListaPendentesComTotalEFiltros(): void
    {
        $resposta = $this->chamar('index_get', [], [], ['status' => 'pendente', 'tipo' => 'receita']);

        $this->assertSame(200, $resposta['code']);
        $this->assertSame([1, 3, 4], array_column($resposta['data']['result']['itens'], 'id'));
        $this->assertSame(3, $resposta['data']['result']['total']);
        $this->assertSame(['300.00', '180.00', '800.00'], array_column($resposta['data']['result']['itens'], 'valor_liquido'));
        $this->assertSame([false, true, false], array_column($resposta['data']['result']['itens'], 'vinculado_a_atendimento'));

        $busca = $this->chamar('index_get', [], [], ['search' => 'Joã']);
        $this->assertSame([1], array_column($busca['data']['result']['itens'], 'id'));
    }

    public function testListaESemPermissaoDeVisualizacaoSaoNegadas(): void
    {
        $this->controller->permission->negadas = ['vLancamento'];

        $this->assertSame(403, $this->chamar('index_get', [])['code']);
        $this->assertSame(403, $this->chamar('index_get', [1])['code']);
    }

    public function testDetalheDeLancamentoInexistenteDa404(): void
    {
        $this->assertSame(404, $this->chamar('index_get', [999])['code']);
        $this->assertSame(1, $this->chamar('index_get', [1])['data']['result']['id']);
    }
}
