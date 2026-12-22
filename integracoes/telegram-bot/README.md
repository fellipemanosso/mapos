# Bot de Telegram para o Map-OS

Serviço Node independente que deixa a atendente escrever em texto livre, por exemplo:

> atendi o João, troquei a tela, R$ 300 no Pix

O bot usa um LLM (API compatível com OpenAI, com *tool calling*) para entender a mensagem, **busca** clientes, serviços, lançamentos, agenda e atendimentos pela API REST do Map-OS (`/api/v1`) e, antes de gravar qualquer coisa, mostra um resumo montado pelo código com os dados reais do sistema e pede confirmação com botões **✅ Confirmar / ❌ Cancelar**. Só depois do clique ele:

- cria a OS (`POST /os`), adiciona os serviços (`POST /os/{id}/servicos`) e baixa do estoque os insumos padrão deles (`POST /os/{id}/insumos-padrao`);
- registra um recebimento em um atendimento (`POST /os/{id}/recebimentos`); e/ou
- dá baixa em um lançamento avulso a receber (`POST /lancamentos/{id}/baixa`).

## O que o bot faz

| Ferramenta | Tipo | Exemplo de frase |
|------------|------|------------------|
| `buscar_clientes`, `buscar_servicos` | leitura | "atendi o João, troquei a tela, R$ 300 no Pix" |
| `listar_agenda` | leitura | "tem atendimento amanhã?", "o que tenho na agenda essa semana?" |
| `listar_atendimentos` | leitura | "quando atendi a Fulana?", "quais OS estão abertas?" |
| `ver_recebimentos` | leitura | "quanto falta a Fulana pagar?" |
| `listar_lancamentos` | leitura | "o que está pendente de receber?" |
| `criar_os` | escrita (confirmação) | "atendi o João, troquei a tela" |
| `registrar_recebimento` | escrita (confirmação) | "a Fulana pagou R$ 180 no Pix" |
| `estornar_recebimento` | escrita (confirmação) | "registrei errado o Pix da Fulana, desfaz" |
| `baixar_insumos_padrao` | escrita (confirmação) | "baixa os insumos da OS 21" (OS que já existe) |
| `baixar_lancamento` | escrita (confirmação) | "dá baixa no lançamento 45 no Pix" (só lançamentos **não** vinculados a atendimento) |

A **agenda** guarda horários agendados (passados e futuros); as **OS** são os atendimentos registrados. Se nada for encontrado, o bot diz isso e sugere conferir a grafia do nome; ele não inventa atendimentos.

Vários registros na mesma mensagem (uma lista de atendimentos, por exemplo) saem num único resumo numerado, com um só botão **✅ Confirmar** que grava todos em sequência; o resultado diz, item por item, o que entrou e o que falhou. Um texto que o Telegram cortou em mais de uma mensagem (acima de 4096 caracteres) é tratado como um pedido só. Pagamento sem forma informada entra como Pix, mostrado no resumo.

Pagamentos de atendimentos (`registrar_recebimento`): formas aceitas Pix, Dinheiro, Cartão de Crédito e Cartão de Débito. O valor não pode passar do saldo da OS, a data não pode ser futura, e atendimentos que não aceitam recebimento (cancelados, legados/faturados) são recusados com aviso. A confirmação mostra cliente, OS, total, já recebido, valor, saldo após, forma e data, tudo vindo da API. Ao confirmar, o bot lê a OS de novo e só envia se os valores continuam os mesmos; o envio leva uma chave de idempotência derivada do id da ação (repetir não duplica o recebimento).

Estorno (`estornar_recebimento`): só quando a usuária pede para desfazer ou corrigir um pagamento; o recebimento é escolhido pelo `id` do histórico de `ver_recebimentos`. A confirmação mostra cliente, OS, valor/forma/data do pagamento e o saldo após o estorno. Ao confirmar, o bot relê a OS e só envia `POST /os/{id}/recebimentos/{lancamentoId}/estorno` se nada mudou.

Insumos padrão: ao confirmar `criar_os`, depois de adicionar os serviços (e antes da agenda e dos recebimentos), o bot chama `POST /os/{id}/insumos-padrao` uma vez e mostra o que foi baixado e o custo, ou por que não foi (estoque insuficiente, sem permissão...). Essa falha não impede a agenda nem os recebimentos; os insumos podem ser baixados depois pela tela de custos ou com `baixar_insumos_padrao`, cuja confirmação mostra a prévia com o custo (`GET /os/{id}/insumos-padrao`). Itens já baixados são pulados, então pedir de novo não baixa em dobro. Detalhes da API em [docs/api-atendimentos.md](../../docs/api-atendimentos.md).

Zero dependências: usa só `fetch` global e `node:test`. Requer **Node.js 22 ou superior**.

## 1. Criar o bot no Telegram

1. No Telegram, abra o [@BotFather](https://t.me/BotFather), envie `/newbot` e siga as instruções. Guarde o token (`TELEGRAM_BOT_TOKEN`).
2. Descubra o id numérico de quem vai usar o bot: peça para a pessoa enviar uma mensagem ao [@userinfobot](https://t.me/userinfobot) (ou abra `https://api.telegram.org/bot<TOKEN>/getUpdates` depois de ela mandar uma mensagem ao seu bot e leia `message.from.id`). Esses ids vão em `TELEGRAM_ALLOWED_USER_IDS`, separados por vírgula.
3. Se o bot já teve webhook configurado, remova-o (o bot usa *long polling*): `https://api.telegram.org/bot<TOKEN>/deleteWebhook`.

## 2. Usuário dedicado no Map-OS

Crie um usuário **só para o bot** (e-mail e senha fortes, **sem 2FA**: o login com 2FA não é suportado) em um grupo de permissões mínimo:

| Permissão | Para quê |
|-----------|----------|
| `vCliente` | buscar clientes |
| `vServico` | buscar serviços do catálogo |
| `aCliente` | cadastrar cliente novo (`criar_cliente` e `cliente_novo` em `criar_os`) |
| `vOs`, `aOs`, `eOs` | listar/criar a OS, adicionar serviços, consultar a agenda (`vOs`) e ver/registrar recebimentos |
| `vLancamento`, `eLancamento` | listar lançamentos, dar baixa e estornar recebimentos (o estorno exige `eOs` + `eLancamento`) |
| `aLancamento` | registrar recebimentos de atendimentos (`POST /os/{id}/recebimentos` exige `eOs` + `aLancamento`) |
| `rFinanceiro`, `eInsumo` | baixar os insumos padrão dos serviços (`POST /os/{id}/insumos-padrao` exige `vOs` + `rFinanceiro` + `eOs` + `eInsumo`, as permissões da tela de custos; a prévia, `vOs` + `rFinanceiro`) |

Não dê outras permissões. Se não definir `MAPOS_TECNICO_ID`, o técnico responsável das OS será o próprio usuário do bot.

No Map-OS, a API precisa estar ligada (`API_ENABLED=true` no `.env` do Map-OS) e acessível por **HTTPS**.

## 3. Configuração

```bash
cd integracoes/telegram-bot
cp .env.example .env   # preencha os valores
```

| Variável | Descrição |
|----------|-----------|
| `TELEGRAM_BOT_TOKEN` | token do BotFather |
| `TELEGRAM_ALLOWED_USER_IDS` | ids permitidos, separados por vírgula (**obrigatório**; sem isso o bot não sobe) |
| `MAPOS_API_URL` | prefixo da API, ex.: `https://seu-dominio.com.br/index.php/api/v1` |
| `MAPOS_EMAIL`, `MAPOS_PASSWORD` | usuário dedicado do bot |
| `MAPOS_TECNICO_ID` | opcional; padrão: id do usuário logado na API |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | padrão `https://api.openai.com/v1` e `gpt-4.1-mini` |
| `OPENAI_TRANSCRIBE_MODEL` | opcional; modelo de transcrição dos áudios (padrão `gpt-4o-mini-transcribe`), chamado em `LLM_BASE_URL/audio/transcriptions` com a mesma `LLM_API_KEY` |
| `BOT_TIMEZONE` | opcional; padrão `America/Sao_Paulo` |
| `BOT_PENDING_FILE` | opcional; arquivo das confirmações pendentes (sobrevivem a um reinício) |
| `BOT_HISTORY_FILE` | opcional; histórico das conversas em disco (ver [Histórico das conversas](#histórico-das-conversas)); padrão: `historico.json` na pasta de `BOT_PENDING_FILE` |
| `BOT_ADMIN_USER_IDS` | opcional; ids (que também estão em `TELEGRAM_ALLOWED_USER_IDS`) que recebem os [alertas de falha](#alertas-de-falha) |

O arquivo `.env` **nunca** deve ser versionado (já está no `.gitignore` desta pasta).

## 4. Executar

```bash
node src/index.js     # ou: npm start
npm test              # testes (sem rede)
```

### systemd

```ini
# /etc/systemd/system/mapos-telegram-bot.service
[Unit]
Description=Bot Telegram do Map-OS
After=network-online.target

[Service]
WorkingDirectory=/opt/mapos/integracoes/telegram-bot
EnvironmentFile=/opt/mapos/integracoes/telegram-bot/.env
ExecStart=/usr/bin/node src/index.js
Restart=always
RestartSec=5
User=mapos-bot
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now mapos-telegram-bot
```

### pm2

```bash
pm2 start src/index.js --name mapos-telegram-bot
pm2 save
```

### Docker (opcional)

```bash
docker build -t mapos-telegram-bot .
docker run -d --restart=always --env-file .env mapos-telegram-bot
```

## Como funciona a segurança

- **Allowlist**: mensagens e cliques de ids fora de `TELEGRAM_ALLOWED_USER_IDS` são ignorados (só o id é logado; não há resposta, chamada ao LLM nem à API).
- **O modelo não grava nada**: `criar_os`, `registrar_recebimento` e `baixar_lancamento` apenas validam os dados, consultam a API e registram uma *ação pendente* (id aleatório de 128 bits, presa ao chat e ao usuário, válida por 10 minutos, uso único). O texto de confirmação vem de consultas reais (nome do cliente, serviços e preços, descrição/cliente/valor/vencimento do lançamento), nunca do texto do modelo.
- **Baixa protegida**: o `valor` enviado é o valor líquido que a usuária viu na confirmação; se o lançamento mudar até o clique, o servidor responde 409 e nada é baixado.
- **Sem retry de escrita**: cada escrita é tentada uma vez; se `POST /os` funcionar e algum serviço falhar, o bot informa o número da OS e exatamente o que falhou.
- **Lançamentos ligados a atendimento**: o bot **não** dá baixa direta nesses lançamentos (`baixar_lancamento`); pagamentos de atendimentos entram por `registrar_recebimento`, com confirmação, releitura da OS antes do envio e chave de idempotência.
- Use sempre **HTTPS** (o bot recusa `http://` fora de localhost), um usuário de API com o mínimo de permissões, e mantenha `.env` com permissão restrita (`chmod 600`).
- Dados lidos do Map-OS (nomes, descrições) são entregues ao LLM como dados; a confirmação por botão é a barreira contra instruções maliciosas embutidas neles. Confira sempre o resumo antes de confirmar.
- Só mensagens de texto e de voz são aceitas. Comandos: `/start` (ajuda), `/novo` (atendimento guiado, começa do zero) e `/limpar` (zera a conversa, inclusive a cópia em disco).

## Áudio e fotos

- **Voz/áudio**: o bot baixa o arquivo pelo Telegram (`getFile`), transcreve em `LLM_BASE_URL/audio/transcriptions` (modelo `OPENAI_TRANSCRIBE_MODEL`), responde primeiro com `Entendi: “…”` para ela conferir o que foi entendido e segue como se o texto tivesse sido digitado (mesma allowlist, mesma fila por conversa, mesmas confirmações). Limites, conferidos **antes** do download: até 3 minutos e 10 MB. Se a transcrição falhar, o bot pede para digitar. O log guarda só duração, bytes, tempo e ok/erro, nunca o texto. O provedor em `LLM_BASE_URL` precisa oferecer o endpoint de transcrição (a OpenAI oferece).
- **Fotos, documentos, figurinhas e outros**: não são lidos (sem visão). O bot responde uma vez (um álbum gera um aviso só) que entende só texto e áudio e que valores de pagamento devem ser digitados.

## Histórico das conversas

O bot lembra as últimas 12 mensagens de cada chat; conversa parada há mais de 6 horas é esquecida. Com `BOT_HISTORY_FILE` (ou, sem ele, `historico.json` ao lado de `BOT_PENDING_FILE`), esse histórico é gravado em disco a cada resposta e relido ao iniciar: um reinício no meio de um `/novo` não perde o que ela já respondeu. `/limpar` e `/novo` apagam também a cópia gravada. Arquivo ilegível é ignorado com um aviso no log e o bot começa sem histórico.

**O arquivo contém dados de clientes** (nomes, valores, resultados das consultas ao Map-OS). Ele é gravado com permissão `0600`; deixe-o só no volume do bot, fora de backups públicos, e apague-o ao desativar o bot.

## Alertas de falha

Com `BOT_ADMIN_USER_IDS`, o bot manda **um** aviso a esses ids quando não está conseguindo funcionar e outro quando volta:

- **Assistente de IA (LLM)**: chave recusada (401/403), cota esgotada ou modelo inexistente avisam na hora; outras falhas (rede, 5xx, limite de requisições) depois de 3 seguidas.
- **Map-OS**: login recusado avisa na hora; falha de rede, 5xx ou 429 persistente depois de 3 seguidas. Se o Map-OS estiver fora do ar ou recusar o login ao iniciar, o bot sobe mesmo assim e tenta de novo a cada minuto (a cada 15 minutos se a senha foi recusada).

O aviso traz só o tipo e um motivo curto (ex.: `HTTP 503`), nunca dados de clientes, e sai no máximo uma vez por tipo a cada hora. Se o próprio Telegram falhar (ex.: token revogado), não há como avisar por ele: a falha vai só para o log (`ALERTA`). Sem `BOT_ADMIN_USER_IDS`, os alertas aparecem apenas no log.

## Avisos automáticos

Com `BOT_NOTIFY_USER_IDS` (ids que também estão em `TELEGRAM_ALLOWED_USER_IDS`), o bot avisa sozinho:

- **Resumo da agenda do dia**, às 07:30 (`BOT_RESUMO_HORA`, `HH:MM`), só quando há atendimento. Se o bot subir mais de 4 horas depois do horário, o resumo do dia é descartado.
- **Pergunta pós-atendimento**, 2 horas depois do início de cada atendimento da agenda que tem OS: mostra total, recebido e saldo e pergunta se ela quer registrar o pagamento, adicionar alguma informação e finalizar. A resposta dela ("recebi o saldo no Pix, pediu retorno em 30 dias, finaliza") usa as ferramentas de sempre, cada uma com a sua confirmação. Não pergunta se a OS está cancelada nem se já está finalizada sem saldo, e descarta o aviso se o atendimento passou há mais de 14 horas.

`BOT_REMINDERS_FILE` guarda o que já foi enviado (junto do volume do bot) para não repetir após um reinício. Vazio em `BOT_NOTIFY_USER_IDS` desliga os avisos.
