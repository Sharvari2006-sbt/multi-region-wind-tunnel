/**
 * Deployment planner: scores candidate regions on latency, capacity and cost,
 * then splits each user group's demand across the best regions that still have
 * planning headroom.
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
  trafficRps: number;
  share: number;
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
  const regionLoads: Record<string, number> = {};
  const regionUtilization: Record<string, number> = {};
  regions.forEach((region) => {
    regionLoads[region.id] = 0;
    regionUtilization[region.id] = 0;
  });

  if (regions.length === 0 || groups.length === 0) {
    return {
      assignments: [],
      totalScore: 0,
      regionLoads,
      regionUtilization,
      feasible: regions.length > 0,
      notes: [regions.length === 0 ? 'Add at least one region before running placement.' : 'Add at least one user group before running placement.'],
    };
  }

  const maxLat = Math.max(
    1,
    ...regions.flatMap((region) => Object.values(region.latencyToGroups).filter(Number.isFinite)),
  );
  const maxCost = Math.max(1, ...regions.map((region) => region.monthlyCost));
  const maxCap = Math.max(1, ...regions.map((region) => region.capacityRps));

  const scoreOf = (group: UserGroupConfig, region: RegionConfig): number => {
    const latency = region.latencyToGroups[group.id] ?? maxLat;
    const latencyScore = 1 - latency / maxLat;
    const capacityScore = region.capacityRps / maxCap;
    const costScore = 1 - region.monthlyCost / maxCost;
    return (
      weights.latency * latencyScore +
      weights.capacity * capacityScore +
      weights.cost * costScore
    );
  };

  const usable = regions.filter(
    (region) => budgetMonthly === null || budgetMonthly <= 0 || region.monthlyCost <= budgetMonthly,
  );
  if (usable.length === 0) {
    return {
      assignments: [],
      totalScore: 0,
      regionLoads,
      regionUtilization,
      feasible: false,
      notes: ['No region fits the monthly budget. Increase the budget to get a recommendation.'],
    };
  }
  if (usable.length < regions.length) {
    notes.push(`${regions.length - usable.length} region(s) excluded by the monthly budget constraint.`);
  }

  const planningCapacity: Record<string, number> = {};
  for (const region of usable) {
    planningCapacity[region.id] = region.capacityRps * Math.max(0, overloadThreshold);
  }

  const assignments: PlannerAssignment[] = [];
  let unplacedTraffic = 0;
  let totalScore = 0;

  for (const group of groups) {
    const groupDemand = Math.max(0, group.trafficShare * totalTrafficRps);
    let remaining = groupDemand;
    const candidates = usable
      .map((region) => ({ region, score: scoreOf(group, region) }))
      .sort((a, b) => b.score - a.score);

    for (const candidate of candidates) {
      if (remaining <= 1e-9) break;
      const room = Math.max(0, planningCapacity[candidate.region.id] - regionLoads[candidate.region.id]);
      if (room <= 1e-9) continue;
      const trafficRps = Math.min(remaining, room);
      const share = groupDemand > 0 ? trafficRps / groupDemand : 0;
      assignments.push({
        groupId: group.id,
        regionId: candidate.region.id,
        score: candidate.score,
        latency: candidate.region.latencyToGroups[group.id] ?? maxLat,
        trafficRps,
        share,
      });
      regionLoads[candidate.region.id] += trafficRps;
      totalScore += candidate.score * share;
      remaining -= trafficRps;
    }

    if (remaining > 1e-9) {
      unplacedTraffic += remaining;
      notes.push(
        `${group.name}: ${Math.round(remaining)} rps could not be placed within the configured capacity and budget.`,
      );
    }
  }

  for (const region of regions) {
    regionUtilization[region.id] = regionLoads[region.id] / Math.max(region.capacityRps, 1);
  }

  if (unplacedTraffic <= 1e-9 && notes.length === 0) {
    notes.push('All group traffic was split across regions within planning headroom.');
  }

  return {
    assignments,
    totalScore,
    regionLoads,
    regionUtilization,
    feasible: unplacedTraffic <= 1e-9,
    notes,
  };
}
