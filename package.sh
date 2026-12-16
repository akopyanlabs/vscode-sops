#!/usr/bin/env bash
# Builds the extension and packages a .vsix entirely inside Docker.
# No Node/vsce tooling is required on the host.
set -euo pipefail

IMAGE="${SOPS_BUILD_IMAGE:-node:20-bookworm-slim}"
cd "$(dirname "$0")"

docker run --rm \
  -v "$(pwd)":/work \
  -w /work \
  -u "$(id -u):$(id -g)" \
  -e NPM_CONFIG_CACHE=/tmp/.npm \
  -e NPM_CONFIG_UPDATE_NOTIFIER=false \
  "$IMAGE" \
  bash -c 'set -eux; npm ci --no-fund --no-audit; npm run compile; npx --yes @vscode/vsce package --allow-missing-repository'

echo
ls -lh ./*.vsix
