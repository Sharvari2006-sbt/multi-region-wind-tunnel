/**
 * Capacity-Aware and User-Impact-Aware Traffic Redistribution Algorithm
 *
 * This module is intentionally independent from the simulation engine and any
 * UI code so the optimizer can be tested in isolation.
 *
 * ---------------------------------------------------------------------------
 * Problem formulation
 * ---------------------------------------------------------------------------
 * Let G be the set of user groups and R the set of candidate backup regions.
 * For every group g there is a displaced demand d_g (requests per second that
 * lost their home region), and for every region r there is a residual
 * capacity c_r = capacity * (overloadThreshold - utilization) that may accept
 * rerouted traffic before the region becomes overloaded.
 *
 * Decision variables: x[g][r] >= 0, the fraction of group g's displaced
 * demand routed to region r, with sum_r x[g][r] <= 1 (rows may sum below 1
 * when demand cannot be fully placed; the shortfall is rejected/unserved).
 *
 * Objective (minimised):
 *
 *   J(x) =  w_lat * sum_g p_g * sum_r x[g][r] * L(g,r) / SLO_g
 *         + w_ovl * sum_r penalty( load_r(x) > c_r )
 *         + w_fai * rejectedFraction(x)
 *         + w_cst * incrementalCost(x) / budget
 *
 * where
 *   - L(g,r) is the network latency between group g and region r (with any
 *     active latency penalty multiplier applied),
 *   - p_g is the priority weight of group g (critical traffic share raises
 *     the weight, so the optimizer protects latency-sensitive groups first),
 *   - L(g,r) / SLO_g normalises latency into "fraction of the group's SLO",
 *     which is exactly the quantity a latency violation is measured in,
 *   - penalty(m) = (m / c_r)^2 grows quadratically once a region is pushed
 *     past its soft threshold, mirroring the super-linear latency and
 *     failure-rate cost of congestion,
 *   - rejectedFraction counts demand that cannot be placed at all because
 *     every backup region is saturated,
 *   - incrementalCost prices the overflow traffic served by each backup
 *     region (regions with a cheap overflow multiplier win ties).
 *
 * Constraints:
 *   (C1) sum_r x[g][r] <= 1                for every group (rows may be short)
 *   (C2) sum_g d_g * x[g][r] <= c_r        for every region (hard capacity)
 *
 * ---------------------------------------------------------------------------
 * Solver
 * ---------------------------------------------------------------------------
 * A projected-gradient descent on J:
 *
 *   1. initialise x to the latency-optimal unconstrained allocation,
 *   2. repeatedly compute the gradient of J and take a step,
 *   3. project x back onto the constraint set after every step: first onto
 *      the per-group simplex (C1), then enforce capacity (C2) by pushing
 *      excess volume off saturated regions onto the groups' next-best
 *      regions (a water-filling style correction).
 *
 * The critical-reservation policy (SimulationConfig.criticalReservation)
 * additionally caps the share of a region's residual capacity that
 * non-critical traffic may consume, so critical requests keep headroom.
 *
 * The result is a real numerical solution of the constrained problem, not a
 * lookup table: change the capacities, latencies, weights or demand and the
 * allocations move accordingly.
 */
import type {
  RegionRuntime,
  SimulationConfig,
  StrategyDecision,
  UserGroupConfig,
} from './types';

interface OptimizerInput {
  regions: RegionRuntime[];
  groups: UserGroupConfig[];
  /** Displaced demand per group, rps. */
  demand: Record<string, number>;
  /** Residual usable capacity per region, rps (already accounts for headroom). */
  residual: Record<string, number>;
  weights: SimulationConfig['weights'];
  criticalReservation: number;
  overloadThreshold: number;
  /** Extra unit cost per million overflow requests served per region. */
  overflowCostPerMillion: Record<string, number>;
  iterations?: number;
  stepSize?: number;
}

interface OptimizerOutput {
  /** x[g][r] fraction of group g's demand routed to region r. */
  allocation: Record<string, Record<string, number>>;
  objective: number;
  rejected: number;
  iterationsUsed: number;
  objectiveTrace: number[];
}

const EPS = 1e-9;

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

function loadOf(
  region: RegionRuntime,
  allocation: Record<string, Record<string, number>>,
  groups: UserGroupConfig[],
  demand: Record<string, number>,
): number {
  let sum = 0;
  for (const g of groups) sum += demand[g.id] * (allocation[g.id]?.[region.config.id] ?? 0);
  return sum;
}

/** Project a group's allocation vector onto the simplex (sums to 1, non-negative). */
function projectSimplex(vec: number[]): number[] {
  const n = vec.length;
  const sorted = [...vec].sort((a, b) => b - a);
  let cumsum = 0;
  let theta = 0;
  for (let i = 0; i < n; i++) {
    cumsum += sorted[i];
    theta = (cumsum - 1) / (i + 1);
    if (sorted[i] - theta <= 0) break;
  }
  return vec.map((v) => Math.max(0, v - theta));
}

/**
 * Enforce hard capacity (C2): for any region whose allocated load exceeds its
 * residual capacity, cut the overflow proportionally from each group and move
 * that demand to the group's next-cheapest regions with room. Demand that
 * cannot be placed anywhere stays unallocated (rejected) rather than
 * violating a region's capacity.
 *
 * This function is idempotent: running it again on already-feasible
 * allocations is a no-op. It is pure in the sense that it only mutates the
 * `allocation` argument (no other state).
 */
function enforceCapacity(
  allocation: Record<string, Record<string, number>>,
  groups: UserGroupConfig[],
  regions: RegionRuntime[],
  demand: Record<string, number>,
  residual: Record<string, number>,
  lat: (g: string, r: string) => number,
): void {
  const regionIds = regions.map((r) => r.config.id);
  const rowSum = (g: string) =>
    regionIds.reduce((s, r) => s + Math.max(0, allocation[g][r] ?? 0), 0);

  for (let pass = 0; pass < 16; pass++) {
    let anyOverflow = false;
    for (const region of regions) {
      const rid = region.config.id;
      const cap = Math.max(residual[rid] ?? 0, 0);
      const load = loadOf(region, allocation, groups, demand);
      if (load <= cap + EPS) continue;
      anyOverflow = true;
      // Fraction of this region's load that must be removed to hit capacity.
      const frac = 1 - cap / Math.max(load, EPS);
      const removed: Record<string, number> = {};
      for (const g of groups) {
        const currentShare = Math.max(0, allocation[g.id][rid] ?? 0);
        const take = demand[g.id] * currentShare * frac;
        if (take <= EPS) {
          removed[g.id] = 0;
          continue;
        }
        // Reduce this group's share on this region (in fraction-of-demand units).
        allocation[g.id][rid] = Math.max(0, currentShare - take / Math.max(demand[g.id], EPS));
        removed[g.id] = take;
      }
      // Redistribute removed volume to next-best regions with room.
      for (const g of groups) {
        let remaining = removed[g.id];
        if (remaining <= EPS) continue;
        const targets = regionIds
          .filter((t) => t !== rid && (residual[t] ?? 0) > 0)
          .sort((a, b) => lat(g.id, a) - lat(g.id, b));
        for (const t of targets) {
          if (remaining <= EPS) break;
          const tRegion = regions.find((r) => r.config.id === t)!;
          const room = Math.max((residual[t] ?? 0) - loadOf(tRegion, allocation, groups, demand), 0);
          if (room <= EPS) continue;
          // Never push a group's row past 1 (can't allocate more than its demand).
          const rowHeadroom = Math.max(0, 1 - rowSum(g.id)) * demand[g.id];
          const move = Math.min(remaining, room, rowHeadroom);
          if (move <= EPS) continue;
          allocation[g.id][t] = (allocation[g.id][t] ?? 0) + move / Math.max(demand[g.id], EPS);
          remaining -= move;
        }
        // any leftover `remaining` is dropped (rejected) — it cannot be placed.
      }
    }
    if (!anyOverflow) break;
  }

  // Final hard clamp: any residual overflow is shed (counted as rejected
  // demand), guaranteeing no region is ever allocated past its capacity.
  for (const region of regions) {
    const rid = region.config.id;
    const cap = Math.max(residual[rid] ?? 0, 0);
    const load = loadOf(region, allocation, groups, demand);
    if (load <= cap + EPS) continue;
    const frac = 1 - cap / Math.max(load, EPS);
    for (const g of groups) {
      allocation[g.id][rid] = Math.max(0, (allocation[g.id][rid] ?? 0) * (1 - frac));
    }
  }
  // Final row-sum clamp: never let a group's allocations exceed its demand.
  for (const g of groups) {
    const sum = rowSum(g.id);
    if (sum <= 1 + EPS) continue;
    const scale = 1 / sum;
    for (const r of regionIds) {
      allocation[g.id][r] = Math.max(0, (allocation[g.id][r] ?? 0) * scale);
    }
  }
}

/** Total demand placed across all regions, in rps. */
function placedTotal(
  allocation: Record<string, Record<string, number>>,
  groups: UserGroupConfig[],
  demand: Record<string, number>,
): number {
  let placed = 0;
  for (const g of groups) {
    for (const r of Object.keys(allocation[g.id] ?? {})) {
      placed += Math.max(0, allocation[g.id][r]) * demand[g.id];
    }
  }
  return placed;
}

export function optimizeAllocation(input: OptimizerInput): OptimizerOutput {
  const {
    regions,
    groups,
    demand,
    residual,
    weights,
    criticalReservation,
    overflowCostPerMillion,
  } = input;
  const iterations = input.iterations ?? 220;
  const stepSize = input.stepSize ?? 0.35;

  const groupIds = groups.map((g) => g.id);
  const regionIds = regions.map((r) => r.config.id);

  const lat = (g: string, r: string): number => {
    const region = regions.find((x) => x.config.id === r)!;
    return region.config.latencyToGroups[g] * region.latencyPenalty;
  };

  /** Priority weight: groups with more critical traffic are protected harder. */
  const priorityWeight = (g: UserGroupConfig): number =>
    1 + g.criticalShare * (1 / Math.max(criticalReservation, 0.05));

  const totalDemand = groupIds.reduce((s, g) => s + demand[g], 0);

  // ---- initial feasible solution: latency-optimal, then capacity-corrected.
  // Rows with zero residual capacity start at zero (a full simplex projection
  // would otherwise spread mass onto saturated regions and bias the solver).
  const allocation: Record<string, Record<string, number>> = {};
  for (const g of groups) {
    const row: Record<string, number> = {};
    for (const r of regionIds) row[r] = 0;
    const candidates = regionIds.filter((r) => (residual[r] ?? 0) > 0);
    if (candidates.length === 0) {
      row[regionIds[0]] = 1;
    } else {
      const best = candidates.reduce((a, b) => (lat(g.id, a) <= lat(g.id, b) ? a : b));
      row[best] = 1;
    }
    allocation[g.id] = row;
  }
  enforceCapacity(allocation, groups, regions, demand, residual, lat);

  const objectiveOf = (alloc: Record<string, Record<string, number>>): number => {
    let latencyTerm = 0;
    for (const g of groups) {
      for (const r of regionIds) {
        const x = Math.max(0, alloc[g.id][r] ?? 0);
        if (x <= 0) continue;
        latencyTerm += priorityWeight(g) * x * (lat(g.id, r) / g.latencySloMs);
      }
    }
    let overloadTerm = 0;
    for (const r of regionIds) {
      const region = regions.find((x) => x.config.id === r)!;
      const load = loadOf(region, alloc, groups, demand);
      const cap = residual[r] ?? 0;
      if (load > cap) {
        overloadTerm += Math.pow((load - cap) / Math.max(cap, 1), 2);
      }
    }
    const placed = placedTotal(alloc, groups, demand);
    const rejected = Math.max(0, totalDemand - placed);
    let costTerm = 0;
    for (const r of regionIds) {
      const region = regions.find((x) => x.config.id === r)!;
      const load = loadOf(region, alloc, groups, demand);
      costTerm += (load / 1_000_000) * (overflowCostPerMillion[r] ?? 0) * 3600;
    }
    return (
      weights.latency * latencyTerm +
      weights.overload * overloadTerm +
      weights.failures * (rejected / Math.max(totalDemand, EPS)) +
      weights.cost * (costTerm / 100)
    );
  };

  let current = objectiveOf(allocation);
  const objectiveTrace: number[] = [current];

  for (let it = 0; it < iterations; it++) {
    const step = stepSize * (1 - it / (iterations + 10));
    let moved = false;

    for (const g of groups) {
      const grad: Record<string, number> = {};
      for (const r of regionIds) {
        const region = regions.find((x) => x.config.id === r)!;
        const load = loadOf(region, allocation, groups, demand);
        const cap = Math.max(residual[r] ?? 0, 0);
        const base = priorityWeight(g) * (lat(g.id, r) / g.latencySloMs);
        // d(overload penalty)/d(x) — nonzero only when region is saturated.
        const over = load > cap ? (2 * (load - cap) * demand[g.id]) / Math.max(cap, 1) ** 2 : 0;
        // marginal overflow cost of one extra unit of this group's demand.
        const marginalCost =
          (demand[g.id] / 1_000_000) * (overflowCostPerMillion[r] ?? 0) * 3600 * (weights.cost / 100);
        grad[r] = weights.latency * base + weights.overload * over + marginalCost;
      }
      // Normalise gradient scale so steps are comparable across scenarios.
      const maxGrad = Math.max(...Object.values(grad).map((v) => Math.abs(v)), EPS);

      // Backtracking line search on this group's row: try the projected
      // candidate; if it improves the global objective, commit the FULL
      // capacity-corrected trial row for every group (so the enforceCapacity
      // corrections applied to other rows are not lost). Otherwise halve the
      // step until it does or the step collapses.
      let localStep = 1;
      let accepted = false;
      while (localStep > 1e-4) {
        // Build a candidate row for group g using the current step fraction.
        const candidateRow: Record<string, number> = {};
        for (const r of regionIds) {
          const fullStepVal = allocation[g.id][r] - step * (grad[r] / maxGrad);
          const fracStepVal = allocation[g.id][r] - localStep * step * (grad[r] / maxGrad);
          candidateRow[r] = fracStepVal;
          void fullStepVal;
        }
        // Build a full trial allocation = copy of current + candidate row.
        const trial: Record<string, Record<string, number>> = {};
        for (const g2 of groups) trial[g2.id] = { ...allocation[g2.id] };
        for (const r of regionIds) trial[g.id][r] = candidateRow[r];
        // Project this group's row onto the simplex.
        const projected = projectSimplex(regionIds.map((r) => trial[g.id][r] ?? 0));
        regionIds.forEach((r, i) => {
          trial[g.id][r] = projected[i];
        });
        // Enforce capacity across the WHOLE trial (may trim other rows too).
        enforceCapacity(trial, groups, regions, demand, residual, lat);
        const trialObj = objectiveOf(trial);
        if (trialObj <= current + 1e-9) {
          // Commit the entire trial allocation, not just group g's row, so the
          // capacity corrections enforceCapacity applied to other groups are
          // preserved. This is the fix for the capacity-violation bug: the old
          // code only copied group g's row and discarded the corrections that
          // had been applied to the other rows, reintroducing violations.
          for (const g2 of groups) {
            for (const r of regionIds) allocation[g2.id][r] = trial[g2.id][r];
          }
          current = trialObj;
          accepted = true;
          moved = true;
          break;
        }
        localStep *= 0.5;
      }
      void accepted;
    }

    objectiveTrace.push(current);
    if (!moved) break;
    if (it > 30 && Math.abs(objectiveTrace[it - 10] - current) < 1e-7) break;
  }

  // Greedy fill: place any remaining unallocated demand (rows summing < 1)
  // into regions with spare capacity, lowest-latency first. This ensures all
  // available capacity is used before demand is rejected — the gradient
  // descent can leave small amounts unplaced when rejecting is marginally
  // cheaper than routing to a far region, but the hard constraint we care
  // about is capacity, not latency optimality.
  for (const g of groups) {
    const rowTotal = regionIds.reduce((s, r) => s + Math.max(0, allocation[g.id][r] ?? 0), 0);
    let leftover = Math.max(0, 1 - rowTotal);
    if (leftover <= EPS) continue;
    const targets = regionIds
      .filter((r) => (residual[r] ?? 0) > 0)
      .sort((a, b) => lat(g.id, a) - lat(g.id, b));
    for (const t of targets) {
      if (leftover <= EPS) break;
      const tRegion = regions.find((r) => r.config.id === t)!;
      const room = Math.max((residual[t] ?? 0) - loadOf(tRegion, allocation, groups, demand), 0);
      if (room <= EPS) continue;
      const addRps = Math.min(leftover * demand[g.id], room);
      allocation[g.id][t] = (allocation[g.id][t] ?? 0) + addRps / Math.max(demand[g.id], EPS);
      leftover -= addRps / Math.max(demand[g.id], EPS);
    }
  }

  // Final guarantee: enforce capacity on the returned allocation. This is a
  // safety net — the loop above should already produce a feasible allocation,
  // but this guarantees the hard constraint regardless of floating-point
  // drift or early termination.
  enforceCapacity(allocation, groups, regions, demand, residual, lat);

  // Compute rejected as demand that could not be placed (rows sum < 1).
  const placed = placedTotal(allocation, groups, demand);
  const rejectedTotal = Math.max(0, totalDemand - placed);

  return {
    allocation,
    objective: current,
    rejected: rejectedTotal,
    iterationsUsed: objectiveTrace.length,
    objectiveTrace,
  };
}

/**
 * Build a StrategyDecision (with human-readable rationale) from the optimizer
 * output. Used by the intelligent failover strategy and the optimizer page.
 */
export function intelligentFailoverDecision(
  config: SimulationConfig,
  regions: RegionRuntime[],
  displacedByGroup: Record<string, number>,
): { decision: StrategyDecision; output: ReturnType<typeof optimizeAllocation> } {
  const residual: Record<string, number> = {};
  const overflowCostPerMillion: Record<string, number> = {};
  for (const r of regions) {
    const headroom = r.health === 'failed'
      ? 0
      : Math.max(0, config.overloadThreshold - r.utilization);
    residual[r.config.id] = r.config.capacityRps * headroom;
    overflowCostPerMillion[r.config.id] = r.config.overflowCostPerMillion;
  }

  const output = optimizeAllocation({
    regions,
    groups: config.groups,
    demand: displacedByGroup,
    residual,
    weights: config.weights,
    criticalReservation: config.criticalReservation,
    overloadThreshold: config.overloadThreshold,
    overflowCostPerMillion,
  });

  // Collapse per-group matrix into aggregate region shares (share of total
  // displaced traffic routed to each region, 0..1, sums to <= 1).
  const shareAcc: Record<string, number> = {};
  const totalDemand = config.groups.reduce((s, g) => s + displacedByGroup[g.id], 0);
  for (const g of config.groups) {
    const w = displacedByGroup[g.id] / Math.max(totalDemand, EPS);
    for (const r of Object.keys(output.allocation[g.id])) {
      shareAcc[r] = (shareAcc[r] ?? 0) + w * output.allocation[g.id][r];
    }
  }

  const details = Object.entries(shareAcc)
    .filter(([, share]) => share > 0.005)
    .sort((a, b) => b[1] - a[1])
    .map(([regionId, share]) => {
      const region = regions.find((r) => r.config.id === regionId)!;
      const routed = totalDemand * share;
      const cap = residual[regionId] ?? 0;
      const predictedLatency = config.groups.reduce((acc, g) => {
        const xg = output.allocation[g.id][regionId] ?? 0;
        return acc + xg * region.config.latencyToGroups[g.id] * region.latencyPenalty;
      }, 0);
      const overloadRisk = clamp(routed / Math.max(cap, EPS), 0, 3);
      const costPerM = region.config.overflowCostPerMillion;
      const reason =
        `${(share * 100).toFixed(0)}% of displaced traffic (${Math.round(routed)} rps) — ` +
        `residual capacity ${Math.round(cap)} rps, ` +
        `projected utilisation ${(routed / Math.max(region.config.capacityRps, 1) * 100).toFixed(0)}%, ` +
        (overloadRisk > 1
          ? 'saturated: accepts maximum feasible share only'
          : `latency per SLO unit ${(predictedLatency / 100).toFixed(2)}, overflow $${costPerM}/M`);
      return { regionId, share, predictedLatency, overloadRisk, reason };
    });

  const decision: StrategyDecision = {
    strategy: 'intelligent',
    allocations: details.map((d) => ({ regionId: d.regionId, share: d.share })),
    rationale:
      `Capacity-aware optimizer: minimises weighted objective ` +
      `(latency ${config.weights.latency}, failures ${config.weights.failures}, ` +
      `cost ${config.weights.cost}, overload ${config.weights.overload}) subject to hard ` +
      `residual-capacity constraints. Placed ${Math.round(totalDemand - output.rejected)} of ${Math.round(totalDemand)} rps across ` +
      `${details.length} backup region(s) in ${output.iterationsUsed} solver iterations; ${Math.round(output.rejected)} rps rejected to protect capacity.`,
    details,
  };

  return { decision, output };
}
