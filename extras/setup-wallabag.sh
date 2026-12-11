#!/usr/bin/env bash
# Optional, not part of OK Hunt: Wallabag (wallabag.org), a "save it for
# later" reading app, with its own Tailscale name: https://wallabag.<tailnet>
# Run once on the server:  bash extras/setup-wallabag.sh
# You need a Tailscale auth key first (admin console > Settings > Keys).
set -euo pipefail
# Sets up Wallabag in ~/wallabag, next to (not inside) OK Hunt.
mkdir -p ~/wallabag && cd ~/wallabag

# Your tailnet's suffix (e.g. tail1234.ts.net), taken from this machine's name.
TSNAME=$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
URL="https://wallabag.${TSNAME#*.}"
echo "Wallabag will be at: $URL"

# Secrets live in .env (only you can read it). Kept if you run this again.
if [ ! -f .env ]; then
  read -rsp "Paste your Tailscale auth key (tskey-auth-...): " KEY; echo
  (umask 077; printf 'TS_AUTHKEY=%s\nWALLABAG_SECRET=%s\n' "$KEY" "$(openssl rand -hex 24)" > .env)
fi

cat > docker-compose.yml <<EOF
services:
  wallabag:
    image: wallabag/wallabag:latest
    restart: unless-stopped
    environment:
      # SQLite: the whole database is one file in the wallabag-data volume.
      SYMFONY__ENV__DOMAIN_NAME: "$URL"
      SYMFONY__ENV__SECRET: \${WALLABAG_SECRET}
      SYMFONY__ENV__SERVER_NAME: "Wallabag"
      SYMFONY__ENV__FOSUSER_REGISTRATION: "false"
    volumes:
      - wallabag-data:/var/www/wallabag/data
      - wallabag-images:/var/www/wallabag/web/assets/images
    # No ports: only reachable through its Tailscale name below.

  # Gives Wallabag its own name on your tailnet, like okhunt does for OK Hunt.
  tailscale:
    image: tailscale/tailscale:latest
    restart: unless-stopped
    depends_on:
      - wallabag
    environment:
      TS_AUTHKEY: \${TS_AUTHKEY}
      TS_HOSTNAME: wallabag
      TS_STATE_DIR: /var/lib/tailscale
      TS_USERSPACE: "true"
      TS_SERVE_CONFIG: /config/serve.json
    volumes:
      - tailscale-state:/var/lib/tailscale
      - ./serve.json:/config/serve.json:ro

volumes:
  wallabag-data:
  wallabag-images:
  tailscale-state:
EOF

# HTTPS on port 443 of wallabag.<tailnet>, forwarded to the Wallabag container.
cat > serve.json <<'EOF'
{
  "TCP": { "443": { "HTTPS": true } },
  "Web": {
    "${TS_CERT_DOMAIN}:443": {
      "Handlers": { "/": { "Proxy": "http://wallabag:80" } }
    }
  },
  "AllowFunnel": { "${TS_CERT_DOMAIN}:443": false }
}
EOF

docker compose up -d
echo
echo "Done. In a minute, open $URL"
echo "Sign in as wallabag / wallabag, then change the password right away"
echo "(top-right menu > Config > Password)."
