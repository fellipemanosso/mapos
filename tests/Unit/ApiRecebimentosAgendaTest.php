<?php

require_once APPPATH . 'helpers/recebimentos_helper.php';
require_once APPPATH . 'models/Recebimentos_model.php';
require_once APPPATH . 'models/Agenda_model.php';
require_once APPPATH . 'controllers/api/v1/RecebimentosController.php';
require_once APPPATH . 'controllers/api/v1/AgendaController.php';

/**
 * Recebimentos de um atendimento e agenda pela API: executa os métodos reais dos
 * controllers e dos models sobre um SQLite; response() vira exceção (na API ele
 * encerra a requisição).
 */
final class ApiRecebimentosAgendaTest extends MaposTestCase
{
    private object $permission;

    private mixed $chaveAnterior;

    protected function setUp(): void
    {
        parent::setUp();

        $this->chaveAnterior = $_ENV['APP_ENCRYPTION_KEY'] ?? null;
        $_ENV['APP_ENCRYPTION_KEY'] ??= 'chave-de-teste';

        foreach ([
            'CREATE TABLE usuarios (idUsuarios INTEGER PRIMARY KEY AUTOINCREMENT, nome TEXT)',
            'CREATE TABLE clientes (idClientes INTEGER PRIMARY KEY, nomeCliente TEXT)',
            'CREATE TABLE dependentes (id INTEGER PRIMARY KEY, nome TEXT)',
            'CREATE TABLE os (idOs INTEGER PRIMARY KEY, clientes_id INTEGER, dependente_id INTEGER, status TEXT, faturado INTEGER DEFAULT 0, financeiro_confirmado INTEGER DEFAULT 0, lancamento INTEGER, sinal_previsto NUMERIC DEFAULT 0, saldo_vencimento TEXT)',
            'CREATE TABLE lancamentos (idLancamentos INTEGER PRIMARY KEY AUTOINCREMENT, atendimento_id INTEGER, recebimento_tipo TEXT, recebimento_valor NUMERIC, chave_operacao TEXT UNIQUE, estornado_em TEXT, descricao TEXT, valor NUMERIC, valor_desconto NUMERIC, desconto NUMERIC, tipo_desconto TEXT, tipo TEXT, clientes_id INTEGER, cliente_fornecedor TEXT, usuarios_id INTEGER, data_vencimento TEXT, data_pagamento TEXT, baixado INTEGER, forma_pgto TEXT, observacoes TEXT)',
            'CREATE TABLE agenda (id INTEGER PRIMARY KEY AUTOINCREMENT, os_id INTEGER, usuarios_id INTEGER, tipo TEXT, titulo TEXT, inicio TEXT, fim TEXT, ocupado_inicio TEXT, ocupado_fim TEXT, duracao_min INTEGER, deslocamento_min INTEGER DEFAULT 0, intervalo_min INTEGER DEFAULT 0, servicos_json TEXT, cancelado INTEGER DEFAULT 0)',
            "INSERT INTO usuarios (nome) VALUES ('Rafaela')",
            "INSERT INTO clientes VALUES (1, 'Emanuelle Souza'), (2, 'João Lima')",
            "INSERT INTO dependentes VALUES (1, 'Filha da Emanuelle')",
            // OS 1: aberta, sem pagamentos; OS 2: cancelada; OS 3: faturada no fluxo antigo.
            "INSERT INTO os (idOs, clientes_id, status, faturado, financeiro_confirmado, saldo_vencimento) VALUES (1, 1, 'Aberto', 0, 0, '2026-12-20'), (2, 2, 'Cancelado', 0, 0, '2026-12-20'), (3, 2, 'Aberto', 1, 0, '2026-12-20')",
            "INSERT INTO agenda (os_id, usuarios_id, tipo, titulo, inicio, fim, ocupado_inicio, ocupado_fim, duracao_min, servicos_json, cancelado) VALUES
                (1, 1, 'atendimento', 'Limpeza', '2026-12-15 09:00:00', '2026-12-15 10:00:00', '2026-12-15 08:30:00', '2026-12-15 10:00:00', 60, '[]', 0),
                (3, 1, 'atendimento', 'Retorno', '2026-12-18 14:00:00', '2026-12-18 15:00:00', '2026-12-18 14:00:00', '2026-12-18 15:00:00', 60, '[]', 0),
                (1, 1, 'atendimento', 'Cancelada', '2026-12-16 09:00:00', '2026-12-16 10:00:00', '2026-12-16 09:00:00', '2026-12-16 10:00:00', 60, '[]', 1),
                (2, 1, 'atendimento', 'OS cancelada', '2026-12-17 09:00:00', '2026-12-17 10:00:00', '2026-12-17 09:00:00', '2026-12-17 10:00:00', 60, '[]', 0),
                (1, 1, 'atendimento', 'Antigo', '2026-11-10 14:00:00', '2026-11-10 15:00:00', '2026-11-10 14:00:00', '2026-11-10 15:00:00', 60, '[]', 0)",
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

    protected function tearDown(): void
    {
        if ($this->chaveAnterior === null) {
            unset($_ENV['APP_ENCRYPTION_KEY']);
        }
        parent::tearDown();
    }

    private function recebimentos(): object
    {
        $recebimentos = $this->makeInstance(Recebimentos_model::class);
        $this->setPrivateProperty($recebimentos, 'db', $this->db);
        $recebimentos->osModel = new class() {
            public function registrarStatus($id, $antes, $depois, $usuario): void
            {
            }

            public function totais(object $os): array
            {
                return ['total' => 230.0];
            }
        };

        $db = $this->db;
        $osModel = new class($db) {
            public function __construct(private object $db)
            {
            }

            public function getById($id)
            {
                return $this->db->select('os.*, clientes.nomeCliente')->from('os')->join('clientes', 'clientes.idClientes = os.clientes_id')
                    ->where('os.idOs', $id)->get()->row();
            }
        };

        return new class($recebimentos, $osModel, $this->permission, $db) extends RecebimentosController {
            public $recebimentos_model;

            public $os_model;

            public $permission;

            public $db;

            public $load;

            public array $entrada = [];

            public function __construct($recebimentos, $osModel, $permission, $db)
            {
                $this->recebimentos_model = $recebimentos;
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
                return (object) ['level' => 1, 'usuario' => (object) ['idUsuarios' => 1, 'nome' => 'Rafaela']];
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

    private function agenda(): object
    {
        $model = $this->makeInstance(Agenda_model::class);
        $this->setPrivateProperty($model, 'db', $this->db);

        return new class($model, $this->permission, $this->db) extends AgendaController {
            public $agenda_model;

            public $permission;

            public $db;

            public $load;

            public array $consulta = [];

            public function __construct($model, $permission, $db)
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
                return (object) ['level' => 1, 'usuario' => (object) ['idUsuarios' => 1]];
            }

            public function get($key = null, $xss_clean = null)
            {
                return $this->consulta[$key] ?? null;
            }
        };
    }

    /** @return array{code: int, data: array} */
    private function chamar(object $controller, string $metodo, array $argumentos = []): array
    {
        try {
            $controller->$metodo(...$argumentos);
        } catch (RuntimeException $e) {
            return json_decode($e->getMessage(), true);
        }

        $this->fail("{$metodo} deveria ter respondido.");
    }

    private function receber(object $controller, int $os, array $corpo): array
    {
        $controller->entrada = $corpo;

        return $this->chamar($controller, 'index_post', [$os]);
    }

    public function testEstadoMostraTotalRecebidoESaldo(): void
    {
        $resposta = $this->chamar($this->recebimentos(), 'index_get', [1]);

        $this->assertSame(200, $resposta['code']);
        $this->assertSame('230.00', $resposta['data']['result']['total']);
        $this->assertSame('0.00', $resposta['data']['result']['recebido']);
        $this->assertSame('230.00', $resposta['data']['result']['saldo']);
        $this->assertSame('Emanuelle Souza', $resposta['data']['result']['cliente']);
        $this->assertTrue($resposta['data']['result']['pode_receber']);
        $this->assertSame([], $resposta['data']['result']['historico']);
    }

    public function testSinalDepoisQuitacaoComTipoCalculadoPeloServidor(): void
    {
        $controller = $this->recebimentos();

        $sinal = $this->receber($controller, 1, ['valor' => '50.00', 'forma' => 'Pix', 'data' => '2026-12-14']);
        $this->assertSame(201, $sinal['code']);
        $this->assertSame('50.00', $sinal['data']['result']['recebido']);
        $this->assertSame('180.00', $sinal['data']['result']['saldo']);
        $this->assertSame('sinal', $sinal['data']['result']['historico'][0]['tipo']);

        $quitacao = $this->receber($controller, 1, ['valor' => '180,00', 'forma' => 'Dinheiro']);
        $this->assertSame(201, $quitacao['code']);
        $this->assertSame('230.00', $quitacao['data']['result']['recebido']);
        $this->assertSame('0.00', $quitacao['data']['result']['saldo']);
        $tipos = array_column($quitacao['data']['result']['historico'], 'tipo');
        $this->assertContains('quitacao', $tipos);
        $this->assertSame(2, $this->db->where('recebimento_tipo !=', 'saldo')->count_all_results('lancamentos'));
    }

    public function testPagamentoIntegralDesdeOInicio(): void
    {
        $resposta = $this->receber($this->recebimentos(), 1, ['valor' => '230.00', 'forma' => 'Pix']);

        $this->assertSame(201, $resposta['code']);
        $this->assertSame('integral', $resposta['data']['result']['historico'][0]['tipo']);
    }

    public function testMesmaChaveNaoRegistraDuasVezes(): void
    {
        $controller = $this->recebimentos();
        $corpo = ['valor' => '50.00', 'forma' => 'Pix', 'chave' => str_repeat('a', 32)];

        $this->assertSame(201, $this->receber($controller, 1, $corpo)['code']);
        $this->assertSame(201, $this->receber($controller, 1, $corpo)['code']);

        $this->assertSame(1, $this->db->where('recebimento_tipo !=', 'saldo')->count_all_results('lancamentos'));
        $this->assertSame(5000, $this->recebimentos()->recebimentos_model->recebido(1));
    }

    public function testValorAcimaDoSaldoEOutrasRegrasDeNegocioDao409SemGravar(): void
    {
        $controller = $this->recebimentos();

        $acima = $this->receber($controller, 1, ['valor' => '230.01', 'forma' => 'Pix']);
        $this->assertSame(409, $acima['code']);
        $this->assertStringContainsString('não pode superar', $acima['data']['message']);

        $cancelada = $this->receber($controller, 2, ['valor' => '10.00', 'forma' => 'Pix']);
        $this->assertSame(409, $cancelada['code']);

        $legado = $this->receber($controller, 3, ['valor' => '10.00', 'forma' => 'Pix']);
        $this->assertSame(409, $legado['code']);

        $this->assertSame(0, $this->db->count_all_results('lancamentos'));
    }

    public function testCamposInvalidosDao400(): void
    {
        $controller = $this->recebimentos();

        foreach ([
            ['valor' => '0', 'forma' => 'Pix'],
            ['valor' => '10.00', 'forma' => 'Boleto'],
            ['valor' => '10.00', 'forma' => 'Pix', 'data' => date('Y-m-d', strtotime('+1 day'))],
            ['valor' => '10.00', 'forma' => 'Pix', 'chave' => 'curta'],
            ['forma' => 'Pix'],
        ] as $corpo) {
            $this->assertSame(400, $this->receber($controller, 1, $corpo)['code'], json_encode($corpo));
        }
        $this->assertSame(0, $this->db->count_all_results('lancamentos'));
    }

    public function testSemPermissaoDeEdicaoOuDeLancamentoNaoRecebe(): void
    {
        $controller = $this->recebimentos();

        foreach (['eOs', 'aLancamento'] as $negada) {
            $this->permission->negadas = [$negada];
            $this->assertSame(403, $this->receber($controller, 1, ['valor' => '10.00', 'forma' => 'Pix'])['code']);
        }
        $this->assertSame(0, $this->db->count_all_results('lancamentos'));

        $this->permission->negadas = ['vOs'];
        $this->assertSame(403, $this->chamar($controller, 'index_get', [1])['code']);
    }

    public function testOsInexistenteDa404(): void
    {
        $controller = $this->recebimentos();

        $this->assertSame(404, $this->chamar($controller, 'index_get', [99])['code']);
        $this->assertSame(404, $this->receber($controller, 99, ['valor' => '10.00', 'forma' => 'Pix'])['code']);
    }

    private function estornar(object $controller, int $os, int $lancamento): array
    {
        return $this->chamar($controller, 'estorno_post', [$os, $lancamento]);
    }

    /** @return array{recebido: int, estornados: int} */
    private function situacao(int $os): array
    {
        return [
            'recebido' => $this->recebimentos()->recebimentos_model->recebido($os),
            'estornados' => $this->db->where('estornado_em IS NOT NULL', null, false)->count_all_results('lancamentos'),
        ];
    }

    public function testEstornoRecalculaTotaisEMarcaOHistorico(): void
    {
        $controller = $this->recebimentos();
        $sinal = $this->receber($controller, 1, ['valor' => '50.00', 'forma' => 'Pix', 'data' => '2026-12-10']);
        $parcial = $this->receber($controller, 1, ['valor' => '100.00', 'forma' => 'Dinheiro']);
        $idSinal = $sinal['data']['result']['historico'][0]['id'];
        $this->assertSame('80.00', $parcial['data']['result']['saldo']);

        $resposta = $this->estornar($controller, 1, $idSinal);

        $this->assertSame(200, $resposta['code']);
        $this->assertSame('230.00', $resposta['data']['result']['total']);
        $this->assertSame('100.00', $resposta['data']['result']['recebido']);
        $this->assertSame('130.00', $resposta['data']['result']['saldo']);
        $estornado = array_values(array_filter($resposta['data']['result']['historico'], static fn ($h) => $h['id'] === $idSinal))[0];
        $this->assertTrue($estornado['estornado']);
        $this->assertEquals(50, (float) $estornado['valor'], 'o valor original fica no histórico');
        $saldo = $this->db->where('atendimento_id', 1)->where('recebimento_tipo', 'saldo')->get('lancamentos')->row();
        $this->assertEquals(130, (float) $saldo->valor);

        $idParcial = $parcial['data']['result']['historico'][0]['id'];
        $ultimo = $this->estornar($controller, 1, $idParcial);
        $this->assertSame('0.00', $ultimo['data']['result']['recebido']);
        $this->assertSame('230.00', $ultimo['data']['result']['saldo']);
        $os = $this->db->where('idOs', 1)->get('os')->row();
        $this->assertSame(0, (int) $os->financeiro_confirmado);
        $this->assertSame(0, $this->db->where('recebimento_tipo', 'saldo')->count_all_results('lancamentos'));
    }

    public function testEstornoSemPermissaoDeEdicaoOuDeLancamentoNaoAltera(): void
    {
        $controller = $this->recebimentos();
        $id = $this->receber($controller, 1, ['valor' => '50.00', 'forma' => 'Pix'])['data']['result']['historico'][0]['id'];

        foreach (['eOs', 'eLancamento'] as $negada) {
            $this->permission->negadas = [$negada];
            $this->assertSame(403, $this->estornar($controller, 1, $id)['code'], $negada);
        }
        $this->assertSame(['recebido' => 5000, 'estornados' => 0], $this->situacao(1));
    }

    public function testEstornoDeRecebimentoDeOutraOsOuInexistenteDa404(): void
    {
        $controller = $this->recebimentos();
        $id = $this->receber($controller, 1, ['valor' => '50.00', 'forma' => 'Pix'])['data']['result']['historico'][0]['id'];
        $saldo = (int) $this->db->where('recebimento_tipo', 'saldo')->get('lancamentos')->row()->idLancamentos;

        $this->assertSame(404, $this->estornar($controller, 3, $id)['code'], 'recebimento de outra OS');
        $this->assertSame(404, $this->estornar($controller, 1, $saldo)['code'], 'lançamento de saldo não é recebimento');
        $this->assertSame(404, $this->estornar($controller, 1, 999)['code']);
        $this->assertSame(404, $this->estornar($controller, 99, $id)['code']);
        $this->assertSame(['recebido' => 5000, 'estornados' => 0], $this->situacao(1));
    }

    public function testEstornoRepetidoOuEmOsCanceladaDa409SemAlterar(): void
    {
        $controller = $this->recebimentos();
        $id = $this->receber($controller, 1, ['valor' => '50.00', 'forma' => 'Pix'])['data']['result']['historico'][0]['id'];
        $this->assertSame(200, $this->estornar($controller, 1, $id)['code']);
        $observacoes = $this->db->where('idLancamentos', $id)->get('lancamentos')->row()->observacoes;

        $repetido = $this->estornar($controller, 1, $id);
        $this->assertSame(409, $repetido['code']);
        $this->assertStringContainsString('já foi estornado', $repetido['data']['message']);
        $this->assertSame($observacoes, $this->db->where('idLancamentos', $id)->get('lancamentos')->row()->observacoes);

        $this->db->insert('lancamentos', [
            'atendimento_id' => 2, 'recebimento_tipo' => 'sinal', 'recebimento_valor' => '10.00', 'valor' => '10.00',
            'tipo' => 'receita', 'clientes_id' => 2, 'cliente_fornecedor' => 'João Lima', 'baixado' => 1,
        ]);
        $cancelada = $this->estornar($controller, 2, (int) $this->db->insert_id());
        $this->assertSame(409, $cancelada['code']);
        $this->assertSame(['recebido' => 1000, 'estornados' => 1], $this->situacao(2));
    }

    public function testAgendaListaASemanaPadraoSemCanceladasNemDeOsCanceladas(): void
    {
        $controller = $this->agenda();
        $controller->consulta = ['de' => '2026-12-14', 'ate' => '2026-12-20'];

        $resposta = $this->chamar($controller, 'index_get');

        $this->assertSame(200, $resposta['code']);
        $this->assertSame(['Limpeza', 'Retorno'], array_column($resposta['data']['result']['itens'], 'titulo'));
        $this->assertSame(2, $resposta['data']['result']['total']);
        $primeira = $resposta['data']['result']['itens'][0];
        $this->assertSame('Emanuelle Souza', $primeira['cliente']);
        $this->assertSame(1, $primeira['os_id']);
        $this->assertSame('2026-12-15 09:00:00', $primeira['inicio']);
    }

    public function testAgendaFiltraPorNomeEPeriodoNoPassado(): void
    {
        $controller = $this->agenda();

        $controller->consulta = ['de' => '2026-11-01', 'ate' => '2026-12-31', 'search' => 'emanu'];
        $busca = $this->chamar($controller, 'index_get');
        $this->assertSame(['Antigo', 'Limpeza'], array_column($busca['data']['result']['itens'], 'titulo'));

        $controller->consulta = ['de' => '2026-11-01', 'ate' => '2026-12-31', 'search' => 'Fulana'];
        $vazia = $this->chamar($controller, 'index_get');
        $this->assertSame([], $vazia['data']['result']['itens']);
        $this->assertSame(0, $vazia['data']['result']['total']);
    }

    public function testAgendaRecusaPeriodoInvalidoOuLongoDemais(): void
    {
        $controller = $this->agenda();

        foreach ([
            ['de' => 'ontem'],
            ['de' => '2026-12-20', 'ate' => '2026-12-14'],
            ['de' => '2025-01-01', 'ate' => '2026-12-31'],
        ] as $consulta) {
            $controller->consulta = $consulta;
            $this->assertSame(400, $this->chamar($controller, 'index_get')['code'], json_encode($consulta));
        }

        $this->permission->negadas = ['vOs'];
        $controller->consulta = [];
        $this->assertSame(403, $this->chamar($controller, 'index_get')['code']);
    }
}
