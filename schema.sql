-- Cloudflare D1 schema for pnt-env
-- Stores temperature and humidity readings at 10-minute intervals.
-- Values are stored as integers multiplied by 10 for 1-decimal resolution
-- to minimize storage while preserving precision for historical analysis.
--   temp_c10: temperature in Celsius * 10   (e.g. 243 = 24.3 C)
--   hum_p10:  relative humidity % * 10      (e.g. 652 = 65.2 %)
--   ts:       Unix epoch seconds floored to 600-second (10-min) intervals

CREATE TABLE IF NOT EXISTS readings (
  ts       INTEGER PRIMARY KEY,
  temp_c10 INTEGER NOT NULL,
  hum_p10  INTEGER NOT NULL,
  source   TEXT    NOT NULL DEFAULT 'api'
);

CREATE INDEX IF NOT EXISTS idx_readings_source_ts ON readings (source, ts);
