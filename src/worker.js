/**
 * Cloudflare Worker for pnt-env (pnt.kreier.workers.dev)
 *
 * - Scheduled cron (every 10 min) fetches temperature & humidity from a
 *   configurable SENSOR_API_URL secret and stores integer values (x10) in D1.
 * - HTTP API serves latest reading, 24h high/low/trend, and historical series
 *   with CORS enabled so kreier.github.io/pnt-env can consume it directly.
 * - Static dashboard assets in ./public are served via env.ASSETS.
 */

const INTERVAL_SEC = 600; // 10 minutes
const MAX_HISTORY_HOURS = 24 * 30; // 30 days
const MAX_POINTS_RETURNED = 360;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
};

/** Floor a Unix timestamp in seconds to the nearest 10-minute bucket. */
export function bucketTimestamp(epochSec) {
  return Math.floor(epochSec / INTERVAL_SEC) * INTERVAL_SEC;
}

/** Convert a floating-point measurement to an integer scaled by 10. */
export function toDeciInt(value) {
  return Math.round(Number(value) * 10);
}

/** Convert an integer scaled by 10 back to a 1-decimal number. */
export function fromDeciInt(value) {
  return Math.round(Number(value)) / 10;
}

/** Resolve a dot-separated path (supports numeric array indices) on an object. */
export function getByPath(obj, path) {
  if (!obj || !path) return undefined;
  const parts = path.split(".").map((p) => p.trim()).filter(Boolean);
  let cur = obj;
  for (const part of parts) {
    if (cur == null) return undefined;
    cur = cur[part];
  }
  return cur;
}

function toFiniteNumber(val) {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/**
 * Extract temperature (Celsius) and relative humidity (%) from common public
 * weather/sensor API JSON payloads, or from explicit dot-path overrides.
 */
export function parseSensorPayload(payload, tempPath, humPath) {
  if (tempPath || humPath) {
    const t = toFiniteNumber(getByPath(payload, tempPath));
    const h = toFiniteNumber(getByPath(payload, humPath));
    if (t === undefined || h === undefined) {
      throw new Error(
        `Could not extract values using paths temp="${tempPath}", hum="${humPath}"`
      );
    }
    return { tempC: t, humPct: h };
  }

  // Unwrap common container objects / arrays
  const candidates = [
    payload,
    payload?.current,
    payload?.data,
    payload?.reading,
    payload?.sensor,
    payload?.result,
    Array.isArray(payload) ? payload[0] : undefined,
    Array.isArray(payload?.feeds) ? payload.feeds[payload.feeds.length - 1] : undefined,
    payload?.StatusSNS?.AM2301,
    payload?.StatusSNS?.DHT22,
    payload?.StatusSNS?.BME280,
    payload?.StatusSNS?.SHT3X,
  ].filter(Boolean);

  const tempKeys = [
    "temperature_2m",
    "temperature",
    "temp_c",
    "tempC",
    "Temperature",
    "temp",
    "t",
  ];
  const humKeys = [
    "relative_humidity_2m",
    "relative_humidity",
    "humidity",
    "hum_pct",
    "hum",
    "Humidity",
    "rh",
    "h",
  ];

  for (const obj of candidates) {
    if (typeof obj !== "object") continue;
    let tempC;
    let humPct;
    for (const k of tempKeys) {
      const v = toFiniteNumber(obj[k]);
      if (v !== undefined) {
        tempC = v;
        break;
      }
    }
    for (const k of humKeys) {
      const v = toFiniteNumber(obj[k]);
      if (v !== undefined) {
        humPct = v;
        break;
      }
    }
    if (tempC !== undefined && humPct !== undefined) {
      return { tempC, humPct };
    }
  }

  throw new Error(
    "Unable to auto-detect temperature and humidity fields in API response"
  );
}

/** Generate deterministic, realistic tropical (UTC+7) sample data for 24h/7d fallback. */
export function generateDemoRows(hours = 24, nowSec = Math.floor(Date.now() / 1000)) {
  const endTs = bucketTimestamp(nowSec);
  const count = Math.max(2, Math.floor((hours * 3600) / INTERVAL_SEC) + 1);
  const rows = [];

  for (let i = count - 1; i >= 0; i--) {
    const ts = endTs - i * INTERVAL_SEC;
    // Local solar time in UTC+7 (Asia/Bangkok)
    const localHour = ((ts + 7 * 3600) % 86400) / 3600;
    // Warm afternoon peak around 14:30, cool dawn trough around 05:00
    const phase = ((localHour - 14.5) / 24) * 2 * Math.PI;
    const dayWave = Math.cos(phase);
    // Subtle slow multi-day drift
    const multiDay = Math.sin(ts / (36 * 3600)) * 0.8;
    const micro = Math.sin(ts / 2400) * 0.25 + Math.cos(ts / 5100) * 0.15;

    const tempC = 28.4 + 3.6 * dayWave + multiDay + micro;
    const humPct = 71.0 - 15.5 * dayWave - multiDay * 1.4 + Math.cos(ts / 3100) * 0.9;

    rows.push({
      ts,
      temp_c10: Math.max(-500, Math.min(800, toDeciInt(tempC))),
      hum_p10: Math.max(0, Math.min(1000, toDeciInt(humPct))),
      source: "demo",
    });
  }

  return rows;
}

/** Downsample sorted rows evenly while always keeping the first and last entry. */
export function downsampleRows(rows, maxPoints = MAX_POINTS_RETURNED) {
  if (rows.length <= maxPoints) return rows;
  const step = Math.ceil(rows.length / maxPoints);
  const sampled = [];
  for (let i = 0; i < rows.length; i += step) {
    const slice = rows.slice(i, i + step);
    const avgTs = slice[slice.length - 1].ts;
    const avgTemp =
      slice.reduce((sum, r) => sum + r.temp_c10, 0) / slice.length;
    const avgHum =
      slice.reduce((sum, r) => sum + r.hum_p10, 0) / slice.length;
    sampled.push({
      ts: avgTs,
      temp_c10: Math.round(avgTemp),
      hum_p10: Math.round(avgHum),
      source: slice[slice.length - 1].source,
    });
  }
  const last = rows[rows.length - 1];
  if (sampled[sampled.length - 1].ts !== last.ts) {
    sampled.push(last);
  }
  return sampled;
}

/** Compute 24h summary stats and short-term trend from ascending integer rows. */
export function computeSummary(rows) {
  if (!rows || rows.length === 0) return null;

  const latest = rows[rows.length - 1];
  const cutoff24h = latest.ts - 24 * 3600;
  const last24h = rows.filter((r) => r.ts >= cutoff24h);
  const windowRows = last24h.length > 0 ? last24h : rows;

  let minTemp = windowRows[0];
  let maxTemp = windowRows[0];
  let minHum = windowRows[0];
  let maxHum = windowRows[0];
  let sumTemp = 0;
  let sumHum = 0;

  for (const r of windowRows) {
    if (r.temp_c10 < minTemp.temp_c10) minTemp = r;
    if (r.temp_c10 > maxTemp.temp_c10) maxTemp = r;
    if (r.hum_p10 < minHum.hum_p10) minHum = r;
    if (r.hum_p10 > maxHum.hum_p10) maxHum = r;
    sumTemp += r.temp_c10;
    sumHum += r.hum_p10;
  }

  // Compare latest reading against ~1 hour ago (6 buckets of 10 min)
  const targetRefTs = latest.ts - 3600;
  let refRow = rows[0];
  let bestDiff = Math.abs(refRow.ts - targetRefTs);
  for (const r of rows) {
    if (r.ts === latest.ts) continue;
    const diff = Math.abs(r.ts - targetRefTs);
    if (diff < bestDiff) {
      bestDiff = diff;
      refRow = r;
    }
  }

  const hasRef = refRow.ts !== latest.ts;
  const tempDelta10 = hasRef ? latest.temp_c10 - refRow.temp_c10 : 0;
  const humDelta10 = hasRef ? latest.hum_p10 - refRow.hum_p10 : 0;

  return {
    latest: {
      ts: latest.ts,
      temp_c: fromDeciInt(latest.temp_c10),
      hum_pct: fromDeciInt(latest.hum_p10),
      temp_c10: latest.temp_c10,
      hum_p10: latest.hum_p10,
      source: latest.source,
    },
    stats24h: {
      count: windowRows.length,
      temp_min_c: fromDeciInt(minTemp.temp_c10),
      temp_min_ts: minTemp.ts,
      temp_max_c: fromDeciInt(maxTemp.temp_c10),
      temp_max_ts: maxTemp.ts,
      temp_avg_c: Math.round(sumTemp / windowRows.length) / 10,
      hum_min_pct: fromDeciInt(minHum.hum_p10),
      hum_min_ts: minHum.ts,
      hum_max_pct: fromDeciInt(maxHum.hum_p10),
      hum_max_ts: maxHum.ts,
      hum_avg_pct: Math.round(sumHum / windowRows.length) / 10,
    },
    trend: {
      window_sec: hasRef ? latest.ts - refRow.ts : 0,
      temp_delta_c: fromDeciInt(tempDelta10),
      hum_delta_pct: fromDeciInt(humDelta10),
      temp_dir: tempDelta10 >= 2 ? "up" : tempDelta10 <= -2 ? "down" : "flat",
      hum_dir: humDelta10 >= 5 ? "up" : humDelta10 <= -5 ? "down" : "flat",
    },
  };
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

async function fetchRecentRows(env, hours) {
  const safeHours = Math.max(1, Math.min(MAX_HISTORY_HOURS, Math.floor(hours)));
  const nowSec = Math.floor(Date.now() / 1000);
  const sinceTs = bucketTimestamp(nowSec - safeHours * 3600);

  if (env.DB) {
    const result = await env.DB.prepare(
      "SELECT ts, temp_c10, hum_p10, source FROM readings WHERE ts >= ? ORDER BY ts ASC"
    )
      .bind(sinceTs)
      .all();

    if (result.results && result.results.length > 0) {
      return { rows: result.results, demo: false };
    }
  }

  return { rows: generateDemoRows(safeHours, nowSec), demo: true };
}

/**
 * Compute how many hours of history to request from a history-capable sensor API.
 * - Empty DB -> 720h (30 days max supported by OpenAPI spec)
 * - Existing DB -> gap since latestTs + 1h overlap, clamped to [2, 720]
 */
export function computeBackfillHours(latestTs, nowSec = Math.floor(Date.now() / 1000)) {
  if (!Number.isFinite(latestTs) || latestTs <= 0) return MAX_HISTORY_HOURS;
  const gapSec = Math.max(0, nowSec - latestTs);
  const hours = Math.ceil(gapSec / 3600) + 1;
  return Math.max(2, Math.min(MAX_HISTORY_HOURS, hours));
}

/**
 * Parse a history API response (e.g. { readings: [{ timestamp, temp_c, humidity }] })
 * into normalized 10-minute integer rows. Returns null if payload is not a batch.
 */
export function parseSensorBatch(payload, tempPath, humPath) {
  if (!Array.isArray(payload?.readings)) return null;
  const byTs = new Map();

  for (const item of payload.readings) {
    if (!item || typeof item !== "object") continue;
    const rawTs =
      toFiniteNumber(item.timestamp) ??
      toFiniteNumber(item.ts) ??
      (typeof item.iso === "string" ? Math.floor(Date.parse(item.iso) / 1000) : undefined);
    if (!Number.isFinite(rawTs) || rawTs <= 0) continue;

    let parsed;
    try {
      parsed = parseSensorPayload(item, tempPath, humPath);
    } catch {
      continue;
    }

    if (parsed.tempC < -60 || parsed.tempC > 90) continue;
    if (parsed.humPct < 0 || parsed.humPct > 100) continue;

    const ts = bucketTimestamp(rawTs);
    byTs.set(ts, {
      ts,
      temp_c10: toDeciInt(parsed.tempC),
      hum_p10: toDeciInt(parsed.humPct),
    });
  }

  return Array.from(byTs.values()).sort((a, b) => a.ts - b.ts);
}

/**
 * Build the request URL for fetching history from a configured sensor API URL.
 * If the URL looks like a history endpoint (not ending in /latest), attaches ?hours=N.
 */
export function buildFetchUrl(baseUrl, hours) {
  const url = new URL(baseUrl);
  const isLatest = /\/latest\/?$/i.test(url.pathname);
  if (!isLatest && Number.isFinite(hours) && hours > 0) {
    url.searchParams.delete("days");
    url.searchParams.set("hours", String(Math.max(1, Math.min(MAX_HISTORY_HOURS, Math.floor(hours)))));
  }
  return url.toString();
}

/**
 * Fetch current or historical sensor readings from env.SENSOR_API_URL and
 * upsert into D1 at 10-minute buckets. Automatically backfills missing gaps.
 */
export async function collectAndStore(
  env,
  nowSec = Math.floor(Date.now() / 1000),
  overrideHours = undefined
) {
  if (!env.SENSOR_API_URL) {
    return {
      ok: false,
      skipped: true,
      reason: "SENSOR_API_URL secret is not configured",
    };
  }

  let latestTs = null;
  if (env.DB) {
    const row = await env.DB.prepare("SELECT MAX(ts) AS latest_ts FROM readings").first();
    latestTs = row?.latest_ts ?? null;
  }

  const hoursToFetch =
    Number.isFinite(overrideHours) && overrideHours > 0
      ? Math.max(1, Math.min(MAX_HISTORY_HOURS, Math.floor(overrideHours)))
      : computeBackfillHours(latestTs, nowSec);

  const targetUrl = buildFetchUrl(env.SENSOR_API_URL, hoursToFetch);
  const headers = { Accept: "application/json" };
  if (env.SENSOR_API_KEY) {
    headers.Authorization = `Bearer ${env.SENSOR_API_KEY}`;
  }

  const useServiceBinding =
    env.SENSOR_SERVICE &&
    new URL(targetUrl).hostname === "wifi.kreier.workers.dev";
  const res = useServiceBinding
    ? await env.SENSOR_SERVICE.fetch(targetUrl, { headers })
    : await fetch(targetUrl, { headers });
  if (!res.ok) {
    throw new Error(`Upstream API returned HTTP ${res.status}`);
  }

  const payload = await res.json();
  const upsertSql = `INSERT INTO readings (ts, temp_c10, hum_p10, source)
     VALUES (?, ?, ?, 'api')
     ON CONFLICT(ts) DO UPDATE SET
       temp_c10 = excluded.temp_c10,
       hum_p10  = excluded.hum_p10,
       source   = 'api'`;

  const batchRows = parseSensorBatch(
    payload,
    env.SENSOR_JSON_TEMP_PATH,
    env.SENSOR_JSON_HUM_PATH
  );

  if (batchRows) {
    const CHUNK = 100;
    for (let i = 0; i < batchRows.length; i += CHUNK) {
      const slice = batchRows.slice(i, i + CHUNK);
      const stmts = slice.map((r) =>
        env.DB.prepare(upsertSql).bind(r.ts, r.temp_c10, r.hum_p10)
      );
      await env.DB.batch(stmts);
    }

    const last = batchRows[batchRows.length - 1] || null;
    return {
      ok: true,
      mode: "batch",
      hours_requested: hoursToFetch,
      stored_count: batchRows.length,
      latest_ts: last?.ts ?? null,
      temp_c: last ? fromDeciInt(last.temp_c10) : null,
      hum_pct: last ? fromDeciInt(last.hum_p10) : null,
    };
  }

  const { tempC, humPct } = parseSensorPayload(
    payload,
    env.SENSOR_JSON_TEMP_PATH,
    env.SENSOR_JSON_HUM_PATH
  );

  if (tempC < -60 || tempC > 90) {
    throw new Error(`Temperature out of range: ${tempC} C`);
  }
  if (humPct < 0 || humPct > 100) {
    throw new Error(`Humidity out of range: ${humPct} %`);
  }

  const ts = bucketTimestamp(nowSec);
  const temp_c10 = toDeciInt(tempC);
  const hum_p10 = toDeciInt(humPct);

  await env.DB.prepare(upsertSql).bind(ts, temp_c10, hum_p10).run();

  return {
    ok: true,
    mode: "single",
    ts,
    temp_c: fromDeciInt(temp_c10),
    hum_pct: fromDeciInt(hum_p10),
    temp_c10,
    hum_p10,
  };
}

async function maybeSync(env, nowSec = Math.floor(Date.now() / 1000)) {
  if (!env.SENSOR_API_URL || !env.DB) return null;
  const row = await env.DB.prepare("SELECT MAX(ts) AS latest_ts FROM readings").first();
  const latestTs = row?.latest_ts ?? null;
  const bucketNow = bucketTimestamp(nowSec);
  // Already have the current 10-minute bucket (or newer)
  if (latestTs !== null && latestTs >= bucketNow) {
    return { skipped: true, reason: "up-to-date" };
  }
  return collectAndStore(env, nowSec);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    try {
      if (pathname === "/api/health" && request.method === "GET") {
        let dbRows = 0;
        let latestTs = null;
        let dbOk = false;

        if (env.DB) {
          const row = await env.DB.prepare(
            "SELECT COUNT(*) AS count, MAX(ts) AS latest_ts FROM readings"
          ).first();
          dbOk = true;
          dbRows = row?.count ?? 0;
          latestTs = row?.latest_ts ?? null;
        }

        return jsonResponse({
          status: "ok",
          location: env.LOCATION_NAME || "PNT · THD",
          timezone: env.DISPLAY_TZ || "Asia/Bangkok",
          unit: env.DEFAULT_UNIT || "C",
          interval_sec: INTERVAL_SEC,
          api_configured: Boolean(env.SENSOR_API_URL),
          db_connected: dbOk,
          row_count: dbRows,
          latest_ts: latestTs,
        });
      }

      if (pathname === "/api/latest" && request.method === "GET") {
        let { rows, demo } = await fetchRecentRows(env, 24);
        if (demo && env.SENSOR_API_URL) {
          await maybeSync(env).catch(() => {});
          ({ rows, demo } = await fetchRecentRows(env, 24));
        } else if (ctx?.waitUntil && env.SENSOR_API_URL) {
          ctx.waitUntil(maybeSync(env).catch((err) => console.error("Background sync failed:", err)));
        }
        const summary = computeSummary(rows);
        return jsonResponse(
          {
            location: env.LOCATION_NAME || "PNT · THD",
            timezone: env.DISPLAY_TZ || "Asia/Bangkok",
            unit: env.DEFAULT_UNIT || "C",
            interval_sec: INTERVAL_SEC,
            demo,
            api_configured: Boolean(env.SENSOR_API_URL),
            ...summary,
          },
          200,
          { "Cache-Control": "public, max-age=60" }
        );
      }

      if (pathname === "/api/history" && request.method === "GET") {
        const hoursParam = url.searchParams.get("hours");
        const rangeParam = url.searchParams.get("range");
        let hours = 24;
        if (rangeParam === "7d") hours = 168;
        else if (rangeParam === "30d") hours = 720;
        else if (hoursParam) {
          const parsed = Number(hoursParam);
          if (Number.isFinite(parsed) && parsed > 0) hours = parsed;
        }
        hours = Math.max(1, Math.min(MAX_HISTORY_HOURS, Math.floor(hours)));

        let { rows, demo } = await fetchRecentRows(env, hours);
        if (demo && env.SENSOR_API_URL) {
          await maybeSync(env).catch(() => {});
          ({ rows, demo } = await fetchRecentRows(env, hours));
        } else if (ctx?.waitUntil && env.SENSOR_API_URL) {
          ctx.waitUntil(maybeSync(env).catch((err) => console.error("Background sync failed:", err)));
        }
        const summary = computeSummary(rows);
        const sampled = downsampleRows(rows, MAX_POINTS_RETURNED);

        return jsonResponse(
          {
            location: env.LOCATION_NAME || "PNT · THD",
            timezone: env.DISPLAY_TZ || "Asia/Bangkok",
            unit: env.DEFAULT_UNIT || "C",
            interval_sec: INTERVAL_SEC,
            hours,
            demo,
            api_configured: Boolean(env.SENSOR_API_URL),
            ...summary,
            readings: sampled.map((r) => [r.ts, r.temp_c10, r.hum_p10]),
          },
          200,
          { "Cache-Control": "public, max-age=60" }
        );
      }

      if (pathname === "/api/collect" && request.method === "POST") {
        if (env.ADMIN_TOKEN) {
          const auth = request.headers.get("Authorization") || "";
          if (auth !== `Bearer ${env.ADMIN_TOKEN}`) {
            return jsonResponse({ error: "Unauthorized" }, 401);
          }
        }
        const hoursParam = url.searchParams.get("hours");
        const overrideHours = hoursParam ? Number(hoursParam) : undefined;
        const result = await collectAndStore(
          env,
          Math.floor(Date.now() / 1000),
          overrideHours
        );
        return jsonResponse(result, result.ok ? 200 : 400);
      }

      if (pathname.startsWith("/api/")) {
        return jsonResponse({ error: "Not found" }, 404);
      }
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : "Internal error" },
        500
      );
    }

    // Serve static frontend assets
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("Not found", { status: 404 });
  },

  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      collectAndStore(env).catch((err) => {
        console.error("Scheduled collection failed:", err);
      })
    );
  },
};
