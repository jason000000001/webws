#!/usr/bin/env bash
# Build the web app and deploy frontend + backend to the production server (8.218.183.79:80).
# Usage: bash deploy/deploy.sh
set -euo pipefail

SERVER="root@8.218.183.79"
ROOT="C:/webws"
PASS_FILE="$ROOT/.askpass.sh"

export SSH_ASKPASS="$PASS_FILE"
export SSH_ASKPASS_REQUIRE=force
export DISPLAY=:0
SSH_OPTS=(-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null)

echo "[1/7] Building web app..."
npm --prefix "$ROOT" run build -w web

echo "[2/7] Writing version.json..."
node -e "
const fs = require('fs');
const pkg = JSON.parse(fs.readFileSync('$ROOT/web/package.json', 'utf8'));
fs.writeFileSync('$ROOT/web/dist/version.json', JSON.stringify({ version: pkg.version, build: new Date().toISOString() }));
"

echo "[3/7] Uploading site..."
# Keep previously hashed assets so already-open pages can still lazily load
# chunks after a deployment; only index.html / version.json get overwritten.
ssh "${SSH_OPTS[@]}" "$SERVER" 'mkdir -p /opt/webws/site/assets'
tar -czf - -C "$ROOT/web/dist" . | ssh "${SSH_OPTS[@]}" "$SERVER" 'tar -xzf - -C /opt/webws/site && find /opt/webws/site/assets -type f -mtime +30 -delete'

echo "[4/7] Uploading server.py..."
scp "${SSH_OPTS[@]}" "$ROOT/deploy/server.py" "$SERVER:/opt/webws/server.py" >/dev/null

echo "[5/7] Uploading and publishing backend..."
ssh "${SSH_OPTS[@]}" "$SERVER" 'mkdir -p /opt/webws/backend-src'
tar --exclude='.git' --exclude='bin' --exclude='obj' -czf - -C "$ROOT/backend/MD.Message.Client" . | ssh "${SSH_OPTS[@]}" "$SERVER" 'tar -xzf - -C /opt/webws/backend-src'
scp "${SSH_OPTS[@]}" "$ROOT/deploy/backend.appsettings.json" "$SERVER:/opt/webws/backend.appsettings.template.json" >/dev/null
ssh "${SSH_OPTS[@]}" "$SERVER" '
set -e
cd /opt/webws/backend-src
dotnet publish MD.Message.Client.csproj -c Release -o /opt/webws/backend >/tmp/webws-backend-publish.log 2>&1
if [ ! -f /opt/webws/backend/appsettings.json ]; then
  cp /opt/webws/backend.appsettings.template.json /opt/webws/backend/appsettings.json
fi
if [ ! -f /etc/systemd/system/md-message-client.service ]; then
  cat > /etc/systemd/system/md-message-client.service <<EOF
[Unit]
Description=WebWS backend (MD.Message.Client)
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/webws/backend
ExecStart=/usr/bin/dotnet /opt/webws/backend/MD.Message.Client.dll
Environment=ASPNETCORE_URLS=http://127.0.0.1:49593
Environment=ASPNETCORE_ENVIRONMENT=Production
Restart=always
RestartSec=2
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable md-message-client
fi
systemctl restart md-message-client
'

echo "[6/7] Restarting web service..."
ssh "${SSH_OPTS[@]}" "$SERVER" 'systemctl restart webws && sleep 1 && systemctl is-active webws && systemctl is-active md-message-client'

echo "[7/7] Checking backend health..."
curl -fsS -m 5 http://8.218.183.79/health >/dev/null && echo "Backend health OK" || echo "Backend health check failed (check systemctl status md-message-client)"

echo "Deployed: http://8.218.183.79/"
