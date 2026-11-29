/**
 * Deployment planner: scores each candidate region per user group with a
 * weighted cost function over normalized latency, capacity and cost, then
 * picks a capacity-feasible assignment maximizing total score (greedy with
 * capacity check — sufficient for small instance sizes).
 */
import type { RegionConfig, UserGroupConfig } from './types';

export interface PlannerWeights {
  latency: number;
  capacity: number;
  cost: number;
}

export interface PlannerAssignment {
  groupId: string;
  regionId: string;
  score: number;
  latency: number;
}

export interface PlannerResult {
  assignments: PlannerAssignment[];
  totalScore: number;
  regionLoads: Record<string, number>;
  regionUtilization: Record<string, number>;
  feasible: boolean;
  notes: string[];
}

export interface PlannerInput {
  regions: RegionConfig[];
  groups: UserGroupConfig[];
  weights: PlannerWeights;
  totalTrafficRps: number;
  budgetMonthly: number | null;
  overloadThreshold: number;
}

export function runPlanner(input: PlannerInput): PlannerResult {
  const { regions, groups, weights, totalTrafficRps, budgetMonthly, overloadThreshold } = input;
  const notes: string[] = [];

  // Normalize helpers across the candidate set.
  const maxLat = Math.max(
    ...regions.flatMap((r) => Object.values(r.latencyToGroups)),
  );
  const maxCost = Math.max(...regions.map((r) => r.monthlyCost));
  const maxCap = Math.max(...regions.map((r) => r.capacityRps));

  // score(g,r): higher is better.
  const scoreOf = (g: UserGroupConfig, r: RegionConfig): number => {
    const lat = r.latencyToGroups[g.id] ?? maxLat;
    const latScore = 1 - lat / Math.max(maxLat, 1);
    const capScore = r.capacityRps / maxCap;
    const costScore = 1 - r.monthlyCost / maxCost;
    return weights.latency * latScore + weights.capacity * capScore + weights.cost * costScore;
  };

  const usable = regions.filter((r) => {
    if (budgetMonthly === null || budgetMonthly <= 0) return true;
    return r.monthlyCost <= budgetMonthly;
  });
  if (usable.length === 0) {
    return {
      assignments: [],
      totalScore: 0,
      regionLoads: {},
      regionUtilization: {},
      feasible: false,
      notes: ['No region fits the monthly budget. Increase the budget to get a recommendation.'],
    };
  }
  if (usable.length < regions.length) {
    notes.push(
      `${regions.length - usable.length} region(s) excluded by the monthly budget constraint.`,
    );
  }

  // Greedy assignment: repeatedly take the (group, region) pair with best
  // marginal score whose region still has capacity headroom.
  const remaining: RegionConfig[] = [...usable];
  const pending: UserGroupConfig[] = [...groups];
  const assignments: PlannerAssignment[] = [];
  const regionLoads: Record<string, number> = {};
  usable.forEach((r) => (regionLoads[r.id] = 0));

  while (pending.length && remaining.length) {
    let bestPair: { g: UserGroupConfig; r: RegionConfig; score: number } | null = null;
    for (const g of pending) {
      for (const r of remaining) {
        const s = scoreOf(g, r);
        if (!bestPair || s > bestPair.score) bestPair = { g, r, score: s };
      }
    }
    if (!bestPair) break;
    const load = bestPair.g.trafficShare * totalTrafficRps;
    regionLoads[bestPair.r.id] += load;
    const util = regionLoads[bestPair.r.id] / bestPair.r.capacityRps;
    if (util > overloadThreshold) {
      // Region can't take this group within headroom; try next-best region.
      const alternatives = remaining
        .filter((r) => r.id !== bestPair!.r.id)
        .map((r) => ({ r, s: scoreOf(bestPair!.g, r) }))
        .sort((a, b) => b.s - a.s);
      const alt = alternatives.find(
        (a) =>
          (regionLoads[a.r.id] + load) / a.r.capacityRps <= overloadThreshold,
      );
      if (alt) {
        regionLoads[bestPair.r.id] -= load;
        regionLoads[alt.r.id] += load;
        assignments.push({
          groupId: bestPair.g.id,
          regionId: alt.r.id,
          score: alt.s,
          latency: alt.r.latencyToGroups[bestPair.g.id] ?? 0,
        });
        notes.push(
          `${bestPair.g.name}: top-scored region ${bestPair.r.name} lacks headroom for ${Math.round(load)} rps; assigned ${alt.r.name} instead.`,
        );
        pending.splice(pending.indexOf(bestPair.g), 1);
        continue;
      }
      assignments.push({
        groupId: bestPair.g.id,
        regionId: bestPair.r.id,
        score: bestPair.score,
        latency: bestPair.r.latencyToGroups[bestPair.g.id] ?? 0,
      });
      notes.push(
        `${bestPair.g.name}: no region has headroom for ${Math.round(load)} rps; accepting overload at ${bestPair.r.name}.`,
      );
      pending.splice(pending.indexOf(bestPair.g), 1);
      continue;
    }
    assignments.push({
      groupId: bestPair.g.id,
      regionId: bestPair.r.id,
      score: bestPair.score,
      latency: bestPair.r.latencyToGroups[bestPair.g.id] ?? 0,
    });
    pending.splice(pending.indexOf(bestPair.g), 1);
    remaining.splice(
      remaining.findIndex((r) => r.id === bestPair!.r.id),
      1,
    );
  }

  const regionUtilization: Record<string, number> = {};
  for (const r of usable) regionUtilization[r.id] = regionLoads[r.id] / r.capacityRps;

  const totalScore = assignments.reduce((s, a) => s + a.score, 0);
  return {
    assignments,
    totalScore,
    regionLoads,
    regionUtilization,
    feasible: pending.length === 0,
    notes: notes.length ? notes : ['All groups placed within capacity headroom.'],
  };
}
