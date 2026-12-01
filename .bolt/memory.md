# Project memory

## Product intent & audience

- Technical dashboard app with simulation, optimizer, planner, and comparison features.
- Supports saved experiment history backed by a database (Supabase).
- Audience: technical users running and comparing experiments/simulations.

## Brand personality & voice

- Professional, data-oriented, production-grade.
- Favors clarity and utility over decorative flourishes.

## Visual design & UX direction

- Built with Vite + React, Tailwind CSS, Lucide React icons.
- Imports use the `@/` path alias (maps to `src/`).
- No extra UI theme or icon packages beyond template defaults.
- Dashboard-style layout with local feature areas: simulation, optimizer, planner, comparison.
- Deployment Planner UI includes: constraint inputs (traffic rps, monthly budget, latency/capacity/cost weights), a placement results table, a region utilization chart, and a user-to-region latency matrix.
- Design goal: polished and production-worthy, not generic.

## Decisions, constraints & rationale

- Database provider: Supabase. Tables: `experiments`, `strategy_runs`.
- DB persistence optional at startup; missing env/config must not crash the app.
- When Supabase is not connected, app falls back to browser storage; dashboard remains usable and history may be local-only.
- Saved experiment history (Supabase) requires a DB connection; Strategy Comparison creates experiment records.
- Root cause of prior blank screen: DB client initialized with missing browser env values, crashing before React render; fixed via startup fault tolerance.
- Deployment Planner placement algorithm:
  - Splits each user group's traffic across multiple regions; groups are not indivisible blocks.
  - Respects each region's 90% planning headroom; regions not selected stay at 0% only when unsuitable or excluded by budget.
  - Reports unplaceable traffic instead of overloading a single region.
  - Results table shows: user group, assigned region, allocation %, rps, latency, placement score.
  - Utilization chart covers all configured regions.
- Configured regions include: Mumbai, Singapore, Frankfurt, Virginia, Tokyo, São Paulo, London.
- User groups are geographic (e.g., Europe, India, Southeast Asia).
- Verification workflow: tests + type checking + lint + production build.

## Open questions & assumptions

- No established UI pattern for surfacing "database unavailable" status beyond fallback to local storage.
- Simulation, optimizer, and comparison feature workflows/data models still inferred only from feature names and table names.
- Placement score formula weights (latency 1.0, capacity 0.8, cost 0.6) appear configurable; exact scoring math not fully specified.
- Exact Supabase env variable names not confirmed beyond the startup fault-tolerance fix.