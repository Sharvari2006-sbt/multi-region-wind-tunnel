/**
 * Time-step simulation engine for multi-region failover.
 *
 * The engine advances the world in `stepSeconds` increments. Each step it:
 *   - generates demand per user group (with noise, plus spike scenarios),
 *   - detects failures lazily via health-check interval + failover delay,
 *   - asks the selected strategy for a reallocation of displaced demand,
 *   - applies hard capacity limits (rejects or queues overflow),
 *   - accumulates metrics: latency, SLO violations, failures, cost.
 *
 * All values are modeled estimates of a simulated deployment, never live
 * cloud telemetry.
 */
import { makeRng } from './config';
import { intelligentFailoverDecision } from './optimizer';
import { fixedDecision, roundRobinDecision } from './strategies';
import type {
  FailureEvent,
  FailureType,
  GroupLatencySample,
  RegionMetricSample,
  RegionRuntime,
  ScenarioSpec,
  SimMetrics,
  SimulationConfig,
  SimulationResult,
  StrategyDecision,
  UserGroupConfig,
} from './types';

interface ActiveFailure {
  type: FailureType;
  regionId: string;
  startT: number;
  endT: number;
  serverCount: number;
  spikeMultiplier: number;
  extraLatencyMs: number;
}

function clone(regions: RegionRuntime[]): RegionRuntime[] {
  return regions.map((r) => ({
    ...r,
    config: { ...r.config, latencyToGroups: { ...r.config.latencyToGroups } },
  }));
}

function effectiveLatency(region: RegionRuntime, groupId: string): number {
  return region.config.latencyToGroups[groupId] * region.latencyPenalty;
}

function decisionFor(
  config: SimulationConfig,
  regions: RegionRuntime[],
  displacedByGroup: Record<string, number>,
  homeRegionId: string,
  rng: () => number,
): { decision: StrategyDecision; solverInfo?: unknown } {
  const displacedTotal = Object.values(displacedByGroup).reduce((s, v) => s + v, 0);
  const backups = regions
    .filter((r) => r.config.id !== homeRegionId && r.health !== 'failed')
    .sort((a, b) => a.utilization - b.utilization);
  const backupIds = backups.map((r) => r.config.id);
  if (backupIds.length === 0 || displacedTotal <= 0) {
    return {
      decision: {
        strategy: config.strategy,
        allocations: [],
        rationale: 'No healthy backup region available; all displaced requests fail.',
        details: [],
      },
    };
  }

  if (config.strategy === 'fixed') {
    return {
      decision: fixedDecision(backupIds, displacedTotal, (rid) => {
        const r = backups.find((b) => b.config.id === rid)!;
        return `residual capacity ${Math.round(
          r.config.capacityRps * Math.max(0, config.overloadThreshold - r.utilization),
        )} rps before the failover — fixed failover ignores this number`;
      }),
    };
  }
  if (config.strategy === 'round_robin') {
    return {
      decision: roundRobinDecision(backupIds, displacedTotal, (rid, share) => {
        const r = backups.find((b) => b.config.id === rid)!;
        return `${(share * 100).toFixed(0)}% = ${Math.round(
          displacedTotal * share,
        )} rps regardless of the region's ${Math.round(
          r.config.capacityRps * Math.max(0, config.overloadThreshold - r.utilization),
        )} rps headroom`;
      }),
    };
  }
  const { decision, output } = intelligentFailoverDecision(config, regions, displacedByGroup);
  return {
    decision,
    solverInfo: {
      iterations: output.iterationsUsed,
      objective: output.objective,
      objectiveTrace: output.objectiveTrace.slice(-40),
      rejected: output.rejected,
    },
  };
}

/** One simulation run: steady state -> failure at t=30s -> recover at t=30+duration. */
export function runSimulation(
  baseConfig: SimulationConfig,
  scenario: ScenarioSpec,
): SimulationResult {
  const rng = makeRng(scenario.seed);
  const step = baseConfig.stepSeconds;
  const steadyEnd = 30;
  const failAt = 30;
  const recoverAt = 30 + scenario.durationS;
  const endT = 30 + scenario.durationS + 60;

  const regions = clone(baseConfig.regions);
  const groups: UserGroupConfig[] = baseConfig.groups.map((g) => ({ ...g }));
  const config: SimulationConfig = { ...baseConfig, strategy: scenario.strategy };

  // Steady state: home assignment = lowest-latency healthy region per group.
  const assignment: Record<string, string> = {};
  for (const g of groups) {
    const best = regions
      .filter((r) => r.health !== 'failed')
      .sort((a, b) => effectiveLatency(a, g.id) - effectiveLatency(b, g.id))[0];
    assignment[g.id] = best?.config.id ?? '';
  }
  const homeRegionId = assignment[groups[0].id];

  // Warm up utilization from initial home loads.
  for (const r of regions) {
    const load = groups
      .filter((g) => assignment[g.id] === r.config.id)
      .reduce((s, g) => s + g.trafficShare * scenario.totalTrafficRps, 0);
    r.loadRps = load;
    r.utilization = Math.min(1, load / r.config.capacityRps);
    r.serversUp = r.config.serverCount;
    r.health = r.utilization > config.overloadThreshold ? 'overloaded' : 'healthy';
  }

  const metrics: SimMetrics[] = [];
  const regionSeries: RegionMetricSample[] = [];
  const groupLatency: GroupLatencySample[] = [];
  const events: FailureEvent[] = [];

  const utilizationSum: Record<string, number> = {};
  const utilizationPeak: Record<string, number> = {};
  const utilizationSamples: Record<string, number> = {};
  for (const r of regions) {
    utilizationSum[r.config.id] = 0;
    utilizationPeak[r.config.id] = 0;
    utilizationSamples[r.config.id] = 0;
  }

  let totalRequests = 0;
  let failedRequests = 0;
  let overflowCost = 0;
  let worstGroupLatency = 0;
  let sloViolations = 0;
  let latencySum = 0;
  let latencySamples = 0;
  const latencySamplesForP95: number[] = [];
  let failureDetectedAt: number | null = null;
  let recoveryCompletedAt: number | null = null;
  let lastRerouteT = -Infinity;
  let displacedRerouted = false;

  const failure: ActiveFailure = {
    type: scenario.failureType,
    regionId: scenario.targetRegionId,
    startT: failAt,
    endT: recoverAt,
    serverCount: scenario.serverCount,
    spikeMultiplier: scenario.spikeMultiplier,
    extraLatencyMs: scenario.extraLatencyMs,
  };

  let lastHealthCheck = 0;

  for (let t = 0; t <= endT; t += step) {
    // ---------- 1. failure injection ----------
    if (t === failAt && scenario.failureType !== 'none' as never) {
      const target = regions.find((r) => r.config.id === failure.regionId)!;
      switch (scenario.failureType) {
        case 'region_failure':
          target.health = 'failed';
          target.serversUp = 0;
          target.loadRps = 0;
          events.push({
            t,
            kind: 'region_failure',
            regionId: target.config.id,
            message: `Region ${target.config.name} failed completely — all ${target.config.serverCount} servers down`,
          });
          break;
        case 'server_failure':
          target.serversUp = Math.max(1, target.config.serverCount - scenario.serverCount);
          target.config.capacityRps = target.config.capacityRps; // capacity scales below
          target.utilization = Math.min(1, target.loadRps / Math.max(effectiveCapacity(target, config), 1));
          target.health = target.utilization > config.overloadThreshold ? 'overloaded' : 'healthy';
          events.push({
            t,
            kind: 'server_failure',
            regionId: target.config.id,
            message: `${scenario.serverCount} of ${target.config.serverCount} servers failed in ${target.config.name}`,
          });
          break;
        case 'network_failure':
          target.latencyPenalty = 6;
          target.health = 'overloaded';
          events.push({
            t,
            kind: 'network_failure',
            regionId: target.config.id,
            message: `Network failure at ${target.config.name} — latency multiplied 6x`,
          });
          break;
        case 'traffic_spike':
          events.push({
            t,
            kind: 'traffic_spike',
            regionId: target.config.id,
            message: `Traffic spike: global volume x${scenario.spikeMultiplier}`,
          });
          break;
        case 'latency_degradation':
          target.latencyPenalty = 1 + scenario.extraLatencyMs / 50;
          events.push({
            t,
            kind: 'latency_degradation',
            regionId: target.config.id,
            message: `Inter-region latency degradation at ${target.config.name}: +${scenario.extraLatencyMs}ms`,
          });
          break;
      }
    }

    // ---------- 2. health checks (detection delay) ----------
    if (t - lastHealthCheck >= config.healthCheckIntervalS) {
      lastHealthCheck = t;
      const target = regions.find((r) => r.config.id === failure.regionId)!;
      const isFailed =
        (failure.type === 'region_failure' && target.health === 'failed' && t >= failAt && t < recoverAt) ||
        (failure.type === 'server_failure' && t >= failAt && t < recoverAt && target.serversUp < target.config.serverCount) ||
        ((failure.type === 'network_failure' || failure.type === 'latency_degradation') &&
          t >= failAt &&
          t < recoverAt &&
          target.latencyPenalty > 1);
      if (isFailed && failureDetectedAt === null) {
        failureDetectedAt = t + config.healthCheckIntervalS;
        events.push({
          t: failureDetectedAt,
          kind: failure.type,
          regionId: target.config.id,
          message: `Health check detected degradation in ${target.config.name}; failover initiated`,
        });
      }
      if (!isFailed && failureDetectedAt !== null && recoveryCompletedAt === null) {
        recoveryCompletedAt = t;
        events.push({
          t,
          kind: 'recovery',
          regionId: target.config.id,
          message: `${target.config.name} recovered; traffic restored to baseline routing`,
        });
      }
    }

    const detected = failureDetectedAt !== null && t >= failureDetectedAt + config.failoverDelayS;
    const inFailureWindow = t >= failAt && t < recoverAt;

    // ---------- 3. demand generation ----------
    const spikeActive = failure.type === 'traffic_spike' && inFailureWindow;
    const multiplier = spikeActive ? failure.spikeMultiplier : 1;
    const groupDemand: Record<string, number> = {};
    for (const g of groups) {
      const noise = 0.9 + rng() * 0.2;
      groupDemand[g.id] = g.trafficShare * scenario.totalTrafficRps * multiplier * noise;
    }

    // ---------- 4. routing ----------
    let displacedByGroup: Record<string, number> | null = null;
    let decision: StrategyDecision | null = null;
    let solverInfo: unknown = undefined;

    const failedRegions = regions.filter((r) => {
      if (r.health === 'failed') return true;
      if (failure.type === 'server_failure') return false;
      return false;
    });
    const degradedRegions = regions.filter(
      (r) =>
        r.config.id === failure.regionId &&
        r.latencyPenalty > 1 &&
        inFailureWindow,
    );
    const overloadedHome =
      regions.find((r) => r.config.id === failure.regionId)!.health === 'overloaded' && inFailureWindow;

    const mustReroute =
      detected &&
      inFailureWindow &&
      (failure.type === 'region_failure' ||
        failure.type === 'server_failure' ||
        failure.type === 'network_failure' ||
        failure.type === 'latency_degradation');

    const needsReroute = mustReroute || (spikeActive && detected);

    if (needsReroute && t - lastRerouteT >= config.failoverDelayS) {
      const sourceRegion =
        failure.type === 'region_failure'
          ? failure.regionId
          : failure.regionId;
      displacedByGroup = {};
      if (failure.type === 'region_failure') {
        for (const g of groups) {
          if (assignment[g.id] === sourceRegion) {
            displacedByGroup[g.id] = groupDemand[g.id];
          }
        }
      } else if (failure.type === 'server_failure') {
        const target = regions.find((r) => r.config.id === failure.regionId)!;
        const effectiveCap = effectiveCapacity(target, config);
        for (const g of groups) {
          if (assignment[g.id] === sourceRegion) {
            const overflowShare = Math.max(
              0,
              (groupDemand[g.id] - effectiveCap * (g.trafficShare * scenario.totalTrafficRps * multiplier)) /
                Math.max(groupDemand[g.id], 1),
            );
            displacedByGroup[g.id] = groupDemand[g.id] * Math.min(1, overflowShare + (target.utilization > config.overloadThreshold ? 0.4 : 0));
          }
        }
      } else {
        // network / latency degradation / spike: move latency-violating share
        for (const g of groups) {
          if (assignment[g.id] !== sourceRegion) continue;
          const region = regions.find((r) => r.config.id === sourceRegion)!;
          const effLat = effectiveLatency(region, g.id);
          if (effLat > g.latencySloMs || spikeActive) {
            displacedByGroup[g.id] = groupDemand[g.id];
          }
        }
      }

      const hasDisplaced = Object.values(displacedByGroup).some((v) => v > 0);
      if (hasDisplaced) {
        const src = regions.find((r) => r.config.id === sourceRegion)!;
        const backups = regions.filter(
          (r) => r.config.id !== sourceRegion && r.health !== 'failed',
        );
        const result = decisionFor(config, regions, displacedByGroup, sourceRegion, rng);
        decision = result.decision;
        solverInfo = result.solverInfo;
        // apply decision: recompute per-region loads
        for (const g of groups) {
          if (displacedByGroup[g.id] > 0) {
            assignment[g.id] = '__displaced__';
          }
        }
        // rebuild region loads
        const newLoads: Record<string, number> = {};
        regions.forEach((r) => (newLoads[r.config.id] = 0));
        for (const g of groups) {
          if (displacedByGroup[g.id] > 0) {
            for (const alloc of decision.allocations) {
              newLoads[alloc.regionId] += displacedByGroup[g.id] * alloc.share;
            }
          } else {
            newLoads[assignment[g.id]] += groupDemand[g.id];
          }
        }
        // failed region gets zero
        if (failure.type === 'region_failure') newLoads[sourceRegion] = 0;
        else if (failure.type === 'server_failure') {
          const cap = effectiveCapacity(src, config);
          newLoads[sourceRegion] = Math.min(newLoads[sourceRegion] || 0, cap);
        }
        // apply
        regions.forEach((r) => {
          r.loadRps = newLoads[r.config.id] ?? 0;
        });
        lastRerouteT = t;
        displacedRerouted = true;
      }
    }

    // ---------- 5. per-region load -> utilization, failures, latency ----------
    let stepCost = 0;
    let stepRequests = 0;
    let stepFailed = 0;
    let stepLatencySum = 0;
    let stepLatencyCount = 0;

    for (const r of regions) {
      const cap = effectiveCapacity(r, config);
      if (failure.type === 'region_failure' && r.config.id === failure.regionId && inFailureWindow) {
        r.health = 'failed';
        r.utilization = 0;
        r.loadRps = 0;
        regionSeries.push({ t, regionId: r.config.id, utilization: 0, loadRps: 0, health: 'failed' });
        continue;
      }
      r.utilization = Math.min(1.5, r.loadRps / Math.max(cap, 1));
      if (r.utilization > config.overloadThreshold && r.health !== 'failed') r.health = 'overloaded';
      else if (r.health !== 'failed') r.health = 'healthy';
      if (r.config.id === failure.regionId && r.latencyPenalty > 1 && !inFailureWindow) {
        r.latencyPenalty = 1;
      }
      if (r.config.id === failure.regionId && r.serversUp < r.config.serverCount && !inFailureWindow) {
        r.serversUp = r.config.serverCount;
      }
      const served = Math.min(r.loadRps, cap);
      const rejected = Math.max(0, r.loadRps - cap);
      stepRequests += r.loadRps;
      stepFailed += rejected;
      const servedRatio = served / Math.max(r.loadRps, 1);
      overflowCost += (rejected === 0 ? 0 : r.loadRps - served) * 0 + served * 0;
      const overflow = Math.max(0, r.loadRps - r.config.capacityRps * 0.5);
      stepCost += (served / 1_000_000) * r.config.overflowCostPerMillion * (overflow > 0 ? 1.5 : 1);
      regionSeries.push({
        t,
        regionId: r.config.id,
        utilization: r.utilization,
        loadRps: r.loadRps,
        health: r.health,
      });
      utilizationSum[r.config.id] += r.utilization;
      utilizationSamples[r.config.id] += 1;
      utilizationPeak[r.config.id] = Math.max(utilizationPeak[r.config.id], r.utilization);
      stepFailed += rejected * servedRatio; // reject extra when degraded
      void overflow;
      void displacedRerouted;
    }

    // ---------- 6. group latency & SLO ----------
    for (const g of groups) {
      const assigned = regions.find((r) => r.config.id === assignment[g.id]);
      const gDemand = groupDemand[g.id];
      if (!assigned || assigned.health === 'failed' || assignment[g.id] === '__displaced__') {
        // displaced traffic latency handled through allocation; approximate via decision
        if (decision && decision.allocations.length) {
          let blended = 0;
          let shareSum = 0;
          for (const alloc of decision.allocations) {
            const region = regions.find((r) => r.config.id === alloc.regionId)!;
            blended += alloc.share * (effectiveLatency(region, g.id) + queueDelay(region, config));
            shareSum += alloc.share;
          }
          const lat = blended / Math.max(shareSum, 1e-9);
          groupLatency.push({ t, groupId: g.id, latency: lat, violationRate: lat > g.latencySloMs ? 1 : 0 });
          stepLatencySum += lat * gDemand;
          stepLatencyCount += gDemand;
          if (lat > g.latencySloMs) sloViolations += gDemand;
          if (lat > worstGroupLatency) worstGroupLatency = lat;
        } else if (assigned && assigned.health === 'failed') {
          stepFailed += gDemand;
          totalRequests += gDemand;
          failedRequests += gDemand;
        }
        continue;
      }
      const lat = effectiveLatency(assigned, g.id) + queueDelay(assigned, config) + rng() * 6;
      groupLatency.push({ t, groupId: g.id, latency: lat, violationRate: lat > g.latencySloMs ? 1 : 0 });
      stepLatencySum += lat * gDemand;
      stepLatencyCount += gDemand;
      latencySum += lat * gDemand;
      latencySamples += gDemand;
      latencySamplesForP95.push(lat);
      if (lat > g.latencySloMs) sloViolations += gDemand;
      if (lat > worstGroupLatency) worstGroupLatency = lat;
      totalRequests += gDemand;
    }

    metrics.push({
      t,
      totalRequests,
      failedRequests: failedRequests + stepFailed,
      successRate: 1 - (failedRequests + stepFailed) / Math.max(totalRequests, 1),
      avgLatency: latencySamples ? latencySum / latencySamples : 0,
      sloViolationRate: totalRequests ? sloViolations / totalRequests : 0,
      worstGroupLatency,
      overflowCost: overflowCost + stepCost,
    });
  }

  const finalMetrics = metrics[metrics.length - 1];
  const meanUtilization: Record<string, number> = {};
  for (const r of Object.keys(utilizationSum)) {
    meanUtilization[r] = utilizationSamples[r] ? utilizationSum[r] / utilizationSamples[r] : 0;
  }

  return {
    strategy: scenario.strategy,
    config: {
      ...config,
      regions: regions.map((r) => ({ config: r.config, serversUp: r.serversUp })),
    },
    metrics,
    regionSeries,
    groupLatency,
    events,
    totals: {
      totalRequests: finalMetrics?.totalRequests ?? 0,
      failedRequests: finalMetrics?.failedRequests ?? 0,
      avgLatency: finalMetrics?.avgLatency ?? 0,
      p95Latency: percentile(latencySamplesForP95, 0.95),
      worstGroupLatency,
      sloViolationRate: finalMetrics?.sloViolationRate ?? 0,
      recoveryTimeS:
        failureDetectedAt !== null && recoveryCompletedAt !== null
          ? recoveryCompletedAt - scenario.durationS
          : null,
      overflowCost: finalMetrics?.overflowCost ?? 0,
      meanUtilization,
      peakUtilization: utilizationPeak,
    },
  };
}

function effectiveCapacity(r: RegionRuntime, config: SimulationConfig): number {
  const base = (r.config.capacityRps * r.serversUp) / Math.max(r.config.serverCount, 1);
  return base * (r.health === 'failed' ? 0 : 1);
}

/** Congestion queueing delay grows super-linearly past the overload threshold. */
function queueDelay(r: RegionRuntime, config: SimulationConfig): number {
  if (r.utilization <= config.overloadThreshold) return 0;
  const excess = (r.utilization - config.overloadThreshold) / Math.max(1 - config.overloadThreshold, 1e-9);
  return 40 * excess * excess;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(p * sorted.length));
  return sorted[idx];
}
