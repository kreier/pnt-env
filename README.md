# pnt-env

Environmental sensor dashboard and collector for **PNT in THD**.

- **Worker & API:** https://pnt.kreier.workers.dev
- **GitHub Pages:** https://kreier.github.io/pnt-env

## Architecture

- **Storage (`schema.sql`):** Cloudflare D1 (`pnt-env-db`) storing readings at **10-minute intervals** (`ts` floored to 600s Unix epoch seconds). Temperature (°C) and humidity (%) are stored as **integers multiplied by 10** (`temp_c10`, `hum_p10`) for compact storage with 0.1 resolution.
- **Collector & API (`src/worker.js`):**
  - Cron trigger `*/10 * * * *` fetches from `SENSOR_API_URL` (Cloudflare Worker secret) and upserts into D1.
  - `GET /api/health` — DB status, row count, and whether `SENSOR_API_URL` is configured.
  - `GET /api/latest` — latest reading, 1h trend, and 24h high/low/avg.
  - `GET /api/history?range=24h|7d|30d` — historical series (falls back to labeled sample data while D1 is empty).
  - `POST /api/collect` — triggers a manual fetch from `SENSOR_API_URL` (optionally protected by `ADMIN_TOKEN`).
- **Frontend (`public/`):** Mobile-first static dashboard served identically by both `pnt.kreier.workers.dev` and `kreier.github.io/pnt-env` (cross-origin via CORS).

## Configure the Sensor API Secret

Set the public API URL as a Cloudflare Worker secret (it is never exposed by the API):

```bash
npx wrangler secret put SENSOR_API_URL
```

Optional secrets if your API requires them:

```bash
npx wrangler secret put SENSOR_API_KEY         # sent as Authorization: Bearer <key>
npx wrangler secret put SENSOR_JSON_TEMP_PATH  # e.g. current.temperature_2m
npx wrangler secret put SENSOR_JSON_HUM_PATH   # e.g. current.relative_humidity_2m
npx wrangler secret put ADMIN_TOKEN            # protects POST /api/collect
```

The worker auto-detects common JSON structures (`temperature` / `humidity`, `temp` / `hum`, Open-Meteo `current.temperature_2m` / `current.relative_humidity_2m`, Tasmota `StatusSNS`, ThingSpeak `feeds`, etc.).

## Local Development

```bash
npm install
npm test
npm run db:init:local
npm run dev
```

## Database Queries

```bash
npm run db:init:remote
npm run db:query:remote
```
