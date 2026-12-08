#!/bin/sh
# Uses Client/.env for Docker Compose interpolation without sourcing it as
# shell code. This supplies the public Vite build arguments.
#
# Usage:
#   ./docker-up.sh            -> docker compose up --build
#   ./docker-up.sh down       -> docker compose down
#   ./docker-up.sh <args>     -> passed straight to docker compose

set -e

ENV_FILE="./Client/.env"

if [ "$#" -eq 0 ]; then
  set -- up --build
fi

if [ -f "$ENV_FILE" ]; then
  exec docker compose --env-file "$ENV_FILE" "$@"
fi

echo "Warning: $ENV_FILE not found. Client build args may be empty."
exec docker compose "$@"