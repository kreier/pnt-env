const DEFAULT_REMOTE_API = "https://pnt.kreier.workers.dev";
const DEFAULT_TZ = "Asia/Bangkok";
const REFRESH_INTERVAL_MS = 5 * 60 * 1000;

const state = {
  range: "24h",
  metric: "temp",
  data: null,
  health: null,
  tz: DEFAULT_TZ,
};

function resolveApiBase() {
  const params = new URLSearchParams(window.location.search);
  const override = params.get("api");
  if (override) return override.replace(/\/$/, "");
  if (typeof window.PNT_API_BASE === "string" && window.PNT_API_BASE) {
    return window.PNT_API_BASE.replace(/\/$/, "");
  }
  const host = window.location.hostname;
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host.endsWith(".workers.dev")
  ) {
    return "";
  }
  return DEFAULT_REMOTE_API;
}

const API_BASE = resolveApiBase();

function $(id) {
  return document.getElementById(id);
}

function fmtTemp(val) {
  return Number.isFinite(val) ? val.toFixed(1) : "--.-";
}

function fmtHum(val) {
  return Number.isFinite(val) ? val.toFixed(1) : "--.-";
}

function fmtTime(epochSec, includeDate = false) {
  if (!epochSec) return "";
  const d = new Date(epochSec * 1000);
  if (includeDate) {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: state.tz,
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d);
  }
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: state.tz,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

function fmtRelative(epochSec) {
  const diffMin = Math.round((Date.now() / 1000 - epochSec) / 60);
  if (diffMin <= 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 48) return `${diffH}h ago`;
  return `${Math.round(diffH / 24)}d ago`;
}

/** Magnus formula dew point approximation (Celsius). */
function computeDewPoint(tempC, humPct) {
  if (!Number.isFinite(tempC) || !Number.isFinite(humPct) || humPct <= 0) {
    return NaN;
  }
  const a = 17.27;
  const b = 237.7;
  const alpha = (a * tempC) / (b + tempC) + Math.log(humPct / 100);
  return (b * alpha) / (a - alpha);
}

/** Apparent temperature / heat index approximation for warm humid climates (C). */
function computeFeelsLike(tempC, humPct) {
  if (!Number.isFinite(tempC) || !Number.isFinite(humPct)) return NaN;
  if (tempC < 26 || humPct < 40) return tempC;
  const T = tempC;
  const R = humPct;
  return (
    -8.78469475556 +
    1.61139411 * T +
    2.33854883889 * R -
    0.14611605 * T * R -
    0.012308094 * T * T -
    0.0164248277778 * R * R +
    0.002211732 * T * T * R +
    0.00072546 * T * R * R -
    0.000003582 * T * T * R * R
  );
}

function renderTrend(el, dir, delta, unitSuffix) {
  el.className = "trend";
  if (dir === "up") {
    el.classList.add("trend-up");
    el.textContent = `↗ +${Math.abs(delta).toFixed(1)}${unitSuffix} /1h`;
  } else if (dir === "down") {
    el.classList.add("trend-down");
    el.textContent = `↘ -${Math.abs(delta).toFixed(1)}${unitSuffix} /1h`;
  } else {
    el.textContent = "→ steady";
  }
}

function positionMarker(el, value, min, max) {
  if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max)) {
    el.style.left = "50%";
    return;
  }
  const span = max - min;
  const pct = span > 0 ? ((value - min) / span) * 100 : 50;
  el.style.left = `${Math.max(4, Math.min(96, pct))}%`;
}

function renderBanner(message, isError = false) {
  const banner = $("banner");
  if (!message) {
    banner.className = "banner hidden";
    banner.textContent = "";
    return;
  }
  banner.textContent = message;
  banner.className = isError ? "banner error" : "banner";
}

function renderSummary(data) {
  state.tz = data.timezone || DEFAULT_TZ;
  $("location-name").textContent = data.location || "PNT · THD";
  $("display-tz").textContent =
    state.tz === "Asia/Bangkok" ? "UTC+7 (Asia/Bangkok)" : state.tz;

  const pill = $("status-pill");
  if (data.demo) {
    pill.className = "pill pill-demo";
    pill.textContent = "Sample Data";
    renderBanner(
      data.api_configured
        ? "Waiting for the first live reading from your sensor API. Showing sample data until D1 receives a measurement."
        : "No sensor API endpoint configured yet — displaying realistic sample data. Set SENSOR_API_URL as a Cloudflare Worker secret to start live logging."
    );
  } else {
    pill.className = "pill pill-live";
    pill.textContent = "Live";
    renderBanner("");
  }

  const latest = data.latest;
  const stats = data.stats24h;
  const trend = data.trend;

  $("updated-time").textContent = `${fmtTime(latest.ts)} · ${fmtRelative(
    latest.ts
  )}`;

  $("temp-value").textContent = fmtTemp(latest.temp_c);
  $("hum-value").textContent = fmtHum(latest.hum_pct);

  renderTrend($("temp-trend"), trend.temp_dir, trend.temp_delta_c, "°");
  renderTrend($("hum-trend"), trend.hum_dir, trend.hum_delta_pct, "%");

  $("temp-min").textContent = `${fmtTemp(stats.temp_min_c)}°`;
  $("temp-min-ts").textContent = fmtTime(stats.temp_min_ts);
  $("temp-max").textContent = `${fmtTemp(stats.temp_max_c)}°`;
  $("temp-max-ts").textContent = fmtTime(stats.temp_max_ts);
  positionMarker(
    $("temp-range-marker"),
    latest.temp_c,
    stats.temp_min_c,
    stats.temp_max_c
  );

  $("hum-min").textContent = `${fmtHum(stats.hum_min_pct)}%`;
  $("hum-min-ts").textContent = fmtTime(stats.hum_min_ts);
  $("hum-max").textContent = `${fmtHum(stats.hum_max_pct)}%`;
  $("hum-max-ts").textContent = fmtTime(stats.hum_max_ts);
  positionMarker(
    $("hum-range-marker"),
    latest.hum_pct,
    stats.hum_min_pct,
    stats.hum_max_pct
  );

  // Desktop / secondary details
  $("temp-avg").textContent = `${fmtTemp(stats.temp_avg_c)} °C`;
  $("hum-avg").textContent = `${fmtHum(stats.hum_avg_pct)} %`;
  const dew = computeDewPoint(latest.temp_c, latest.hum_pct);
  const feels = computeFeelsLike(latest.temp_c, latest.hum_pct);
  $("dew-point").textContent = Number.isFinite(dew) ? `${dew.toFixed(1)} °C` : "--.- °C";
  $("feels-like").textContent = Number.isFinite(feels)
    ? `${feels.toFixed(1)} °C`
    : "--.- °C";
  $("sample-count").textContent = `${stats.count} / 144`;
}

function renderHealth(health) {
  if (!health) return;
  $("cfg-api-status").textContent = health.api_configured
    ? "Configured (secret)"
    : "Not set";
  $("cfg-db-status").textContent = health.db_connected
    ? "Cloudflare D1 (connected)"
    : "Unavailable";
  $("cfg-row-count").textContent = String(health.row_count ?? 0);

  const link = $("api-source-link");
  const baseLabel = API_BASE
    ? API_BASE.replace(/^https?:\/\//, "")
    : window.location.host;
  link.href = API_BASE || window.location.origin;
  link.textContent = baseLabel;
}

function buildPath(points, mapX, mapY) {
  if (points.length === 0) return "";
  return points
    .map((p, i) => `${i === 0 ? "M" : "L"}${mapX(p, i).toFixed(1)},${mapY(p).toFixed(1)}`)
    .join(" ");
}

function renderChart() {
  const svg = $("history-chart");
  const axisY = $("chart-axis-y");
  const axisX = $("chart-axis-x");
  const tooltip = $("chart-tooltip");
  const readings = state.data?.readings || [];

  svg.innerHTML = "";
  axisY.innerHTML = "";
  axisX.innerHTML = "";

  if (readings.length < 2) {
    tooltip.textContent = "Not enough readings to plot yet";
    return;
  }

  const W = 640;
  const H = 200;
  const padTop = 10;
  const padBottom = 10;
  const plotH = H - padTop - padBottom;

  const tMinTs = readings[0][0];
  const tMaxTs = readings[readings.length - 1][0];
  const tsSpan = Math.max(1, tMaxTs - tMinTs);
  const mapX = (r) => ((r[0] - tMinTs) / tsSpan) * W;

  const temps = readings.map((r) => r[1] / 10);
  const hums = readings.map((r) => r[2] / 10);

  const tempMinRaw = Math.min(...temps);
  const tempMaxRaw = Math.max(...temps);
  const tempPad = Math.max(0.8, (tempMaxRaw - tempMinRaw) * 0.12);
  const tempMin = Math.floor((tempMinRaw - tempPad) * 2) / 2;
  const tempMax = Math.ceil((tempMaxRaw + tempPad) * 2) / 2;
  const tempSpan = Math.max(1, tempMax - tempMin);
  const mapTempY = (r) => padTop + plotH - ((r[1] / 10 - tempMin) / tempSpan) * plotH;

  const humMinRaw = Math.min(...hums);
  const humMaxRaw = Math.max(...hums);
  const humPad = Math.max(2, (humMaxRaw - humMinRaw) * 0.12);
  const humMin = Math.max(0, Math.floor((humMinRaw - humPad) / 2) * 2);
  const humMax = Math.min(100, Math.ceil((humMaxRaw + humPad) / 2) * 2);
  const humSpan = Math.max(4, humMax - humMin);
  const mapHumY = (r) => padTop + plotH - ((r[2] / 10 - humMin) / humSpan) * plotH;

  const ns = "http://www.w3.org/2000/svg";
  const defs = document.createElementNS(ns, "defs");
  defs.innerHTML = `
    <linearGradient id="tempGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="var(--temp)" stop-opacity="0.28" />
      <stop offset="100%" stop-color="var(--temp)" stop-opacity="0.01" />
    </linearGradient>
    <linearGradient id="humGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="var(--hum)" stop-opacity="0.28" />
      <stop offset="100%" stop-color="var(--hum)" stop-opacity="0.01" />
    </linearGradient>
  `;
  svg.appendChild(defs);

  // Subtle horizontal gridlines
  for (let i = 0; i <= 3; i++) {
    const y = padTop + (plotH / 3) * i;
    const line = document.createElementNS(ns, "line");
    line.setAttribute("x1", "0");
    line.setAttribute("x2", String(W));
    line.setAttribute("y1", y.toFixed(1));
    line.setAttribute("y2", y.toFixed(1));
    line.setAttribute("stroke", "var(--border)");
    line.setAttribute("stroke-width", "1");
    svg.appendChild(line);
  }

  const drawSeries = (mapY, color, gradId, fillArea) => {
    const d = buildPath(readings, mapX, mapY);
    if (fillArea) {
      const area = document.createElementNS(ns, "path");
      area.setAttribute(
        "d",
        `${d} L${W},${padTop + plotH} L0,${padTop + plotH} Z`
      );
      area.setAttribute("fill", `url(#${gradId})`);
      svg.appendChild(area);
    }
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", color);
    path.setAttribute("stroke-width", "2.4");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    path.setAttribute("vector-effect", "non-scaling-stroke");
    svg.appendChild(path);
  };

  if (state.metric === "temp") {
    drawSeries(mapTempY, "var(--temp)", "tempGrad", true);
    axisY.innerHTML = `<span>${tempMax.toFixed(1)}°</span><span>${(
      (tempMax + tempMin) /
      2
    ).toFixed(1)}°</span><span>${tempMin.toFixed(1)}°</span>`;
  } else if (state.metric === "hum") {
    drawSeries(mapHumY, "var(--hum)", "humGrad", true);
    axisY.innerHTML = `<span>${humMax.toFixed(0)}%</span><span>${(
      (humMax + humMin) /
      2
    ).toFixed(0)}%</span><span>${humMin.toFixed(0)}%</span>`;
  } else {
    drawSeries(mapHumY, "var(--hum)", "humGrad", false);
    drawSeries(mapTempY, "var(--temp)", "tempGrad", false);
    axisY.innerHTML = `<span style="color:var(--temp)">${tempMax.toFixed(
      1
    )}°</span><span></span><span style="color:var(--temp)">${tempMin.toFixed(
      1
    )}°</span>`;
  }

  // Crosshair line for touch/hover inspection
  const cursor = document.createElementNS(ns, "line");
  cursor.setAttribute("y1", String(padTop));
  cursor.setAttribute("y2", String(padTop + plotH));
  cursor.setAttribute("stroke", "var(--text-muted)");
  cursor.setAttribute("stroke-width", "1");
  cursor.setAttribute("stroke-dasharray", "3 3");
  cursor.setAttribute("opacity", "0");
  svg.appendChild(cursor);

  const includeDate = state.range !== "24h";
  const midTs = Math.round((tMinTs + tMaxTs) / 2);
  axisX.innerHTML = `<span>${fmtTime(tMinTs, includeDate)}</span><span>${fmtTime(
    midTs,
    includeDate
  )}</span><span>${fmtTime(tMaxTs, includeDate)}</span>`;

  tooltip.textContent = "Touch or hover chart to inspect readings";

  const stage = $("chart-stage");
  const inspectAt = (clientX) => {
    const rect = stage.getBoundingClientRect();
    const relX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const idx = Math.min(
      readings.length - 1,
      Math.max(0, Math.round(relX * (readings.length - 1)))
    );
    const r = readings[idx];
    const x = mapX(r);
    cursor.setAttribute("x1", x.toFixed(1));
    cursor.setAttribute("x2", x.toFixed(1));
    cursor.setAttribute("opacity", "0.75");
    tooltip.textContent = `${fmtTime(r[0], includeDate)} · ${(r[1] / 10).toFixed(
      1
    )}°C · ${(r[2] / 10).toFixed(1)}%`;
  };

  stage.onpointermove = (e) => inspectAt(e.clientX);
  stage.onpointerdown = (e) => inspectAt(e.clientX);
  stage.onpointerleave = () => {
    cursor.setAttribute("opacity", "0");
    tooltip.textContent = "Touch or hover chart to inspect readings";
  };
}

async function loadData(showSpin = false) {
  const btn = $("refresh-btn");
  if (showSpin) btn.classList.add("spinning");

  try {
    const [histRes, healthRes] = await Promise.all([
      fetch(`${API_BASE}/api/history?range=${state.range}`),
      fetch(`${API_BASE}/api/health`).catch(() => null),
    ]);

    if (!histRes.ok) {
      throw new Error(`API returned HTTP ${histRes.status}`);
    }

    state.data = await histRes.json();
    renderSummary(state.data);
    renderChart();

    if (healthRes && healthRes.ok) {
      state.health = await healthRes.json();
      renderHealth(state.health);
    }
  } catch (err) {
    const pill = $("status-pill");
    pill.className = "pill pill-err";
    pill.textContent = "Offline";
    renderBanner(
      `Could not reach the sensor API (${API_BASE || window.location.origin}): ${
        err instanceof Error ? err.message : "Network error"
      }.`,
      true
    );
  } finally {
    if (showSpin) setTimeout(() => btn.classList.remove("spinning"), 250);
  }
}

function initTheme() {
  const saved = localStorage.getItem("pnt-theme");
  if (saved === "dark" || saved === "light") {
    document.documentElement.setAttribute("data-theme", saved);
  }
  $("theme-btn").addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme");
    const prefersDark = window.matchMedia(
      "(prefers-color-scheme: dark)"
    ).matches;
    const next =
      cur === "dark"
        ? "light"
        : cur === "light"
          ? "dark"
          : prefersDark
            ? "light"
            : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("pnt-theme", next);
  });
}

function initControls() {
  $("refresh-btn").addEventListener("click", () => loadData(true));

  document.querySelectorAll(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document
        .querySelectorAll(".seg-btn")
        .forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.range = btn.dataset.range;
      loadData(false);
    });
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document
        .querySelectorAll(".tab-btn")
        .forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.metric = btn.dataset.metric;
      renderChart();
    });
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") loadData(false);
  });
}

initTheme();
initControls();
loadData(false);
setInterval(() => loadData(false), REFRESH_INTERVAL_MS);
