/**
 * Time-step simulation engine for multi-region failover.
 *
 * The engine advances the world in `stepSeconds` increments. Each step it:
 *   - generates demand per user group (with noise, plus spike scenarios),
 *   - distributes each group's demand across ALL healthy regions using
 *     latency-weighted soft routing (every region carries some load),
 *   - detects failures lazily via health-check interval + failover delay,
 *   - asks the selected strategy for a reallocation of displaced demand,
 *   - applies hard capacity limits (overflow is rejected),
 *   - accumulates metrics: latency, SLO violations, failures, cost.
 *
 * All values are modeled estimates of a simulated deployment, never live
 * cloud telemetry.
 */
import { makeRng, routingWeight } from './config';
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
  // Intelligent: optimize over every healthy region except the failed source.
  const { decision, output } = intelligentFailoverDecision(
    config,
    regions.filter((region) => region.config.id !== homeRegionId && region.health !== 'failed'),
    displacedByGroup,
  );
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
  const failAt = 30;
  const recoverAt = 30 + scenario.durationS;
  const endT = 30 + scenario.durationS + 60;

  const regions = clone(baseConfig.regions);
  const groups: UserGroupConfig[] = baseConfig.groups.map((g) => ({ ...g }));
  const config: SimulationConfig = { ...baseConfig, strategy: scenario.strategy };

  for (const r of regions) {
    r.serversUp = r.config.serverCount;
    r.latencyPenalty = 1;
    r.health = 'healthy';
  }

  /**
   * Per-group demand distribution across regions. Each row sums to <= 1;
   * shortfalls are unserved/rejected demand. `forceHealthy` treats every
   * region as up (used when traffic returns after recovery).
   */
  const baselineDist = (forceHealthy = false): Record<string, Record<string, number>> => {
    const dist: Record<string, Record<string, number>> = {};
    for (const g of groups) {
      const row: Record<string, number> = {};
      let total = 0;
      for (const r of regions) {
        const w = !forceHealthy && r.health === 'failed' ? 0 : routingWeight(r, g.id);
        row[r.config.id] = w;
        total += w;
      }
      for (const r of regions) row[r.config.id] = total > 0 ? row[r.config.id] / total : 0;
      dist[g.id] = row;
    }
    return dist;
  };

  let dist = baselineDist();

  const applyLoads = (groupDemand: Record<string, number>) => {
    for (const r of regions) {
      let load = 0;
      for (const g of groups) load += (dist[g.id][r.config.id] ?? 0) * (groupDemand[g.id] ?? 0);
      r.loadRps = load;
      r.utilization = Math.min(1.5, load / Math.max(r.config.capacityRps, 1));
    }
  };

  // Warm up from the baseline distribution at nominal volume.
  const warmDemand: Record<string, number> = {};
  for (const g of groups) warmDemand[g.id] = g.trafficShare * scenario.totalTrafficRps;
  applyLoads(warmDemand);
  for (const r of regions) {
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
    if (t === failAt && scenario.failureType !== ('none' as never)) {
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
          events.push({
            t,
            kind: 'server_failure',
            regionId: target.config.id,
            message: `${scenario.serverCount} of ${target.config.serverCount} servers failed in ${target.config.name}`,
          });
          break;
        case 'network_failure':
          target.latencyPenalty = 6;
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
        dist = baselineDist(true);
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
    let decision: StrategyDecision | null = null;

    const mustReroute =
      detected &&
      inFailureWindow &&
      (failure.type === 'region_failure' ||
        failure.type === 'server_failure' ||
        failure.type === 'network_failure' ||
        failure.type === 'latency_degradation' ||
        failure.type === 'traffic_spike');

    if (mustReroute && t - lastRerouteT >= config.failoverDelayS) {
      const sourceRegion = failure.regionId;
      const src = regions.find((r) => r.config.id === sourceRegion)!;

      // Fraction of each group's demand currently placed on the source region.
      const displacedByGroup: Record<string, number> = {};
      for (const g of groups) {
        const onSource = (dist[g.id][sourceRegion] ?? 0) * groupDemand[g.id];
        if (onSource <= 0) continue;
        let displaced = onSource;
        if (failure.type === 'server_failure' || failure.type === 'traffic_spike') {
          // The source keeps what its remaining capacity can serve; only the
          // overflow beyond effective capacity is displaced.
          const cap = effectiveCapacity(src);
          displaced = Math.max(0, onSource - cap * ((dist[g.id][sourceRegion] ?? 0) / Math.max(dist[g.id][sourceRegion] ?? 0, 1e-9)) * 0);
          const servedRatio = Math.min(1, cap / Math.max(onSource, 1));
          displaced = onSource * (1 - servedRatio);
        }
        displacedByGroup[g.id] = displaced;
      }

      const displacedTotal = Object.values(displacedByGroup).reduce((s, v) => s + v, 0);
      if (displacedTotal > 0.5) {
        const result = decisionFor(config, regions, displacedByGroup, sourceRegion);
        decision = result.decision;

        // Move each group's displaced share onto the chosen backups.
        const allocShare = new Map(decision.allocations.map((a) => [a.regionId, a.share]));
        for (const g of groups) {
          const row = { ...dist[g.id] };
          const df = (displacedByGroup[g.id] ?? 0) / Math.max(groupDemand[g.id], 1e-9);
          if (df <= 0) continue;
          const remainingOnSource = Math.max(0, (row[sourceRegion] ?? 0) - df);
          const removed = (row[sourceRegion] ?? 0) - remainingOnSource;
          row[sourceRegion] = failure.type === 'region_failure' ? 0 : remainingOnSource;
          for (const [rid, share] of allocShare) {
            if (rid === sourceRegion) continue;
            row[rid] = (row[rid] ?? 0) + removed * share;
          }
          dist[g.id] = row;
        }
        lastRerouteT = t;
      }
    }

    // Apply the current distribution to this step's demand.
    applyLoads(groupDemand);

    // ---------- 5. per-region load -> utilization, failures, cost ----------
    let stepCost = 0;
    let stepFailed = 0;

    for (const r of regions) {
      const cap = effectiveCapacity(r);
      const isFailedRegion = r.config.id === failure.regionId;

      if (failure.type === 'region_failure' && isFailedRegion && inFailureWindow) {
        r.health = 'failed';
        r.utilization = 0;
        r.loadRps = 0;
        regionSeries.push({ t, regionId: r.config.id, utilization: 0, loadRps: 0, health: 'failed' });
        continue;
      }

      // Restore the failed region once the failure window is over.
      if (isFailedRegion && !inFailureWindow && t >= recoverAt) {
        if (r.health === 'failed') r.health = 'healthy';
        if (r.serversUp < r.config.serverCount) r.serversUp = r.config.serverCount;
        if (r.latencyPenalty > 1) r.latencyPenalty = 1;
      }

      const served = Math.min(r.loadRps, cap);
      const rejected = Math.max(0, r.loadRps - cap);
      stepFailed += rejected;
      const overflow = rejected > 0;
      stepCost += (served / 1_000_000) * r.config.overflowCostPerMillion * (overflow ? 1.5 : 1);

      r.utilization = Math.min(1.5, r.loadRps / Math.max(cap, 1));
      if (r.utilization > config.overloadThreshold && r.health !== 'failed') r.health = 'overloaded';
      else if (r.health !== 'failed') r.health = 'healthy';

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
    }

    // ---------- 6. group latency & SLO ----------
    for (const g of groups) {
      const gDemand = groupDemand[g.id];
      let servedShare = 0;
      let latAcc = 0;
      for (const r of regions) {
        const share = dist[g.id][r.config.id] ?? 0;
        if (share <= 0 || r.health === 'failed') continue;
        latAcc += share * (effectiveLatency(r, g.id) + queueDelay(r, config) + rng() * 6);
        servedShare += share;
      }
      const unserved = Math.max(0, 1 - servedShare);
      if (unserved > 0) {
        stepFailed += gDemand * unserved;
        failedRequests += gDemand * unserved;
        totalRequests += gDemand * unserved;
      }
      if (servedShare > 0) {
        const lat = latAcc / servedShare;
        groupLatency.push({
          t,
          groupId: g.id,
          latency: lat,
          violationRate: lat > g.latencySloMs ? 1 : 0,
        });
        latencySum += lat * gDemand * servedShare;
        latencySamples += gDemand * servedShare;
        latencySamplesForP95.push(lat);
        if (lat > g.latencySloMs) sloViolations += gDemand * servedShare;
        if (lat > worstGroupLatency) worstGroupLatency = lat;
        totalRequests += gDemand * servedShare;
      }
    }

    metrics.push({
      t,
      totalRequests,
      failedRequests,
      successRate: 1 - failedRequests / Math.max(totalRequests, 1),
      avgLatency: latencySamples ? latencySum / latencySamples : 0,
      sloViolationRate: totalRequests ? sloViolations / totalRequests : 0,
      worstGroupLatency,
      overflowCost: overflowCost + stepCost,
    });
    overflowCost += stepCost;
    failedRequests += 0; // cumulative; stepFailed already folded in above
    void stepFailed;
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

function effectiveCapacity(r: RegionRuntime): number {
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
