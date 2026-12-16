-- SpeedNet Rupsha Billing Portal — Neon PostgreSQL Live Telemetry & Webhook Schema
-- Run manually in Neon SQL Editor OR let server/neonPostgres.ts auto-create these tables on first sync.

CREATE TABLE IF NOT EXISTS speednet_live_kv (
  key TEXT PRIMARY KEY,
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS speednet_network_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',
  customer_id TEXT,
  customer_name TEXT NOT NULL DEFAULT '',
  pppoe_username TEXT,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_speednet_network_events_created_at
  ON speednet_network_events (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_speednet_network_events_pppoe
  ON speednet_network_events (pppoe_username, created_at DESC);
