<?php

require_once APPPATH . 'helpers/api_helper.php';

/** Cliente novo pela API (bot): só o nome informado não pode derrubar o INSERT. */
final class ApiClienteNovoTest extends MaposTestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        // As colunas NOT NULL sem default de `clientes` na produção.
        $this->db->query('CREATE TABLE clientes (
            idClientes INTEGER PRIMARY KEY AUTOINCREMENT,
            nomeCliente TEXT NOT NULL, contato TEXT, pessoa_fisica INTEGER,
            documento TEXT NOT NULL, telefone TEXT NOT NULL, celular TEXT,
            email TEXT NOT NULL, senha TEXT NOT NULL, rua TEXT, numero TEXT,
            complemento TEXT, bairro TEXT, cidade TEXT, estado TEXT, cep TEXT,
            dataCadastro TEXT, fornecedor INTEGER DEFAULT 0)');
    }

    public function testClienteSoComNomeEGravado(): void
    {
        $entrada = ['nomeCliente' => 'Joana', 'documento' => null, 'telefone' => null, 'email' => null, 'senha' => null];

        $this->assertTrue($this->db->insert('clientes', clienteApiDadosNovo($entrada)));

        $linha = $this->db->get('clientes')->row();
        $this->assertSame('Joana', $linha->nomeCliente);
        $this->assertSame('', $linha->documento);
        $this->assertSame('', $linha->telefone);
        $this->assertSame('', $linha->email);
        $this->assertSame(0, (int) $linha->pessoa_fisica);
    }

    public function testCpfInformadoViraPessoaFisicaESenhaPadrao(): void
    {
        $dados = clienteApiDadosNovo(['nomeCliente' => 'Gabrielly', 'documento' => '123.456.789-09', 'telefone' => '41999990000']);

        $this->assertTrue($dados['pessoa_fisica']);
        $this->assertSame('123.456.789-09', $dados['documento']);
        $this->assertTrue(password_verify('12345678909', $dados['senha']));
    }
}
