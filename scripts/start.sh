#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p session
if [ ! -e .env ]; then
  token=$(openssl rand -hex 32)
  printf 'MCP_TOKEN=%s\nLOCAL_UID=%s\nLOCAL_GID=%s\nALLOW_WRITES=false\n' \
    "$token" "$(id -u)" "$(id -g)" >.env
fi
if ! grep -q '^ADMIN_TOKEN=' .env; then
  token=$(openssl rand -hex 32)
  printf '\nADMIN_TOKEN=%s\n' "$token" >>.env
fi
docker compose up --build -d --wait
