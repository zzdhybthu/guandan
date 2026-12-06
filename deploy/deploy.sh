#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SSH_HOST="${DEPLOY_SSH_HOST:-spaceship}"
REMOTE_SITE_DIR="${DEPLOY_REMOTE_SITE_DIR:-/home/jimefzytds/g.ziyic941.shop}"
BASE_PATH="${VITE_BASE_PATH:-/poker/}"
SUBPATH_TRIMMED="${BASE_PATH#/}"
SUBPATH_TRIMMED="${SUBPATH_TRIMMED%/}"
REMOTE_APP_DIR="${REMOTE_SITE_DIR}/${SUBPATH_TRIMMED}"

cd "${ROOT_DIR}"

echo "==> [1/4] Building Fool's Salon with VITE_BASE_PATH=${BASE_PATH}"
VITE_BASE_PATH="${BASE_PATH}" npm run build

echo "==> [2/4] Ensuring remote directory ${SSH_HOST}:${REMOTE_APP_DIR}"
ssh -o BatchMode=yes "${SSH_HOST}" "mkdir -p '${REMOTE_APP_DIR}'"

echo "==> [3/4] Syncing dist/ -> ${SSH_HOST}:${REMOTE_APP_DIR}/"
rsync -avz --delete --exclude='.htaccess' \
  "${ROOT_DIR}/dist/" \
  "${SSH_HOST}:${REMOTE_APP_DIR}/"

echo "==> [4/4] Installing .htaccess rules (root redirect -> /poker/ & subpath SPA rules)"
scp -q "${ROOT_DIR}/deploy/root.htaccess" "${SSH_HOST}:${REMOTE_SITE_DIR}/.htaccess"
scp -q "${ROOT_DIR}/deploy/poker.htaccess" "${SSH_HOST}:${REMOTE_APP_DIR}/.htaccess"

echo "==> Done! Deployed to https://g.ziyic941.shop/${SUBPATH_TRIMMED}/ (root redirects here)."
