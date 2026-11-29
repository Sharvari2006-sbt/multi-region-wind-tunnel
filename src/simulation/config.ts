import type {
  RegionConfig,
  RegionRuntime,
  SimulationConfig,
  UserGroupConfig,
} from './types';

/** Deterministic 32-bit seeded RNG (mulberry32) so experiments are reproducible. */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const SAMPLE_GROUPS: UserGroupConfig[] = [
  { id: 'india', name: 'India', trafficShare: 0.45, latencySloMs: 60, criticalShare: 0.25 },
  { id: 'sea', name: 'Southeast Asia', trafficShare: 0.3, latencySloMs: 90, criticalShare: 0.15 },
  { id: 'europe', name: 'Europe', trafficShare: 0.25, latencySloMs: 120, criticalShare: 0.1 },
];

export const SAMPLE_REGIONS: RegionConfig[] = [
  {
    id: 'mumbai',
    name: 'Mumbai',
    mapX: 66,
    mapY: 47,
    capacityRps: 10000,
    serverCount: 12,
    monthlyCost: 8200,
    overflowCostPerMillion: 9.5,
    latencyToGroups: { india: 14, sea: 42, europe: 108 },
  },
  {
    id: 'singapore',
    name: 'Singapore',
    mapX: 76.5,
    mapY: 58,
    capacityRps: 8000,
    serverCount: 10,
    monthlyCost: 9400,
    overflowCostPerMillion: 11.0,
    latencyToGroups: { india: 40, sea: 18, europe: 132 },
  },
  {
    id: 'frankfurt',
    name: 'Frankfurt',
    mapX: 50,
    mapY: 33,
    capacityRps: 12000,
    serverCount: 15,
    monthlyCost: 10600,
    overflowCostPerMillion: 13.5,
    latencyToGroups: { india: 104, sea: 128, europe: 12 },
  },
  {
    id: 'virginia',
    name: 'Virginia',
    mapX: 29,
    mapY: 30,
    capacityRps: 11000,
    serverCount: 14,
    monthlyCost: 9800,
    overflowCostPerMillion: 10.5,
    latencyToGroups: { india: 190, sea: 210, europe: 88 },
  },
  {
    id: 'tokyo',
    name: 'Tokyo',
    mapX: 88,
    mapY: 32,
    capacityRps: 9000,
    serverCount: 11,
    monthlyCost: 9700,
    overflowCostPerMillion: 10.8,
    latencyToGroups: { india: 105, sea: 72, europe: 145 },
  },
  {
    id: 'sao_paulo',
    name: 'São Paulo',
    mapX: 34,
    mapY: 48,
    capacityRps: 8500,
    serverCount: 10,
    monthlyCost: 7600,
    overflowCostPerMillion: 8.8,
    latencyToGroups: { india: 260, sea: 290, europe: 210 },
  },
];

/** Initial steady-state routing: each group homes to its lowest-latency region. */
export function computeInitialRouting(
  regions: RegionRuntime[],
  groups: UserGroupConfig[],
  totalTrafficRps: number,
): { regionLoads: Record<string, number>; assignments: Record<string, string> } {
  const regionLoads: Record<string, number> = {};
  regions.forEach((r) => (regionLoads[r.config.id] = 0));
  const assignments: Record<string, string> = {};
  for (const g of groups) {
    const best = regions
      .filter((r) => r.health !== 'failed')
      .sort(
        (a, b) =>
          a.config.latencyToGroups[g.id] * a.latencyPenalty -
          b.config.latencyToGroups[g.id] * b.latencyPenalty,
      )[0];
    if (!best) continue;
    assignments[g.id] = best.config.id;
    regionLoads[best.config.id] += g.trafficShare * totalTrafficRps;
  }
  return { regionLoads, assignments };
}

export function makeSimulationConfig(overrides: Partial<SimulationConfig> = {}): SimulationConfig {
  const regions: RegionRuntime[] = SAMPLE_REGIONS.map((config) => ({
    config,
    utilization: 0,
    health: 'healthy' as const,
    loadRps: 0,
    serversUp: config.serverCount,
    latencyPenalty: 1,
  }));
  const groups = SAMPLE_GROUPS.map((g) => ({ ...g }));
  const { regionLoads } = computeInitialRouting(regions, groups, 12000);
  regions.forEach((r) => {
    r.loadRps = regionLoads[r.config.id] ?? 0;
    r.utilization = Math.min(1, r.loadRps / r.config.capacityRps);
  });
  return {
    regions,
    groups,
    totalTrafficRps: 12000,
    stepSeconds: 2,
    healthCheckIntervalS: 5,
    failoverDelayS: 10,
    overloadThreshold: 0.9,
    strategy: 'intelligent',
    dropOnOverflow: true,
    weights: { latency: 1.0, failures: 2.0, cost: 0.6, overload: 1.5 },
    criticalReservation: 0.2,
    seed: 42,
    ...overrides,
  };
}
