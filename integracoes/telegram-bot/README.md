# Bot de Telegram para o Map-OS

Serviço Node independente que deixa a atendente escrever em texto livre, por exemplo:

> atendi o João, troquei a tela, R$ 300 no Pix

O bot usa um LLM (API compatível com OpenAI, com *tool calling*) para entender a mensagem, **busca** clientes, serviços e lançamentos pela API REST do Map-OS (`/api/v1`) e, antes de gravar qualquer coisa, mostra um resumo montado pelo código com os dados reais do sistema e pede confirmação com botões **✅ Confirmar / ❌ Cancelar**. Só depois do clique ele:

- cria a OS (`POST /os`) e adiciona os serviços (`POST /os/{id}/servicos`); e/ou
- dá baixa em um lançamento a receber (`POST /lancamentos/{id}/baixa`).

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
| `vOs`, `aOs`, `eOs` | criar a OS e adicionar serviços |
| `vLancamento`, `eLancamento` | listar lançamentos e dar baixa |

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
| `BOT_TIMEZONE` | opcional; padrão `America/Sao_Paulo` |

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
- **O modelo não grava nada**: `criar_os` e `baixar_lancamento` apenas validam os dados, consultam a API e registram uma *ação pendente* (id aleatório de 128 bits, presa ao chat e ao usuário, válida por 10 minutos, uso único). O texto de confirmação vem de consultas reais (nome do cliente, serviços e preços, descrição/cliente/valor/vencimento do lançamento), nunca do texto do modelo.
- **Baixa protegida**: o `valor` enviado é o valor líquido que a usuária viu na confirmação; se o lançamento mudar até o clique, o servidor responde 409 e nada é baixado.
- **Sem retry de escrita**: cada escrita é tentada uma vez; se `POST /os` funcionar e algum serviço falhar, o bot informa o número da OS e exatamente o que falhou.
- **Lançamentos ligados a atendimento**: o bot **não** dá baixa em lançamentos vinculados ao fluxo de recebimento de um atendimento; isso deve ser feito no Map-OS.
- Use sempre **HTTPS** (o bot recusa `http://` fora de localhost), um usuário de API com o mínimo de permissões, e mantenha `.env` com permissão restrita (`chmod 600`).
- Dados lidos do Map-OS (nomes, descrições) são entregues ao LLM como dados; a confirmação por botão é a barreira contra instruções maliciosas embutidas neles. Confira sempre o resumo antes de confirmar.
- Só mensagens de texto são aceitas. Comandos: `/start` (ajuda) e `/limpar` (zera a conversa).
