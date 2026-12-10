#!/usr/bin/env bash
# Optional, not part of OK Hunt: a Homepage dashboard (gethomepage.dev) for
# the Mac Pro, showing CPU, memory, temperature, disk and the OK Hunt
# containers. Run once on the server:  bash extras/setup-homepage.sh
# Then publish it on your tailnet:     sudo tailscale serve --bg --https=8443 3010
set -euo pipefail
# Sets up Homepage in ~/homepage, next to (not inside) OK Hunt.
mkdir -p ~/homepage/config && cd ~/homepage

# This machine's Tailscale name (e.g. okhunt.tail1234.ts.net) and the
# prefix Docker gave OK Hunt's containers (e.g. ok-hunt from ok-hunt-app-1).
TSNAME=$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
OKHUNT=$(docker ps --format '{{.Names}}' | grep -- '-app-1$' | head -1 | sed 's/-app-1$//')
# OK Hunt's address: its own Tailscale name (okhunt.<tailnet>) if it has one
# (README "Its own Tailscale name"), else this machine's.
if docker ps --format '{{.Names}}' | grep -q -- "^$OKHUNT-tailscale-1$"; then
  APPHOST="okhunt.${TSNAME#*.}"
else
  APPHOST="$TSNAME"
fi
echo "Tailscale name: $TSNAME   OK Hunt: https://$APPHOST   containers: $OKHUNT-app-1, $OKHUNT-db-1, $OKHUNT-backup-1"

cat > docker-compose.yml <<EOF
services:
  homepage:
    image: ghcr.io/gethomepage/homepage:latest
    restart: unless-stopped
    ports:
      - "127.0.0.1:3010:3000"   # only this machine; Tailscale publishes it
    volumes:
      - ./config:/app/config
    environment:
      HOMEPAGE_ALLOWED_HOSTS: "$TSNAME:8443,$TSNAME,localhost:3010,127.0.0.1:3010"
    depends_on:
      - dockerproxy
  # Lets Homepage read container status without full access to Docker.
  dockerproxy:
    image: ghcr.io/tecnativa/docker-socket-proxy:latest
    restart: unless-stopped
    environment:
      CONTAINERS: 1
      POST: 0
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
EOF

cat > config/settings.yaml <<'EOF'
title: Mac Pro
theme: dark
color: stone
headerStyle: clean
layout:
  OK Hunt:
    style: row
    columns: 3
EOF

cat > config/docker.yaml <<'EOF'
macpro:
  host: dockerproxy
  port: 2375
EOF

cat > config/services.yaml <<EOF
- OK Hunt:
    - App:
        href: https://$APPHOST
        description: Ranch map, hunt log and forecasts
        icon: mdi-map-marker-radius
        server: macpro
        container: $OKHUNT-app-1
    - Database:
        description: PostgreSQL with PostGIS
        icon: mdi-database
        server: macpro
        container: $OKHUNT-db-1
    - Backups:
        description: Nightly database and photo backups
        icon: mdi-backup-restore
        server: macpro
        container: $OKHUNT-backup-1
EOF

cat > config/widgets.yaml <<'EOF'
- resources:
    label: Mac Pro
    cpu: true
    memory: true
    cputemp: true
    units: imperial
    uptime: true
- resources:
    label: Disk
    disk: /
- datetime:
    text_size: xl
    format:
      timeStyle: short
EOF

echo "[]" > config/bookmarks.yaml

docker compose up -d
echo "Done. On this machine: http://localhost:3010"
