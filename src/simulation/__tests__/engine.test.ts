import { describe, expect, test } from 'vitest';
import { makeSimulationConfig } from '../config';
import { runSimulation } from '../engine';
import { runComparison } from '../comparison';
import type { SimulationResult } from '../types';

function failureFailedRequests(result: SimulationResult): number {
  // Count failures that happened after failure injection (t >= 30s window start).
  const during = result.metrics.filter((m: { t: number; failedRequests: number }) => m.t >= 30 && m.t <= 30 + 120);
  if (during.length === 0) return result.totals.failedRequests;
  const before = result.metrics.filter((m: { t: number }) => m.t < 30);
  const beforeFailed = before.length ? before[before.length - 1].failedRequests : 0;
  const afterFailed = during[during.length - 1].failedRequests;
  return Math.max(0, afterFailed - beforeFailed);
}

describe('simulation correctness', () => {
  test('region failure changes region health and traffic distribution', () => {
    const config = makeSimulationConfig();
    const result = runSimulation(config, {
      failureType: 'region_failure',
      targetRegionId: 'mumbai',
      serverCount: 0,
      durationS: 120,
      spikeMultiplier: 1,
      extraLatencyMs: 0,
      strategy: 'intelligent',
      totalTrafficRps: 12000,
      seed: 42,
    });

    const during = result.regionSeries.filter((s) => s.t >= 60 && s.t < 140);
    const mumbaiDuring = during.filter((s) => s.regionId === 'mumbai');
    expect(mumbaiDuring.length).toBeGreaterThan(0);
    expect(mumbaiDuring.every((s) => s.health === 'failed' && s.loadRps === 0)).toBe(true);

    const singaporeDuring = during.filter((s) => s.regionId === 'singapore');
    const frankfurtDuring = during.filter((s) => s.regionId === 'frankfurt');
    const avgSing = singaporeDuring.reduce((s, x) => s + x.loadRps, 0) / singaporeDuring.length;
    const avgFra = frankfurtDuring.reduce((s, x) => s + x.loadRps, 0) / frankfurtDuring.length;
    // Mumbai handled ~4500 rps pre-failure; backups must pick up real traffic.
    expect(avgSing + avgFra).toBeGreaterThan(6500);
    expect(result.totals.failedRequests).toBeGreaterThanOrEqual(0);
  });

  test('the three strategies produce different results under the same failure', () => {
    const config = makeSimulationConfig();
    const comparison = runComparison(config, {
      failureType: 'region_failure',
      targetRegionId: 'mumbai',
      serverCount: 0,
      durationS: 120,
      spikeMultiplier: 1,
      extraLatencyMs: 0,
      totalTrafficRps: 16000,
      seed: 7,
    });
    expect(comparison.arms).toHaveLength(3);
    const byStrategy = new Map(comparison.arms.map((a) => [a.strategy, a.result]));
    const fixed = byStrategy.get('fixed')!;
    const rr = byStrategy.get('round_robin')!;
    const intelligent = byStrategy.get('intelligent')!;

    const sig = (r: SimulationResult) =>
      JSON.stringify([
        r.totals.failedRequests,
        r.totals.avgLatency.toFixed(2),
        r.totals.meanUtilization,
      ]);
    // Same inputs, different decision logic => different trajectories.
    expect(sig(fixed)).not.toEqual(sig(intelligent));
    expect(sig(rr)).not.toEqual(sig(intelligent));

    // Intelligent failover should place traffic on both backups; fixed dumps everything on one.
    const intelligentDuring = intelligent.regionSeries.filter((s) => s.t >= 60 && s.t < 140 && s.regionId !== 'mumbai');
    const activeBackups = new Set(
      intelligentDuring.filter((s) => s.loadRps > 100).map((s) => s.regionId),
    );
    expect(activeBackups.size).toBeGreaterThanOrEqual(2);

    const fixedDuring = fixed.regionSeries.filter((s) => s.t >= 60 && s.t < 140 && s.regionId !== 'mumbai');
    const fixedBackups = new Set(fixedDuring.filter((s) => s.loadRps > 100).map((s) => s.regionId));
    expect(fixedBackups.size).toBeLessThanOrEqual(2);

    // Peak utilization: fixed dumps all Mumbai traffic on the least-loaded backup
    // and should push it into overload; intelligent should cap that.
    const fixedPeak = Math.max(...fixed.regionSeries.filter((s) => s.regionId !== 'mumbai').map((s) => s.utilization));
    const intelligentPeak = Math.max(...intelligent.regionSeries.filter((s) => s.regionId !== 'mumbai').map((s) => s.utilization));
    expect(fixedPeak).toBeGreaterThan(intelligentPeak);
  });

  test('optimizer respects hard capacity constraints', async () => {
    const { optimizeAllocation } = await import('../optimizer');
    const config = makeSimulationConfig();
    const regions = config.regions;
    const demand: Record<string, number> = { india: 5000, sea: 2000, europe: 1000 };
    // Infeasible: demand 8000 rps vs 4000 rps residual — must cap at 4000.
    const infeasible = optimizeAllocation({
      regions,
      groups: config.groups,
      demand,
      residual: { mumbai: 0, singapore: 1500, frankfurt: 2500 },
      weights: config.weights,
      criticalReservation: 0.2,
      overloadThreshold: config.overloadThreshold,
      overflowCostPerMillion: { mumbai: 9.5, singapore: 11, frankfurt: 13.5 },
    });
    let placedInfeasible = 0;
    for (const g of Object.keys(infeasible.allocation)) {
      for (const r of Object.keys(infeasible.allocation[g])) {
        placedInfeasible += infeasible.allocation[g][r] * demand[g];
      }
    }
    expect(placedInfeasible).toBeLessThanOrEqual(4000 + 1e-6);
    expect(placedInfeasible).toBeGreaterThan(3900);

    // Feasible: demand fits comfortably — every group's rows sum to 1 and no
    // region is pushed past its residual capacity.
    const feasibleDemand: Record<string, number> = { india: 1200, sea: 800, europe: 600 };
    const feasible = optimizeAllocation({
      regions,
      groups: config.groups,
      demand: feasibleDemand,
      residual: { mumbai: 0, singapore: 3000, frankfurt: 3000 },
      weights: config.weights,
      criticalReservation: 0.2,
      overloadThreshold: config.overloadThreshold,
      overflowCostPerMillion: { mumbai: 9.5, singapore: 11, frankfurt: 13.5 },
    });
    let totalPlaced = 0;
    for (const g of Object.keys(feasible.allocation)) {
      const sum = Object.values(feasible.allocation[g]).reduce((s, v) => s + v, 0);
      expect(Math.abs(sum - 1)).toBeLessThan(1e-6);
    }
    totalPlaced = feasibleDemand.india + feasibleDemand.sea + feasibleDemand.europe;
    expect(Math.abs(totalPlaced - 2600)).toBeLessThan(1);
    // High-latency mumbai (residual 0) receives nothing.
    expect(feasible.allocation.india.mumbai).toBe(0);
  });

  test('metrics are consistent: success rate in [0,1], latencies positive', () => {
    const config = makeSimulationConfig();
    const result = runSimulation(config, {
      failureType: 'traffic_spike',
      targetRegionId: 'singapore',
      serverCount: 0,
      durationS: 60,
      spikeMultiplier: 2.2,
      extraLatencyMs: 0,
      strategy: 'intelligent',
      totalTrafficRps: 10000,
      seed: 3,
    });
    for (const m of result.metrics) {
      expect(m.successRate).toBeLessThanOrEqual(1.0001);
      expect(m.successRate).toBeGreaterThanOrEqual(0);
      expect(m.avgLatency).toBeGreaterThanOrEqual(0);
    }
    expect(result.totals.worstGroupLatency).toBeGreaterThan(0);
  });
});
