#!/usr/bin/env bash
# Build the web app and deploy it to the production server (8.218.183.79:80).
# Usage: bash deploy/deploy.sh
set -euo pipefail

SERVER="root@8.218.183.79"
ROOT="C:/webws"
PASS_FILE="$ROOT/.askpass.sh"

export SSH_ASKPASS="$PASS_FILE"
export SSH_ASKPASS_REQUIRE=force
export DISPLAY=:0
SSH_OPTS=(-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null)

echo "[1/5] Building web app..."
npm --prefix "$ROOT" run build -w web

echo "[2/5] Writing version.json..."
node -e "
const fs = require('fs');
const pkg = JSON.parse(fs.readFileSync('$ROOT/web/package.json', 'utf8'));
fs.writeFileSync('$ROOT/web/dist/version.json', JSON.stringify({ version: pkg.version, build: new Date().toISOString() }));
"

echo "[3/5] Uploading site..."
ssh "${SSH_OPTS[@]}" "$SERVER" 'mkdir -p /opt/webws/site && rm -rf /opt/webws/site/*'
tar -czf - -C "$ROOT/web/dist" . | ssh "${SSH_OPTS[@]}" "$SERVER" 'tar -xzf - -C /opt/webws/site'

echo "[4/5] Uploading server.py..."
scp "${SSH_OPTS[@]}" "$ROOT/deploy/server.py" "$SERVER:/opt/webws/server.py" >/dev/null

echo "[5/5] Restarting service..."
ssh "${SSH_OPTS[@]}" "$SERVER" 'systemctl restart webws && sleep 1 && systemctl is-active webws'

echo "Deployed: http://8.218.183.79/"
