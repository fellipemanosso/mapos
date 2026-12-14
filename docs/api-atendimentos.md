# API de agenda, recebimentos e insumos de atendimentos

Como todo `/api/v1`, só responde com `API_ENABLED=true` e com `Authorization: Bearer <access_token>` ([api-autenticacao.md](api-autenticacao.md)). Para listar atendimentos (OS) use `GET /api/v1/os` (filtros `search`, `from`, `to` em `dd/mm/AAAA` e `status`).

## `GET /api/v1/agenda`

Permissão `vOs`. Reservas da agenda com **início** entre `de` e `ate` (`AAAA-MM-DD`; padrão: hoje e os 6 dias seguintes; no máximo 366 dias). `search` filtra por cliente, beneficiário ou título, sem diferenciar maiúsculas. Reservas canceladas e de atendimentos cancelados não aparecem. No máximo 100 itens, por horário de início; `total` conta todos os que casam.

```json
{
  "status": true,
  "result": {
    "itens": [
      { "id": 7, "os_id": 12, "cliente": "Emanuelle Souza", "beneficiario": null, "titulo": "Limpeza",
        "tipo": "atendimento", "profissional": "Rafaela", "inicio": "2026-12-15 09:00:00", "fim": "2026-12-15 10:00:00" }
    ],
    "total": 1
  }
}
```

## `POST /api/v1/agenda`

Permissão `eOs`, a mesma da tela da agenda. Reserva o horário de um atendimento (OS) que já existe, com as regras da tela. Corpo JSON:

| Campo | Obrigatório | Valor |
|---|---|---|
| `os_id` | sim | atendimento (não cancelado e com ao menos um serviço) |
| `usuarios_id` | sim | profissional ativa |
| `inicio` | sim | `AAAA-MM-DDTHH:MM`, horário de São Paulo |
| `duracao_min` | não | padrão: soma das durações dos serviços da OS (1 a 1.440) |
| `deslocamento_min` | não | padrão: o deslocamento da OS (até 720) |
| `intervalo_min` | não | padrão: 0 (até 720) |

Os serviços e o título vêm da própria OS. Respostas: `201` com `id`, `inicio`, `fim` e `titulo`; `400` campos inválidos, profissional inativa ou serviços sem duração cadastrada (informe `duracao_min`); `403` sem permissão; `404` OS inexistente; `409` OS cancelada, sem serviços, de pacote (agende pela tela do pacote), já agendada no mesmo início (o `id` existente vem em `result`) ou horário em conflito com outra reserva ou bloqueio da profissional, incluindo deslocamento e intervalo. Remarcar e cancelar continuam pela tela da agenda.

## `GET /api/v1/os/{id}/recebimentos`

Permissão `vOs`. Total, recebido, saldo e histórico do atendimento, como na tela "Orçamento e recebimentos". `pode_receber` é falso para atendimento cancelado ou faturado no fluxo anterior (`legado`). `404` se a OS não existe.

## `POST /api/v1/os/{id}/recebimentos`

Permissões `eOs` **e** `aLancamento`. Corpo JSON:

| Campo | Regra |
|---|---|
| `valor` | obrigatório, maior que zero e até o saldo (`180.00` ou `180,00`) |
| `forma` | obrigatória: Pix, Dinheiro, Cartão de Crédito ou Cartão de Débito |
| `data` | `AAAA-MM-DD`; padrão hoje; nunca futura |
| `tipo` | opcional (`sinal`, `parcial`, `integral`, `quitacao`); se faltar, o servidor calcula pelo total, pelo recebido e pelo valor |
| `chave` | opcional, 32 caracteres hexadecimais. Repetir a mesma chave no mesmo atendimento não registra duas vezes |
| `observacoes` | opcional, até 1.000 caracteres |

Respostas: `201` com o estado do atendimento depois do recebimento; `400` com `message` e `errors` por campo; `403` sem permissão; `404` OS inexistente; `409` regra de negócio (valor acima do saldo, atendimento cancelado ou do fluxo anterior). O recebimento segue as mesmas regras da tela: o primeiro recebimento confirma o orçamento, o saldo vira um lançamento pendente e uma quitação o remove.

## `POST /api/v1/os/{id}/recebimentos/{lancamentoId}/estorno`

Permissões `eOs` **e** `eLancamento`, as mesmas do botão "Estornar" da tela. `lancamentoId` é o `id` de um item do `historico` de `GET /os/{id}/recebimentos`. Sem corpo. O registro continua no histórico com o valor original e `estornado: true`; o saldo é recalculado (sem recebimentos ativos, o orçamento volta a ficar aberto para edição).

Respostas: `200` com o estado do atendimento depois do estorno (mesmo formato do `GET`); `403` sem permissão; `404` OS inexistente, recebimento inexistente ou de outro atendimento; `409` recebimento já estornado ou atendimento cancelado.

## Insumos padrão: `GET` e `POST /api/v1/os/{id}/insumos-padrao`

Baixa do estoque os insumos padrão (composição de cada serviço, configurada em Serviços → insumos padrão) dos serviços do atendimento, uma vez por item de serviço: a quantidade da composição vezes a quantidade do serviço, dos lotes que vencem primeiro. É a mesma baixa do painel, com o custo pelo custo de cada lote, visto na tela de custos do atendimento. Sem corpo.

- `POST`: permissões `vOs`, `rFinanceiro`, `eOs` **e** `eInsumo`, as mesmas de movimentar insumos na tela de custos. Itens já baixados são pulados, então repetir a chamada não baixa de novo. Tudo ou nada: se faltar estoque de um insumo, nada é baixado.
- `GET`: permissões `vOs` **e** `rFinanceiro`. Prévia do que o `POST` baixaria agora e do custo pelos lotes atuais, sem gravar nada (mesmos `409`).

```json
{
  "status": true,
  "result": {
    "os_id": 12, "cliente": "Gabrielly", "previa": false,
    "consumidos": [{ "insumo_id": 1, "insumo": "Gaze", "unidade": "un", "quantidade": "4.000", "custo": "8.00" }],
    "custo_total": "8.00",
    "servicos": [
      { "item_id": 31, "servico_id": 1, "servico": "Perfuração", "situacao": "baixado" },
      { "item_id": 32, "servico_id": 2, "servico": "Brinco extra", "situacao": "sem_composicao" }
    ]
  }
}
```

`situacao` de cada serviço: `baixado` (nesta chamada; na prévia, `a_baixar`), `ja_baixado` (em chamada anterior) ou `sem_composicao` (nada a baixar; se o serviço ganhar composição depois, ele ainda pode ser baixado). `quantidade` usa até três casas decimais.

Respostas: `201` quando algo foi baixado; `200` quando não havia nada a baixar (e na prévia); `403` sem permissão; `404` OS inexistente; `409` atendimento cancelado, estoque insuficiente (nada é baixado), composição com quantidade fora do limite ou insumo da composição que já tem consumo lançado pela tela de custos neste atendimento (confira os materiais por lá, para não baixar em dobro). Estornar um consumo continua pela tela de custos.

## Mudar o status

`POST /api/v1/os/{id}/status`, permissão `eOs`. Corpo JSON: `{"status": "Finalizado"}`. Aceita Aberto, Aprovado, Em Andamento, Aguardando Peças e Finalizado (sem diferenciar maiúsculas). Só o status muda: itens, valores e pagamentos não são tocados, então vale também para atendimento com valores confirmados. A mudança entra no histórico de status.

Respostas: `200` com `status_os` e `status_anterior` (também quando o status já era esse); `400` status fora da lista (Cancelado e Faturado não são aceitos, porque mexem em estoque e faturamento); `403` sem permissão; `404` OS inexistente; `409` OS cancelada ou faturada, que não é reaberta por aqui.

## Dependentes (menores atendidos)

`GET /api/v1/clientes/{id}/dependentes` (permissão `vCliente`) lista os dependentes do cliente responsável, como a mãe. `POST /api/v1/clientes/{id}/dependentes` (permissão `eCliente`, a mesma da tela do cliente) cadastra um: `nome` e `parentesco` obrigatórios (ex.: filha) e `nascimento` opcional (`AAAA-MM-DD`, até hoje). Respostas: `201` com o dependente; `400` dados inválidos; `403` sem permissão; `404` cliente inexistente ou fornecedor; `409` já existe dependente com esse nome para o cliente (o existente vem em `result`).

`POST /api/v1/os` aceita `dependente_id`: quem recebe o atendimento (o menor). Ele precisa ser dependente do mesmo `clientes_id`, senão `400`.
