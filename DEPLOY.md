# Running CommuteX 24/7

A laptop that sleeps, or a tunnel that changes address, is not 24/7. You need (1) a machine that is always on,
(2) a permanent HTTPS address (phones only allow GPS, push and mic on HTTPS), and (3) a disk that survives restarts.

## What the server needs
| Setting | Why |
|---|---|
| `GEMINI_API_KEY` or `OPENAI_API_KEY` (+ `OPENAI_MODEL`) | Required, or the server exits at start. |
| `TOMTOM_KEY` | Optional, live traffic. Required for smart alarm re-check to be meaningful. |
| `NODE_ENV=production` | Locks the advisory endpoints unless `ADMIN_TOKEN` is set. |
| `ADMIN_TOKEN` | Long random string. Needed to post fake metro delays on a public server. |
| `DB_PATH` | Must be on a **persistent volume** (Docker image uses `/data/commutex.db`). **Losing it loses all alarms, push subscriptions and saved places – there is no way to recover them.** |
| `PORT` | Most hosts set this for you. |

Health check URL: `/healthz` (returns `ok`). Needs Node 22.13+ (SQLite is built in). Set the secrets as environment
variables on the host. Do not upload your `.env` file.

---

## ⚠ Free-tier hosting warnings

> **Alarms and push subscriptions live in a single SQLite file on disk.**
> Every free tier has at least one of these failure modes. Understand them before you rely on wake-up alarms.

| Platform | Risk |
|---|---|
| **Render (free)** | Disk is **ephemeral** – every deploy or restart wipes it. `DB_PATH` on the default disk is lost. You must upgrade to a Paid plan and attach a persistent disk, or the database is gone on each redeploy. |
| **Railway (free)** | Provides a persistent volume, but the free tier has a monthly usage cap. When the cap is hit the app sleeps and push notifications stop. |
| **Fly.io (free)** | Persistent volumes available; free tier is generous but limited to 3 GB. Keep `DB_PATH=/data/commutex.db` and mount the volume at `/data`. |
| **Render, Railway, Fly** | All free tiers **spin down after inactivity** (typically 15 min without a request). While sleeping, the alarm background loop is not running, so push notifications are delayed or skipped. Use an external uptime monitor (UptimeRobot, BetterUptime – both free) to ping `/healthz` every 5 minutes and prevent sleep. |
| **Cloudflare Tunnel (quick link)** | The `cloudflared tunnel --url` quick link changes address on every restart. Push subscriptions break because the endpoint URL changes. Use a **named tunnel** on a domain you own for a stable URL. |
| **Any free tier** | Do not run more than **one instance**. SQLite is a single-file database; two instances writing to the same file will corrupt it. |

---

## Option A: a small cloud host with Docker (recommended)

Any host that runs a Dockerfile, gives you a persistent volume and an https URL works (Fly.io, Railway, Render Paid and a plain VPS all do).

1. Put the project in a Git repo (`.gitignore` already keeps `.env`, `node_modules` and the database out).
2. Create the app from the repo / Dockerfile.
3. **Attach a persistent volume mounted at `/data`.** Without it, every redeploy wipes the database and all alarms are lost permanently.
4. Set the environment variables above on the host.
5. Set the health check path to `/healthz` and the restart policy to `always`.
6. Keep it to **one instance** (SQLite is a single-file database).
7. Set up an external uptime monitor (UptimeRobot – free tier pings every 5 min) pointing at `https://YOUR-URL/healthz` to keep the app awake and to alert you if it goes down.
8. Open the https URL it gives you.

## Option B: your own always-on machine (PC, mini PC, Raspberry Pi)

1. `npm install`, copy `.env.example` to `.env`, fill it in, set `NODE_ENV=production` and `ADMIN_TOKEN`.
2. Keep it running and restart it on crash/reboot: `npm i -g pm2`, `pm2 start server.js --name commutex`, `pm2 save`
   (Linux/Mac: `pm2 startup`; Windows: use Task Scheduler or the `pm2-installer` project).
3. Turn off sleep in the OS power settings.
4. For a **permanent** https address use a Cloudflare *named* tunnel on a domain you own. The quick
   `cloudflared tunnel --url ...` link from the README changes every time it restarts, so push subscriptions and the installed
   app break.

---

## After it is live

- Open the site on your phone, open Alarms once and allow notifications, so alarms ring with the tab closed.
- Alarms and push subscriptions are **private per browser** (a random ID is stored in `localStorage`). Clearing site data means that browser starts with an empty alarm list.
- Users can download or delete their data at `/privacy.html`.
- The smart alarm re-check loop runs every 12 minutes and moves the ring time **earlier** (never later) if live traffic increases. This requires `TOMTOM_KEY` (or the time-of-day estimate is used as a fallback).
- Fake a metro delay on a public server: `curl -X POST https://YOUR-URL/api/advisory -H "Content-Type: application/json" -H "x-admin-token: YOUR_TOKEN" -d '{"line":"Blue","delay_min":15,"note":"Signal fault"}'`

---

## Database backup routine

The database is a single file (`DB_PATH`, default `./commutex.db`). Back it up regularly:

```bash
# Manual backup (run from the host or via SSH)
cp /data/commutex.db /data/commutex-$(date +%Y%m%d).db

# Automated nightly backup with cron (add to crontab with `crontab -e`)
0 3 * * * cp /data/commutex.db /data/backups/commutex-$(date +\%Y\%m\%d).db

# Keep only the last 14 days (add after the cp line)
find /data/backups -name "commutex-*.db" -mtime +14 -delete
```

For cloud hosts, use the platform's volume snapshot feature if available. On Fly.io: `fly volumes snapshots list <vol-id>`.

> **Spending alerts**: set a budget alert in your cloud dashboard to notify you at 80% of your monthly limit. For AI spend, OpenAI and Google AI Studio both have usage limits you can set per key. CommuteX limits chat to 30 req/min and timetable photos to 5/min per visitor, which keeps AI costs low for personal use.

---

## Uptime monitoring

1. Sign up for [UptimeRobot](https://uptimerobot.com) (free, pings every 5 min).
2. Add a monitor: **HTTP(s)**, URL `https://YOUR-URL/healthz`, keyword `ok`.
3. Set an email or Telegram alert for downtime.
4. This also prevents free-tier sleep on Render/Railway/Fly.

The server limits chat to 30 requests/minute and timetable photos to 5/minute per visitor, to protect your AI credits.
