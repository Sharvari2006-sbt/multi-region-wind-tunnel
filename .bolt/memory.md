# Project memory

## Product intent & audience

- Technical dashboard app with simulation, optimizer, planner, and comparison features.
- Supports saved experiment history backed by a database.
- Audience: technical users running and comparing experiments/simulations.

## Brand personality & voice

- Professional, data-oriented, production-grade.
- Favors clarity and utility over decorative flourishes.

## Visual design & UX direction

- Built with Vite + React, Tailwind CSS, Lucide React icons.
- Imports use the `@/` path alias (maps to `src/`).
- No extra UI theme or icon packages beyond the template defaults.
- Dashboard-style layout; local feature areas include simulation, optimizer, planner, comparison.
- Design goal: polished and production-worthy, not generic.

## Decisions, constraints & rationale

- Database persistence must be optional at startup; missing env/config should not crash the app.
- Dashboard remains usable when database settings are unavailable; history simply stays empty.
- Local-only features (simulation, optimizer, planner, comparison) work without a database connection.
- Saved experiment history requires the database connection to be present.
- Root cause of prior blank screen: database client initialized with missing browser env values, crashing before React render. Fixed via startup fault tolerance.
- Project builds and typechecks successfully after the fix.

## Open questions & assumptions

- Specific database provider and required env variable names are not yet confirmed.
- No established UI pattern for surfacing "database unavailable" status to users beyond empty history.
- Feature-specific workflows and data models for simulation/optimizer/planner/comparison still inferred only from feature names.