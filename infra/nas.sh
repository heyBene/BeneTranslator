#!/bin/bash
# Run at the repo root on a Linux x86_64 NAS.
set -euo pipefail
: "${1:?supply the HTTPS origin without a trailing slash}"
backend=${2:-vulkan}
case "$backend" in
  vulkan) test -c /dev/dri/renderD128 ;;
  cuda12) mkdir -p models/cuda-cache; nvidia-ctk cdi list | grep -Fx "nvidia.com/gpu=${GPU_ID:-0}" ;;
  *) echo 'Use vulkan or cuda12' >&2; exit 1 ;;
esac
mkdir -p models
(cd models && bash ../infra/fetch.sh "$backend")
if [ ! -f .env ]; then
  umask 077
  mkdir -p .local
  test -f .local/access.txt || openssl rand -hex 24 >.local/access.txt
  {
    echo "ORIGIN=${1%/}"
    if [ "$backend" = vulkan ]; then
      echo "RENDER_GID=$(stat -c %g /dev/dri/renderD128)"
    else
      echo "COMPOSE_FILE=compose.yaml:compose.nvidia.yaml"
      echo "GPU_ID=${GPU_ID:-0}"
    fi
    echo "STREAM_KEY=$(openssl rand -hex 32)"
    echo "ACCESS_HASH=$(tr -d '\n' <.local/access.txt | sha256sum | cut -d' ' -f1)"
  } >.env
fi
docker compose build speech
docker compose run --rm --no-deps mt /app/bin/llama-server --list-devices
docker compose up -d
