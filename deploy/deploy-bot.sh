#!/usr/bin/env bash
set -Eeuo pipefail

# Atualiza o bot de Telegram da Rafaela no Docker Swarm da VM.
# Execute da cópia do repositório já clonada na VM. A aplicação tem o seu próprio
# deploy.sh; este script só mexe no serviço rafaela-bot_bot.

REPO_DIR="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "Erro: execute este script dentro do repositório MapOS." >&2
  exit 1
}
BRANCH="${DEPLOY_BRANCH:-customizacao/automacoes-producao}"
IMAGE="rafaela-telegram-bot"
SERVICE="rafaela-bot_bot"
BOT_DIR="integracoes/telegram-bot"
ROLLBACK_FILE="/var/lib/mapos/deploy/rafaela-bot-previous-image"

die() { echo "Erro: $*" >&2; exit 1; }

command -v docker >/dev/null || die "Docker não encontrado."
docker info --format '{{.Swarm.LocalNodeState}}' 2>/dev/null | grep -qx active \
  || die "Este host não é um nó ativo do Docker Swarm."

cd "$REPO_DIR"
CURRENT_BRANCH="$(git branch --show-current)"
[[ "$CURRENT_BRANCH" == "$BRANCH" ]] \
  || die "Branch atual '$CURRENT_BRANCH'; esperado '$BRANCH'. Ajuste DEPLOY_BRANCH se necessário."
git diff --quiet && git diff --cached --quiet \
  || die "A cópia do repositório tem alterações rastreadas. Faça backup/commit antes do deploy."

echo "[1/4] Sincronizando origin/$BRANCH..."
git fetch origin "$BRANCH"
git reset --hard "origin/$BRANCH"

COMMIT="$(git log -1 --format=%h HEAD -- "$BOT_DIR")"
[[ -n "$COMMIT" ]] || die "Não encontrei commits em $BOT_DIR nesta branch."
TAG="$IMAGE:$COMMIT"

if ! docker service inspect "$SERVICE" >/dev/null 2>&1; then
  echo "[2/4] Construindo $TAG..."
  docker build --pull --tag "$TAG" "$BOT_DIR"
  cat <<EOF

O serviço $SERVICE ainda não existe: este é o primeiro deploy.
A imagem $TAG está pronta. Falta criar o secret e a stack (veja deploy/portainer.md,
seção "Bot do Telegram"):
  1. docker secret create rafaela_bot_env_v1 /caminho/do/bot.env
  2. No Portainer, crie a stack "rafaela-bot" com deploy/portainer-bot.yaml,
     trocando REPLACE_TAG por $COMMIT.
EOF
  exit 0
fi

PREVIOUS_IMAGE="$(docker service inspect "$SERVICE" --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}')"
[[ -n "$PREVIOUS_IMAGE" ]] || die "Não consegui identificar a imagem atual para rollback."
# O Swarm acrescenta @sha256:... à imagem; compare só a tag.
if [[ "${PREVIOUS_IMAGE%%@*}" == "$TAG" ]]; then
  echo "O bot já está na imagem $TAG; o serviço não será reiniciado."
  exit 0
fi

echo "[2/4] Construindo $TAG..."
docker build --pull --tag "$TAG" "$BOT_DIR"

mkdir -p "$(dirname "$ROLLBACK_FILE")"
printf '%s\n' "${PREVIOUS_IMAGE%%@*}" > "$ROLLBACK_FILE"

rollback() {
  local status=$?
  if (( status != 0 )); then
    echo "Deploy falhou; tentando restaurar ${PREVIOUS_IMAGE%%@*}..." >&2
    docker service update --detach=false --image "${PREVIOUS_IMAGE%%@*}" "$SERVICE" || true
    echo "Imagem anterior mantida em $ROLLBACK_FILE" >&2
  fi
  exit "$status"
}
trap rollback EXIT

echo "[3/4] Atualizando $SERVICE para $TAG..."
docker service update --detach=false --image "$TAG" "$SERVICE"

echo "[4/4] Conferindo réplicas..."
REPLICAS="$(docker service ls --filter "name=${SERVICE}" --format '{{.Name}} {{.Replicas}}' | awk -v s="$SERVICE" '$1 == s {print $2}')"
[[ "$REPLICAS" == "1/1" ]] || die "$SERVICE está com réplicas $REPLICAS (esperado 1/1)."

trap - EXIT
echo "Deploy concluído: $TAG"
echo "Rollback (se necessário):"
echo "  docker service update --detach=false --image \"$(cat "$ROLLBACK_FILE")\" $SERVICE"
