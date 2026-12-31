# pnt-env

[![GitHub License](https://img.shields.io/github/license/kreier/pnt-env)](LICENSE)
[![GitHub Release](https://img.shields.io/github/v/release/kreier/pnt-env)](https://github.com/kreier/pnt-env/releases)

Environmental sensor dashboard, Cloudflare Worker API, and D1 collector for **PNT in THD**.

- **Worker & API:** https://pnt.kreier.workers.dev
- **GitHub Pages:** https://kreier.github.io/pnt-env/
- **Status API:** https://kreier.github.io/pnt-env/api/v1/status.json

## Features

- **Mobile-first dashboard (`public/`):** Scannable °C and % readings, 1-hour trend indicator, 24-hour low/high range bars, interactive touch/hover SVG chart (`24h`, `7d`, `30d`), and dark/light theme support. Expands on larger screens with 24h averages, dew point, feels-like temperature, and collector/storage details.
- **Compact D1 storage (`schema.sql`):** Stores readings at **10-minute intervals** (`ts` floored to 600s Unix epoch seconds) as **integers multiplied by 10** (`temp_c10`, `hum_p10`) for 0.1 resolution and long-term history.
- **Automatic gap backfill (`src/worker.js`):** Fetches history from `SENSOR_API_URL` (currently `https://wifi.kreier.workers.dev/api/sensors/HV40/desk`, 10-min averaged) and upserts via chunked `DB.batch()`. Requests up to 720h (30 days) on an empty database, or `ceil(gap / 3600) + 1` hours with overlap on subsequent syncs.
- **Service Binding & Free-tier friendly sync:** Uses the Cloudflare Service Binding `SENSOR_SERVICE` → `wifi` for reliable same-account Worker-to-Worker fetches, and runs lightweight stale-check background syncing (`maybeSync`) on API requests instead of consuming a Workers Free cron trigger slot.
- **Cross-origin ready:** Both `pnt.kreier.workers.dev` and `kreier.github.io/pnt-env/` serve the exact same static dashboard, consuming the Worker API via CORS.
- **Repository Status API:** Deployed via the reusable workflow in `kreier/status-api`, publishing `/api/v1/status.json` with SHA-256 commit metadata, language breakdown, and asset stats.

## HTTP API

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/api/health` | `GET` | DB connectivity, stored row count, latest timestamp, and whether `SENSOR_API_URL` is configured (boolean only). |
| `/api/latest` | `GET` | Latest reading, 1-hour trend delta, and 24h high/low/avg statistics. |
| `/api/history?range=24h\|7d\|30d` | `GET` | Downsampled historical series (`[ts, temp_c10, hum_p10]`) plus summary stats. |
| `/api/collect?hours=N` | `POST` | Triggers an immediate sync/backfill from `SENSOR_API_URL` (protected by `ADMIN_TOKEN` if set). |

## Configuration

Set the upstream sensor API URL as a Cloudflare Worker secret (never exposed by the API):

```bash
npx wrangler secret put SENSOR_API_URL
```

Optional secrets:

```bash
npx wrangler secret put SENSOR_API_KEY         # sent as Authorization: Bearer <key>
npx wrangler secret put SENSOR_JSON_TEMP_PATH  # e.g. current.temperature_2m
npx wrangler secret put SENSOR_JSON_HUM_PATH   # e.g. current.relative_humidity_2m
npx wrangler secret put ADMIN_TOKEN            # protects POST /api/collect
```

## Local Development & Deployment

```bash
npm install
npm test
npm run db:init:local
npm run dev
```

Deploy Worker and inspect remote D1:

```bash
npm run db:init:remote
npm run deploy
npm run db:query:remote
```

## License

Apache License 2.0 — see [LICENSE](LICENSE).
