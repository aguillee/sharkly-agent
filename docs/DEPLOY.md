# Run Sharkly on a server

One process serves the website, the API and the watcher. It needs Node 22.13 or newer,
a domain and any small Debian or Ubuntu server.

## 1. What to have ready

| What | Where |
| --- | --- |
| SentX reporting key and affiliate access | [sentx.io/user/settings](https://sentx.io/user/settings), affiliate on request |
| Anthropic API key | [console.anthropic.com](https://console.anthropic.com) |
| WalletConnect project ID (free) | [dashboard.reown.com](https://dashboard.reown.com), with your domain allowed |
| A **new** Hedera account only for the agent | Any wallet. Around 30 HBAR covers fees |
| A subdomain pointing to the server | Your DNS provider |

## 2. Install

```bash
sudo useradd --system --home /opt/sharkly --shell /usr/sbin/nologin sharkly
sudo git clone -b v2 https://github.com/aguillee/sharkly-agent.git /opt/sharkly
cd /opt/sharkly
sudo npm run setup
sudo mkdir -p data
sudo cp .env.example .env
sudo chown -R sharkly:sharkly data .env
sudo chmod 600 .env
```

Edit `/opt/sharkly/.env` on the server. Leave `DRY_RUN=true` for now and set `PUBLIC_URL`.
Save a copy of `MASTER_KEY` in a password manager: the database is useless without it.

## 3. Start

```bash
sudo cp deploy/sharkly.service deploy/sharkly-backup.service deploy/sharkly-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now sharkly sharkly-backup.timer
journalctl -u sharkly -f
```

Install [Caddy](https://caddyserver.com/docs/install), put your domain in `deploy/Caddyfile`
and add that block to `/etc/caddy/Caddyfile`:

```bash
sudo systemctl reload caddy
```

With nginx, set `client_max_body_size 7m` (photos in the chat), proxy to `127.0.0.1:3000`, send `X-Forwarded-For` and set `proxy_buffering off`
for `/api/live`. Keep the port closed to the internet.

## 4. Go live

1. Check the site in simulation: log in, confirm an order and watch a study.
2. In `.env` set `DRY_RUN=false`, `AGENT_PRIVATE_KEY`, `SENTX_AFFILIATE_KEY` and the two
   `HEDERA_AFFILIATE_*` values. For the first test set `MAX_HBAR_PER_PURCHASE=10`.
3. `sudo systemctl restart sharkly`. The log must say `LIVE on mainnet`. Sharkly refuses to
   start if the key does not belong to the agent account.
4. Log in with your own wallet, sign a small allowance and order one cheap NFT.
5. Check the three transactions and the topic on HashScan from the panel, then press
   **Check it** in "Your history on Hedera".

## Day to day

- **Update**: `cd /opt/sharkly && sudo git pull && sudo npm run setup && sudo systemctl restart sharkly`.
  A purchase in progress continues after the restart.
- **Backups**: every night in `data/backups`, the last 14. Copy them to another machine.
- **Agent balance**: Sharkly needs a 10 HBAR reserve for fees. Below it, orders wait and the panel says so.
- **Stop all purchases**: `sudo systemctl stop sharkly`. Each user can also stop their own agent
  or revoke the allowance from the panel.
