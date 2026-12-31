# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-31

### Added
- **Mobile-first environmental dashboard** (`public/index.html`, `public/styles.css`, `public/app.js`) served identically at `pnt.kreier.workers.dev` and `kreier.github.io/pnt-env/`:
  - Large temperature (°C) and humidity (%) cards with 1-hour trend badges and 24-hour low/high range bars.
  - Interactive touch/hover SVG history chart with `24h`, `7d`, and `30d` windows and `Temperature`, `Humidity`, and `Both` views.
  - Dark/light theme toggle (respecting `prefers-color-scheme`) and UTC+7 (`Asia/Bangkok`) timestamps.
  - Expanded desktop detail cards showing 24h averages, dew point (Magnus formula), feels-like temperature, sample count, and collector/storage status.
- **Cloudflare D1 storage schema** (`schema.sql`):
  - Stores temperature and humidity at 10-minute intervals (`ts` floored to 600s Unix epoch seconds).
  - Compact integer ×10 encoding (`temp_c10`, `hum_p10`) for 0.1 resolution and minimal storage.
- **Cloudflare Worker API & collector** (`src/worker.js`, `wrangler.jsonc`):
  - CORS-enabled endpoints: `GET /api/health`, `GET /api/latest`, `GET /api/history?range=24h|7d|30d`, and `POST /api/collect`.
  - Smart batch history sync & automatic gap backfill (fetches up to 720h when empty, or `ceil(gap / 3600) + 1` hours with overlap on subsequent syncs) using chunked `DB.batch()` upserts.
  - Cloudflare Service Binding (`SENSOR_SERVICE` → `wifi`) for same-account Worker-to-Worker requests without 404/1042 restrictions.
  - Lightweight stale-check background syncing (`maybeSync`) on `/api/latest` and `/api/history` so the database stays current without consuming a Workers Free cron trigger slot.
  - Configurable `SENSOR_API_URL` secret (currently pointed at HV40 Desk history API) with sample data fallback when D1 is empty.
- **GitHub Pages & `status-api` integration** (`.github/workflows/pages.yml`):
  - Uses `kreier/status-api/.github/workflows/legacy-pages-with-status.yml@main` (`actions/checkout@v7`, `actions/upload-pages-artifact@v5`, `actions/deploy-pages@v5`) with full SHA-256 repository support.
  - Automatically publishes static repository metadata at `/api/v1/status.json`.
- **Unit test suite** (`test/worker.test.js`) covering 10-minute bucketing, integer ×10 scaling, payload/batch parsing, URL building, backfill gap calculation, downsampling, and 24h summaries.
