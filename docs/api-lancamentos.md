# API de lançamentos

Consulta e baixa (marcar como pago) de lançamentos financeiros que já existem. Criar, editar e excluir lançamentos continua só no painel. Como todo `/api/v1`, só responde com `API_ENABLED=true` e com `Authorization: Bearer <access_token>` ([api-autenticacao.md](api-autenticacao.md)).

## `GET /api/v1/lancamentos`

Permissão `vLancamento`. Filtros na query string, os mesmos da listagem do painel:

| Parâmetro | Valores |
|---|---|
| `search` | texto no cliente/fornecedor, na descrição e nas observações; um número também procura o Nº do lançamento |
| `status` | `pendente`, `pago` ou `vencido` |
| `tipo` | `receita` ou `despesa` |
| `de`, `ate` | vencimento inicial e final, `AAAA-MM-DD` |
| `perPage` | itens por página (padrão 20, máximo 50) |
| `page` | página, começando em 0 |

```json
{
  "status": true,
  "message": "Listando lançamentos",
  "result": {
    "itens": [
      {
        "id": 12, "tipo": "receita", "descricao": "Troca de tela", "cliente_fornecedor": "João",
        "valor_liquido": "300.00", "data_vencimento": "2026-12-10", "baixado": 0,
        "data_pagamento": null, "forma_pgto": null,
        "vinculado_a_atendimento": false, "atendimento_id": null
      }
    ],
    "total": 1
  }
}
```

`valor_liquido` é o que entra ou sai de fato (valor menos desconto). `GET /api/v1/lancamentos/{id}` devolve um lançamento no mesmo formato (`404` se não existir).

## `POST /api/v1/lancamentos/{id}/baixa`

Permissão `eLancamento`. Corpo JSON:

| Campo | Regra |
|---|---|
| `forma_pgto` | obrigatória: Dinheiro, Pix, Boleto, Cartão de Crédito, Cartão de Débito, Cheque, Cheque Pré-datado, Depósito, Transferência DOC, Transferência TED ou Promissória |
| `data_pagamento` | `AAAA-MM-DD`; padrão hoje; nunca futura; com o **controle de baixa** ligado (Configurações) só pode ser hoje |
| `valor` | opcional, mas recomendado: o valor líquido que quem baixa conferiu (`300.00` ou `300,00`). Se o lançamento tiver outro valor, a baixa é recusada |

Respostas: `200` com o lançamento baixado; `400` com `message` e `errors` por campo; `403` sem permissão; `404` lançamento inexistente; `409` quando o lançamento:

- já está baixado (duas chamadas seguidas baixam uma vez só);
- é gerenciado em **Orçamento e recebimentos** de um atendimento (`vinculado_a_atendimento: true`): o recebimento é registrado nessa tela, não por aqui ([recebimentos.md](recebimentos.md));
- tem valor diferente do `valor` enviado.

A baixa grava o usuário da API como autor da alteração e entra no log de auditoria.

## Bot do Telegram

`integracoes/telegram-bot/` usa estes endpoints, junto com clientes, serviços e OS, para a atendente registrar atendimentos e baixas por mensagem de texto. Veja o `README.md` da pasta.
