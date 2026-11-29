import { describe, expect, test } from 'vitest';
import { makeSimulationConfig } from '../config';
import { optimizeAllocation } from '../optimizer';
import type { RegionRuntime, UserGroupConfig } from '../types';

const BASE_GROUPS: UserGroupConfig[] = [
  { id: 'india', name: 'India', trafficShare: 0.45, latencySloMs: 60, criticalShare: 0.25 },
  { id: 'sea', name: 'Southeast Asia', trafficShare: 0.3, latencySloMs: 90, criticalShare: 0.15 },
  { id: 'europe', name: 'Europe', trafficShare: 0.25, latencySloMs: 120, criticalShare: 0.1 },
];

function regionsFromConfig(): RegionRuntime[] {
  return makeSimulationConfig().regions;
}

const OVERFLOW_COST = { mumbai: 9.5, singapore: 11, frankfurt: 13.5 };
const WEIGHTS = { latency: 1.0, failures: 2.0, cost: 0.6, overload: 1.5 };

function runOpt(
  regions: RegionRuntime[],
  groups: UserGroupConfig[],
  demand: Record<string, number>,
  residual: Record<string, number>,
): ReturnType<typeof optimizeAllocation> {
  return optimizeAllocation({
    regions,
    groups,
    demand,
    residual,
    weights: WEIGHTS,
    criticalReservation: 0.2,
    overloadThreshold: 0.9,
    overflowCostPerMillion: OVERFLOW_COST,
  });
}

/** Verify no region exceeds capacity, no negative allocations, and conservation
 * of demand (placed + rejected = total). */
function assertFeasibility(
  regions: RegionRuntime[],
  groups: UserGroupConfig[],
  demand: Record<string, number>,
  residual: Record<string, number>,
  allocation: Record<string, Record<string, number>>,
  rejected: number,
) {
  const totalDemand = groups.reduce((s, g) => s + demand[g.id], 0);

  // (1) No region exceeds its residual capacity.
  for (const region of regions) {
    const rid = region.config.id;
    let load = 0;
    for (const g of groups) load += demand[g.id] * (allocation[g.id]?.[rid] ?? 0);
    const cap = Math.max(residual[rid] ?? 0, 0);
    expect(load).toBeLessThanOrEqual(cap + 1e-6);
  }

  // (2) No negative allocations.
  for (const g of groups) {
    for (const r of Object.keys(allocation[g.id])) {
      expect(allocation[g.id][r]).toBeGreaterThanOrEqual(-1e-9);
    }
  }

  // (3) Row sums <= 1 (no duplicate allocation beyond demand).
  for (const g of groups) {
    const sum = Object.values(allocation[g.id]).reduce((s, v) => s + Math.max(0, v), 0);
    expect(sum).toBeLessThanOrEqual(1 + 1e-6);
  }

  // (4) Allocated traffic + rejected traffic = total incoming traffic.
  let placed = 0;
  for (const g of groups) {
    for (const r of Object.keys(allocation[g.id])) {
      placed += Math.max(0, allocation[g.id][r]) * demand[g.id];
    }
  }
  expect(Math.abs(placed + rejected - totalDemand)).toBeLessThan(1e-3);
}

describe('optimizer capacity constraints', () => {
  test('single backup region with sufficient capacity places all demand', () => {
    const regions = regionsFromConfig();
    const groups = BASE_GROUPS;
    const demand: Record<string, number> = { india: 1000, sea: 500, europe: 300 };
    const residual: Record<string, number> = { mumbai: 0, singapore: 5000, frankfurt: 0 };
    const out = runOpt(regions, groups, demand, residual);

    assertFeasibility(regions, groups, demand, residual, out.allocation, out.rejected);
    expect(out.rejected).toBeLessThan(1e-3);
    // Everything goes to singapore (only region with capacity).
    for (const g of groups) {
      expect(out.allocation[g.id].singapore).toBeGreaterThan(0.999);
      expect(out.allocation[g.id].mumbai).toBe(0);
      expect(out.allocation[g.id].frankfurt).toBe(0);
    }
  });

  test('multiple backup regions distribute load within capacity', () => {
    const regions = regionsFromConfig();
    const groups = BASE_GROUPS;
    const demand: Record<string, number> = { india: 2000, sea: 1500, europe: 1000 };
    const residual: Record<string, number> = { mumbai: 0, singapore: 2500, frankfurt: 2500 };
    const out = runOpt(regions, groups, demand, residual);

    assertFeasibility(regions, groups, demand, residual, out.allocation, out.rejected);
    expect(out.rejected).toBeLessThan(1e-3);
    // Both backup regions receive traffic.
    let singLoad = 0;
    let fraLoad = 0;
    for (const g of groups) {
      singLoad += demand[g.id] * out.allocation[g.id].singapore;
      fraLoad += demand[g.id] * out.allocation[g.id].frankfurt;
    }
    expect(singLoad).toBeGreaterThan(100);
    expect(fraLoad).toBeGreaterThan(100);
  });

  test('one overloaded backup region does not exceed its capacity', () => {
    const regions = regionsFromConfig();
    const groups = BASE_GROUPS;
    const demand: Record<string, number> = { india: 3000, sea: 2000, europe: 1500 };
    const residual: Record<string, number> = { mumbai: 0, singapore: 1000, frankfurt: 4000 };
    const out = runOpt(regions, groups, demand, residual);

    assertFeasibility(regions, groups, demand, residual, out.allocation, out.rejected);
    let singLoad = 0;
    for (const g of groups) singLoad += demand[g.id] * out.allocation[g.id].singapore;
    expect(singLoad).toBeLessThanOrEqual(1000 + 1e-6);
  });

  test('all backup regions reaching capacity: no region exceeds its limit', () => {
    const regions = regionsFromConfig();
    const groups = BASE_GROUPS;
    const demand: Record<string, number> = { india: 4000, sea: 3000, europe: 2000 };
    const residual: Record<string, number> = { mumbai: 0, singapore: 2000, frankfurt: 3000 };
    const out = runOpt(regions, groups, demand, residual);

    assertFeasibility(regions, groups, demand, residual, out.allocation, out.rejected);
    // Total capacity 5000 < demand 9000 => heavy rejection.
    expect(out.rejected).toBeGreaterThan(3500);
  });

  test('demand exceeding total available capacity: excess is rejected', () => {
    const regions = regionsFromConfig();
    const groups = BASE_GROUPS;
    const demand: Record<string, number> = { india: 5000, sea: 2000, europe: 1000 };
    const residual: Record<string, number> = { mumbai: 0, singapore: 1500, frankfurt: 2500 };
    const out = runOpt(regions, groups, demand, residual);

    assertFeasibility(regions, groups, demand, residual, out.allocation, out.rejected);
    // Total capacity 4000 < demand 8000.
    expect(out.rejected).toBeGreaterThan(3500);
    // Placed must be <= 4000.
    let placed = 0;
    for (const g of groups) {
      for (const r of Object.keys(out.allocation[g.id])) {
        placed += Math.max(0, out.allocation[g.id][r]) * demand[g.id];
      }
    }
    expect(placed).toBeLessThanOrEqual(4000 + 1e-6);
    expect(placed).toBeGreaterThan(3900);
  });

  test('region failure with traffic redistribution respects capacity', () => {
    const regions = regionsFromConfig();
    const groups = BASE_GROUPS;
    // Simulate Mumbai failure: all its demand displaced to singapore + frankfurt.
    const demand: Record<string, number> = { india: 5400, sea: 100, europe: 100 };
    const residual: Record<string, number> = { mumbai: 0, singapore: 3000, frankfurt: 3000 };
    const out = runOpt(regions, groups, demand, residual);

    assertFeasibility(regions, groups, demand, residual, out.allocation, out.rejected);
    // Mumbai (failed, 0 residual) receives no traffic.
    for (const g of groups) {
      expect(out.allocation[g.id].mumbai).toBeLessThanOrEqual(1e-9);
    }
  });

  test('multiple user groups competing for capacity respect priority and capacity', () => {
    const regions = regionsFromConfig();
    const groups = BASE_GROUPS;
    const demand: Record<string, number> = { india: 3000, sea: 3000, europe: 3000 };
    const residual: Record<string, number> = { mumbai: 0, singapore: 2500, frankfurt: 2500 };
    const out = runOpt(regions, groups, demand, residual);

    assertFeasibility(regions, groups, demand, residual, out.allocation, out.rejected);
    // Total capacity 5000 < 9000 demand => rejection expected.
    expect(out.rejected).toBeGreaterThan(3500);
    // Verify capacity on both regions.
    let singLoad = 0;
    let fraLoad = 0;
    for (const g of groups) {
      singLoad += demand[g.id] * out.allocation[g.id].singapore;
      fraLoad += demand[g.id] * out.allocation[g.id].frankfurt;
    }
    expect(singLoad).toBeLessThanOrEqual(2500 + 1e-6);
    expect(fraLoad).toBeLessThanOrEqual(2500 + 1e-6);
  });

  test('Frankfurt capacity 2500 is never exceeded (the original bug)', () => {
    // Reproduces the exact scenario from the bug report: Frankfurt residual
    // capacity 2500, optimizer previously returned load 2610 (violation of 110).
    const regions = regionsFromConfig();
    const groups = BASE_GROUPS;
    const demand: Record<string, number> = { india: 5000, sea: 2000, europe: 1000 };
    const residual: Record<string, number> = { mumbai: 0, singapore: 1500, frankfurt: 2500 };
    const out = runOpt(regions, groups, demand, residual);

    let fraLoad = 0;
    for (const g of groups) fraLoad += demand[g.id] * out.allocation[g.id].frankfurt;
    expect(fraLoad).toBeLessThanOrEqual(2500 + 1e-6);
  });

  test('zero-capacity regions receive no allocation', () => {
    const regions = regionsFromConfig();
    const groups = BASE_GROUPS;
    const demand: Record<string, number> = { india: 1000, sea: 500, europe: 500 };
    const residual: Record<string, number> = { mumbai: 0, singapore: 0, frankfurt: 5000 };
    const out = runOpt(regions, groups, demand, residual);

    assertFeasibility(regions, groups, demand, residual, out.allocation, out.rejected);
    for (const g of groups) {
      expect(out.allocation[g.id].mumbai).toBeLessThanOrEqual(1e-9);
      expect(out.allocation[g.id].singapore).toBeLessThanOrEqual(1e-9);
    }
  });

  test('feasible demand: every group row sums to 1 and nothing is rejected', () => {
    const regions = regionsFromConfig();
    const groups = BASE_GROUPS;
    const demand: Record<string, number> = { india: 1200, sea: 800, europe: 600 };
    const residual: Record<string, number> = { mumbai: 0, singapore: 3000, frankfurt: 3000 };
    const out = runOpt(regions, groups, demand, residual);

    assertFeasibility(regions, groups, demand, residual, out.allocation, out.rejected);
    expect(out.rejected).toBeLessThan(1e-3);
    for (const g of groups) {
      const sum = Object.values(out.allocation[g.id]).reduce((s, v) => s + Math.max(0, v), 0);
      expect(Math.abs(sum - 1)).toBeLessThan(1e-6);
    }
  });
});
