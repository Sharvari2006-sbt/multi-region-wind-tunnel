# Multi-Region Wind Tunnel

A Cloud Computing Engineering Lab platform for evaluating capacity-aware and
user-impact-aware traffic redistribution across multiple cloud regions under
failure scenarios. It simulates region failures, runs a constrained
optimization algorithm for failover allocation, compares three failover
strategies under identical conditions, and persists experiment results for
analysis.

## What it does

The platform answers the research question: **can capacity-aware and
user-impact-aware traffic redistribution reduce latency violations, request
failures and recovery costs compared with conventional fixed failover?**

Every experiment reruns the same failure scenario under three strategies and
persists the outcome, so the hypothesis can be tested rather than assumed.

## Features

- **Overview dashboard** — region topology, live request distribution, latency
  trends, utilization, recent incidents.
- **Region management** — add and configure cloud regions (capacity, servers,
  cost, per-group latency).
- **Deployment planner** — score candidate regions on latency, capacity and
  cost; place user groups within capacity headroom.
- **Failure simulator** — inject region failures, server failures, network
  disruptions, traffic spikes and latency degradation; watch live traffic
  redistribution and recovery.
- **Failover optimizer** — run the capacity-aware intelligent allocation
  algorithm with full transparency: objective function, solver convergence,
  per-region rationale, rejected traffic.
- **Strategy comparison** — run Fixed, Round-Robin and Intelligent failover
  under identical inputs; compare failed requests, latency, recovery time,
  utilization and cost.
- **Analytics & reports** — persisted experiment history with charts and CSV
  export.
- **Settings** — engine parameters (health-check interval, failover delay,
  overload threshold, critical reservation) and user-group priority policy.

## Technology stack

- **Frontend:** React + TypeScript + Vite, Tailwind CSS, Recharts, Lucide icons
- **State:** Zustand
- **Backend:** Supabase (Postgres) for experiment persistence
- **Testing:** Vitest

## Architecture

```
src/
  simulation/
    optimizer.ts      Constrained optimization algorithm (independently testable)
    engine.ts         Time-step simulation engine
    strategies.ts     Fixed and Round-Robin failover strategies
    comparison.ts     Runs all three strategies on the same scenario
    planner.ts        Deployment placement algorithm
    config.ts         Sample regions, user groups, simulation config
    types.ts          Shared TypeScript types
    __tests__/        Vitest test suites
  pages/              Dashboard pages (one per nav section)
  components/         AppShell, RegionTopology, shared UI components
  store.ts            Zustand global state, live simulation clock
  lib/supabase.ts     Supabase client
supabase/
  migrations/         Database schema (experiments + strategy_runs tables)
```

### Simulation engine

The engine (`simulation/engine.ts`) advances the world in fixed time-step
increments. Each step it:

1. Generates demand per user group (with noise and spike scenarios).
2. Detects failures lazily via health-check interval + failover delay.
3. Asks the selected strategy for a reallocation of displaced demand.
4. Applies hard capacity limits (rejects or queues overflow).
5. Accumulates metrics: latency, SLO violations, failures, cost.

### Optimization algorithm

The core research contribution is the **Capacity-Aware and User-Impact-Aware
Traffic Redistribution Algorithm** (`simulation/optimizer.ts`).

**Problem formulation:**

- Decision variables: `x[g][r] >= 0`, the fraction of group g's displaced
  demand routed to region r, with `sum_r x[g][r] <= 1`.
- Objective (minimised):

```
J(x) = w_lat · Σ_g p_g Σ_r x[g][r]·L(g,r)/SLO_g
     + w_ovl · Σ_r ((load_r − cap_r)/cap_r)²   [if load > cap]
     + w_fai · rejectedDemand / totalDemand
     + w_cst · overflowCost(x)

subject to:
  Σ_r x[g][r] ≤ 1            (rows may be short — excess is rejected)
  Σ_g d_g·x[g][r] ≤ cap_r    (hard capacity, never violated)
```

**Solver:** projected gradient descent with backtracking line search. After
each gradient step the allocation is projected onto the per-group simplex, then
a water-filling capacity correction pushes excess volume off saturated regions
onto next-best regions with room. Demand that cannot be placed anywhere is
recorded as rejected/unserved traffic — never allocated past a region's
capacity.

**Hard capacity guarantee:** the final returned allocation always satisfies
every capacity constraint. A greedy fill step places remaining demand into
spare capacity before rejecting, and a final `enforceCapacity` pass plus
row-sum clamp guarantees feasibility regardless of floating-point drift.

### Database

Supabase stores two tables (see
`supabase/migrations/20261129062935_create_experiments_tables.sql`):

- `experiments` — one row per simulation arm, with scenario JSON, result JSON,
  and summary columns (strategy, failure type, failed region, totals).
- `strategy_runs` — links the three arms of a comparison run together via
  `experiment_group_id`.

Both tables have RLS enabled with public read/insert policies (the app is a
shared single-tenant lab tool with no sign-in).

## Setup

```bash
npm install
npm run dev        # start the dev server
npm run build      # production build
npm run typecheck  # TypeScript type checking
npx vitest run     # run all tests
```

Supabase environment variables (`VITE_SUPABASE_URL`,
`VITE_SUPABASE_ANON_KEY`) are pre-configured in the hosted environment.

## Running experiments

1. Open the **Failure Simulator** page, choose a failure type and target
   region, then start the simulation to see live traffic redistribution.
2. Open the **Strategy Comparison** page and run the comparison — this executes
   all three strategies on the same scenario and persists results to the
   database.
3. Open **Analytics & Reports** to view persisted experiment history, charts,
   and export a CSV report.
4. Use the **Failover Optimizer** page to inspect the intelligent algorithm's
   allocation decisions, solver convergence, and per-region rationale.

## Tests

The test suite (`src/simulation/__tests__/`) verifies:

- **Optimizer capacity constraints** (10 tests): single backup, multiple
  backups, overloaded backup, all backups at capacity, demand exceeding total
  capacity, region failure redistribution, multiple groups competing, the
  original Frankfurt 2500-capacity bug, zero-capacity regions, and feasible
  demand placement. Every test asserts: no region exceeds capacity, no
  negative allocations, no row exceeds 1, and placed + rejected = total demand.
- **Simulation correctness** (4 tests): region failure changes health and
  traffic distribution, the three strategies produce different results,
  optimizer respects hard capacity constraints within the full engine, and
  metrics are consistent.
