#!/usr/bin/env bash
set -Eeuo pipefail

# Atualiza a aplicação Rafaela no Docker Swarm da VM.
# Execute da cópia do repositório já clonada na VM.

REPO_DIR="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "Erro: execute este script dentro do repositório MapOS." >&2
  exit 1
}
BRANCH="${DEPLOY_BRANCH:-customizacao/automacoes-producao}"
IMAGE="rafaela-mapos"
SERVICES=(rafaela_app rafaela_worker rafaela_backup)
ROLLBACK_FILE="/var/lib/mapos/deploy/rafaela-previous-image"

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

echo "[1/5] Sincronizando origin/$BRANCH..."
git fetch origin "$BRANCH"
git reset --hard "origin/$BRANCH"

COMMIT="$(git log -1 --format=%h HEAD -- . \
  ':(exclude)deploy/deploy.sh' \
  ':(exclude)deploy/portainer.md' \
  ':(exclude)deploy/portainer-swarm.yaml' \
  ':(exclude)deploy/portainer-bot.yaml' \
  ':(exclude)deploy/deploy-bot.sh' \
  ':(exclude)integracoes')"
[[ -n "$COMMIT" ]] || die "Não consegui identificar o commit do código da aplicação."
TAG="$IMAGE:$COMMIT"
PREVIOUS_IMAGE="$(docker service inspect rafaela_app --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' 2>/dev/null)" \
  || die "Serviço rafaela_app não encontrado."
[[ -n "$PREVIOUS_IMAGE" ]] || die "Não consegui identificar a imagem atual para rollback."

if [[ "$PREVIOUS_IMAGE" == "$TAG" ]]; then
  echo "A aplicação já está na imagem $TAG; nenhum serviço será reiniciado."
  exit 0
fi

for SERVICE in "${SERVICES[@]}"; do
  docker service inspect "$SERVICE" >/dev/null 2>&1 \
    || die "Serviço $SERVICE não encontrado; nenhum deploy foi iniciado."
done

echo "[2/5] Construindo $TAG..."
docker build --pull --tag "$TAG" .

mkdir -p "$(dirname "$ROLLBACK_FILE")"
printf '%s\n' "$PREVIOUS_IMAGE" > "$ROLLBACK_FILE"

rollback() {
  local status=$?
  if (( status != 0 )); then
    echo "Deploy falhou; tentando restaurar $PREVIOUS_IMAGE nos serviços..." >&2
    for SERVICE in "${SERVICES[@]}"; do
      docker service update --detach=false --image "$PREVIOUS_IMAGE" "$SERVICE" || true
    done
    echo "Imagem anterior mantida em $ROLLBACK_FILE" >&2
  fi
  exit "$status"
}
trap rollback EXIT

echo "[3/5] Atualizando serviços para $TAG..."
for SERVICE in "${SERVICES[@]}"; do
  docker service update --detach=false --image "$TAG" "$SERVICE"
done

echo "[4/5] Conferindo réplicas..."
for SERVICE in "${SERVICES[@]}"; do
  REPLICAS="$(docker service ls --filter "name=${SERVICE}" --format '{{.Name}} {{.Replicas}}' | awk -v s="$SERVICE" '$1 == s {print $2}')"
  [[ "$REPLICAS" == "1/1" ]] || die "$SERVICE está com réplicas $REPLICAS (esperado 1/1)."
done

trap - EXIT
echo "[5/5] Deploy concluído: $TAG"
echo "Rollback (se necessário):"
for SERVICE in "${SERVICES[@]}"; do
  echo "  docker service update --detach=false --image \"$(cat "$ROLLBACK_FILE")\" $SERVICE"
done
