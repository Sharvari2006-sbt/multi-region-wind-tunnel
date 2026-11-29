/*
# Create experiment persistence tables (single-tenant, no auth)

1. New Tables
- `experiments` — one row per simulation run persisted for analytics:
  - `id` (uuid, primary key, auto-generated)
  - `created_at` (timestamptz, default now)
  - `scenario` (jsonb) — the exact input conditions: region configs, traffic mix, failure type/target, strategy, traffic volume
  - `result` (jsonb) — measured outcome: failed requests, latency stats, per-region utilization, cost, recovery time, allocations, timeseries
  - `strategy` (text) — 'fixed' | 'round_robin' | 'intelligent'
  - `failure_type` (text) — e.g. 'region_failure', 'server_failure', 'network_failure', 'traffic_spike', 'latency_degradation'
  - `failed_region` (text)
  - `total_requests` (integer)
  - `failed_requests` (integer)
  - `avg_latency` (real, ms)
  - `recovery_time` (real, seconds)
  - `additional_cost` (real, USD/hour)
2. `strategy_runs` — rows for each strategy arm of a multi-strategy comparison run, so
   comparison charts read from persisted identical-scenario data:
  - `id` (uuid, primary key)
  - `experiment_group_id` (uuid, not null) — links arms of one comparison run together
  - `strategy` (text)
  - `result` (jsonb)
  - `created_at` (timestamptz)
3. Security
- Enable RLS on both tables.
- Grant SELECT/INSERT/DELETE to anon + authenticated (no sign-in exists; the app is
  intentionally shared single-tenant lab tooling, so `USING (true)` policies are correct).
*/
CREATE TABLE IF NOT EXISTS experiments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  scenario jsonb NOT NULL,
  result jsonb NOT NULL,
  strategy text NOT NULL,
  failure_type text NOT NULL,
  failed_region text NOT NULL DEFAULT '',
  total_requests integer NOT NULL DEFAULT 0,
  failed_requests integer NOT NULL DEFAULT 0,
  avg_latency real NOT NULL DEFAULT 0,
  recovery_time real NOT NULL DEFAULT 0,
  additional_cost real NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS strategy_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_group_id uuid NOT NULL,
  strategy text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_experiments_created_at ON experiments (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_strategy_runs_group ON strategy_runs (experiment_group_id);

ALTER TABLE experiments ENABLE ROW LEVEL SECURITY;
ALTER TABLE strategy_runs ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, DELETE ON experiments TO anon, authenticated;
GRANT SELECT, INSERT ON strategy_runs TO anon, authenticated;

DROP POLICY IF EXISTS "experiments_select" ON experiments;
CREATE POLICY "experiments_select" ON experiments FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "experiments_insert" ON experiments;
CREATE POLICY "experiments_insert" ON experiments FOR INSERT TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "experiments_delete" ON experiments;
CREATE POLICY "experiments_delete" ON experiments FOR DELETE TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "strategy_runs_select" ON strategy_runs;
CREATE POLICY "strategy_runs_select" ON strategy_runs FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "strategy_runs_insert" ON strategy_runs;
CREATE POLICY "strategy_runs_insert" ON strategy_runs FOR INSERT TO anon, authenticated WITH CHECK (true);
