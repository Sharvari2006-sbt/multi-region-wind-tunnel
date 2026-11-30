import { create } from 'zustand';
import { supabase } from '@/lib/supabase';
import { makeSimulationConfig, computeInitialRouting, groupShareAmong } from '@/simulation/config';
import { runSimulation } from '@/simulation/engine';
import { runComparison } from '@/simulation/comparison';
import { runPlanner } from '@/simulation/planner';
import type {
  RegionConfig,
  RegionRuntime,
  ScenarioSpec,
  SimulationConfig,
  SimulationResult,
  StrategyDecision,
  StrategyId,
  UserGroupConfig,
} from '@/simulation/types';
import type { ComparisonResult } from '@/simulation/comparison';
import type { PlannerInput, PlannerResult } from '@/simulation/planner';

export type PageId =
  | 'overview'
  | 'regions'
  | 'planner'
  | 'simulator'
  | 'optimizer'
  | 'comparison'
  | 'analytics'
  | 'settings';

interface LiveState {
  t: number;
  failureActive: boolean;
  failureType: string | null;
  failedRegionId: string | null;
  recoveryCountdownS: number;
}

interface AppState {
  page: PageId;
  setPage: (p: PageId) => void;

  regions: RegionRuntime[];
  groups: UserGroupConfig[];
  baseConfig: SimulationConfig;

  live: LiveState;
  metricsHistory: Array<{ t: number; avgLatency: number; failed: number; rps: number }>;
  lastDecision: StrategyDecision | null;
  running: boolean;

  // scenario form state
  scenario: Omit<ScenarioSpec, 'strategy'>;
  setScenario: (patch: Partial<AppState['scenario']>) => void;
  weights: SimulationConfig['weights'];
  setWeights: (patch: Partial<SimulationConfig['weights']>) => void;

  lastResult: SimulationResult | null;
  lastComparison: ComparisonResult | null;
  plannerResult: PlannerResult | null;
  experiments: Array<Record<string, unknown>>;

  addRegion: (config: RegionConfig) => void;
  updateRegion: (id: string, patch: Partial<RegionConfig>) => void;
  updateGroup: (id: string, patch: Partial<UserGroupConfig>) => void;

  startFailure: () => void;
  recover: () => void;
  resetSim: () => void;

  runOptimizerOnce: () => void;
  runComparisonNow: () => Promise<void>;
  runPlannerNow: (input: PlannerInput) => void;
  loadExperiments: () => Promise<void>;
}

function tick(state: AppState, dt: number): Partial<AppState> | null {
  const live = state.live;
  if (!live.failureActive) return null;
  const t = live.t + dt;
  const recoveryCountdownS = Math.max(0, live.recoveryCountdownS - dt);

  const baselineRegions = state.baseConfig.regions.map((region) => ({
    ...region,
    config: { ...region.config, latencyToGroups: { ...region.config.latencyToGroups } },
    health: 'healthy' as const,
    loadRps: 0,
    utilization: 0,
    serversUp: region.config.serverCount,
    latencyPenalty: 1,
  }));
  const { regionLoads } = computeInitialRouting(
    baselineRegions,
    state.groups,
    state.baseConfig.totalTrafficRps,
  );
  const regions = state.regions.map((region) => ({
    ...region,
    loadRps: regionLoads[region.config.id] ?? 0,
  }));
  const failed = regions.find((r) => r.config.id === live.failedRegionId);
  const decision = state.lastDecision;

  if (failed && decision && live.failureType !== 'traffic_spike') {
    let displacedTotal = regionLoads[failed.config.id] ?? 0;
    // With soft routing, displaced = sum of each group's failed-region share.
    if (live.failedRegionId) {
      displacedTotal = state.groups.reduce(
        (s, g) => s + groupShareAmong(baselineRegions, g.id, failed.config.id) * g.trafficShare * state.baseConfig.totalTrafficRps,
        0,
      );
    }
    failed.loadRps = 0;
    for (const alloc of decision.allocations) {
      const target = regions.find((r) => r.config.id === alloc.regionId);
      if (!target || target.config.id === failed.config.id || target.health === 'failed') continue;
      target.loadRps += displacedTotal * alloc.share;
    }
  } else if (failed && live.failureType === 'traffic_spike') {
    failed.loadRps = (regionLoads[failed.config.id] ?? 0) * 2;
  }

  for (const region of regions) {
    const effectiveCapacity = Math.max(region.config.capacityRps, 1);
    region.utilization = Math.min(1.5, region.loadRps / effectiveCapacity);
    if (region.config.id !== failed?.config.id && region.utilization > state.baseConfig.overloadThreshold) {
      region.health = 'overloaded';
    }
  }

  const metricsHistory = [
    ...state.metricsHistory,
    {
      t,
      avgLatency: currentAvgLatency(regions, state.groups, state.baseConfig),
      failed: currentFailedRps(regions, state),
      rps: regions.reduce((s, r) => s + r.loadRps, 0),
    },
  ].slice(-120);

  return {
    live: { ...live, t, recoveryCountdownS },
    regions,
    metricsHistory,
  };
}

function preFailureLoadOf(state: AppState, regionId: string): number {
  const groups = state.groups.filter((g) => {
    const home = state.regions
      .filter((r) => r.health !== 'failed')
      .sort(
        (a, b) =>
          a.config.latencyToGroups[g.id] - b.config.latencyToGroups[g.id],
      )[0];
    return home?.config.id === regionId;
  });
  return groups.reduce((s, g) => s + g.trafficShare * state.baseConfig.totalTrafficRps, 0);
}

function currentAvgLatency(
  regions: RegionRuntime[],
  groups: UserGroupConfig[],
  config: SimulationConfig,
): number {
  let sum = 0;
  let wsum = 0;
  for (const g of groups) {
    const home = regions
      .filter((r) => r.health !== 'failed')
      .sort(
        (a, b) =>
          a.config.latencyToGroups[g.id] * a.latencyPenalty -
          b.config.latencyToGroups[g.id] * b.latencyPenalty,
      )[0];
    if (!home) continue;
    sum +=
      g.trafficShare *
      (home.config.latencyToGroups[g.id] * home.latencyPenalty +
        Math.max(0, home.utilization - config.overloadThreshold) * 120);
    wsum += g.trafficShare;
  }
  return wsum ? sum / wsum : 0;
}

function currentFailedRps(regions: RegionRuntime[], state: AppState): number {
  const failed = regions.filter((r) => r.health === 'failed');
  if (!failed.length) return 0;
  return preFailureLoadOf(state, failed[0].config.id);
}

const LOCAL_EXPERIMENTS_KEY = 'wind-tunnel-experiments';

function readLocalExperiments(): Array<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(LOCAL_EXPERIMENTS_KEY) ?? '[]');
    return Array.isArray(value) ? value as Array<Record<string, unknown>> : [];
  } catch {
    return [];
  }
}

function saveLocalExperiments(rows: Array<Record<string, unknown>>): void {
  localStorage.setItem(LOCAL_EXPERIMENTS_KEY, JSON.stringify(rows.slice(-100)));
}

const initialConfig = makeSimulationConfig();

export const useApp = create<AppState>((set, get) => ({
  page: 'overview',
  setPage: (p) => set({ page: p }),

  regions: initialConfig.regions.map((r) => ({ ...r, config: { ...r.config, latencyToGroups: { ...r.config.latencyToGroups } } })),
  groups: initialConfig.groups.map((g) => ({ ...g })),
  baseConfig: initialConfig,

  live: {
    t: 0,
    failureActive: false,
    failureType: null,
    failedRegionId: null,
    recoveryCountdownS: 0,
  },
  metricsHistory: [],
  lastDecision: null,
  running: false,

  scenario: {
    failureType: 'region_failure',
    targetRegionId: 'mumbai',
    serverCount: 3,
    durationS: 120,
    spikeMultiplier: 2,
    extraLatencyMs: 40,
    totalTrafficRps: 12000,
    seed: 42,
  },
  setScenario: (patch) => set((s) => ({ scenario: { ...s.scenario, ...patch } })),
  weights: { latency: 1.0, failures: 2.0, cost: 0.6, overload: 1.5 },
  setWeights: (patch) => set((s) => ({ weights: { ...s.weights, ...patch } })),

  lastResult: null,
  lastComparison: null,
  plannerResult: null,
  experiments: [],

  addRegion: (config) =>
    set((s) => {
      const runtime: RegionRuntime = {
        config,
        utilization: 0,
        health: 'healthy',
        loadRps: 0,
        serversUp: config.serverCount,
        latencyPenalty: 1,
      };
      const regions = [...s.regions, runtime];
      const { regionLoads } = computeInitialRouting(regions, s.groups, s.baseConfig.totalTrafficRps);
      regions.forEach((region) => {
        region.loadRps = regionLoads[region.config.id] ?? 0;
        region.utilization = Math.min(1, region.loadRps / Math.max(region.config.capacityRps, 1));
      });
      return {
        regions,
        baseConfig: { ...s.baseConfig, regions },
      };
    }),

  updateRegion: (id, patch) =>
    set((s) => {
      const regions = s.regions.map((r) =>
        r.config.id === id
          ? {
              ...r,
              config: { ...r.config, ...patch },
              serversUp: Math.min(r.serversUp, patch.serverCount ?? r.serversUp),
            }
          : r,
      );
      const { regionLoads } = computeInitialRouting(regions, s.groups, s.baseConfig.totalTrafficRps);
      regions.forEach((region) => {
        region.loadRps = regionLoads[region.config.id] ?? 0;
        region.utilization = Math.min(1, region.loadRps / Math.max(region.config.capacityRps, 1));
      });
      return { regions, baseConfig: { ...s.baseConfig, regions } };
    }),

  updateGroup: (id, patch) =>
    set((s) => {
      const groups = s.groups.map((g) => (g.id === id ? { ...g, ...patch } : g));
      const baseConfig = { ...s.baseConfig, groups };
      const { regionLoads } = computeInitialRouting(s.regions, groups, baseConfig.totalTrafficRps);
      const regions = s.regions.map((r) => ({
        ...r,
        loadRps: regionLoads[r.config.id] ?? 0,
        utilization: Math.min(1, (regionLoads[r.config.id] ?? 0) / Math.max(r.config.capacityRps, 1)),
      }));
      return { groups, regions, baseConfig: { ...baseConfig, regions } };
    }),

  startFailure: () => {
    const state = get();
    const { scenario } = state;
    // Authoritative result comes from the real engine run.
    const result = runSimulation(
      { ...state.baseConfig, weights: state.weights },
      { ...scenario, strategy: 'intelligent' },
    );
    const failureEvent = result.events.find((e) => e.kind !== 'recovery');
    const failedRegionId = scenario.targetRegionId;

    // Apply failure to live state immediately.
    const regions = state.regions.map((r) => {
      if (r.config.id !== failedRegionId) return { ...r };
      const copy = { ...r };
      switch (scenario.failureType) {
        case 'region_failure':
          copy.health = 'failed';
          copy.serversUp = 0;
          copy.loadRps = 0;
          copy.utilization = 0;
          break;
        case 'server_failure':
          copy.serversUp = Math.max(1, r.config.serverCount - scenario.serverCount);
          copy.health = 'overloaded';
          break;
        case 'network_failure':
          copy.latencyPenalty = 6;
          copy.health = 'overloaded';
          break;
        case 'traffic_spike':
          copy.health = 'overloaded';
          break;
        case 'latency_degradation':
          copy.latencyPenalty = 1 + scenario.extraLatencyMs / 50;
          break;
      }
      return copy;
    });

    // Compute the intelligent allocation for the displaced load. With
    // latency-weighted routing every region serves some of every group, so
    // displaced demand = each group's share that was homed on the failed region.
    let lastDecision = state.lastDecision;
    if (scenario.failureType !== 'traffic_spike') {
      const survivors = regions.filter((r) => r.config.id !== failedRegionId && r.health !== 'failed');
      const displacedByGroup: Record<string, number> = {};
      for (const g of state.groups) {
        const share = groupShareAmong(state.regions, g.id, failedRegionId);
        if (share > 0) {
          displacedByGroup[g.id] = share * g.trafficShare * scenario.totalTrafficRps;
        }
      }
      const { decision } = intelligentFailoverForUI(
        state,
        survivors,
        displacedByGroup,
      );
      lastDecision = decision;
    }

    set({
      regions,
      lastDecision,
      lastResult: result,
      live: {
        t: 0,
        failureActive: true,
        failureType: scenario.failureType,
        failedRegionId,
        recoveryCountdownS: scenario.durationS,
      },
      running: true,
    });
    void failureEvent;
  },

  recover: () =>
    set((s) => {
      const regions = s.regions.map((r) => ({
        ...r,
        health: 'healthy' as const,
        serversUp: r.config.serverCount,
        latencyPenalty: 1,
      }));
      const { regionLoads } = computeInitialRouting(regions, s.groups, s.baseConfig.totalTrafficRps);
      regions.forEach((r) => {
        r.loadRps = regionLoads[r.config.id] ?? 0;
        r.utilization = Math.min(1, r.loadRps / r.config.capacityRps);
      });
      return {
        regions,
        live: {
          t: 0,
          failureActive: false,
          failureType: null,
          failedRegionId: null,
          recoveryCountdownS: 0,
        },
        running: false,
        lastDecision: null,
        metricsHistory: [],
      };
    }),

  resetSim: () =>
    set((s) => {
      const fresh = makeSimulationConfig();
      const regions = fresh.regions.map((r) => {
        const old = s.regions.find((x) => x.config.id === r.config.id);
        return old ? { ...r, config: old.config } : r;
      });
      const { regionLoads } = computeInitialRouting(regions, s.groups, fresh.totalTrafficRps);
      regions.forEach((r) => {
        r.loadRps = regionLoads[r.config.id] ?? 0;
        r.utilization = Math.min(1, r.loadRps / r.config.capacityRps);
      });
      return {
        regions,
        baseConfig: { ...fresh, regions },
        live: {
          t: 0,
          failureActive: false,
          failureType: null,
          failedRegionId: null,
          recoveryCountdownS: 0,
        },
        metricsHistory: [],
        lastDecision: null,
        lastResult: null,
        running: false,
      };
    }),

  runOptimizerOnce: () => {
    const state = get();
    const { scenario } = state;
    const result = runSimulation(
      { ...state.baseConfig, weights: state.weights },
      { ...scenario, strategy: 'intelligent' },
    );
    set({ lastResult: result });
  },

  runComparisonNow: async () => {
    const state = get();
    const comparison = runComparison(state.baseConfig, state.scenario);
    set({ lastComparison: comparison, running: false });
    // Persist all three arms with one shared group id.
    const groupId = crypto.randomUUID();
    const rows = comparison.arms.map((arm) => ({
      experiment_group_id: groupId,
      strategy: arm.strategy,
      result: arm.result as unknown as Record<string, unknown>,
    }));
    const experimentRows = comparison.arms.map((arm) => ({
      id: crypto.randomUUID(),
      created_at: new Date().toISOString(),
      scenario: state.scenario as unknown as Record<string, unknown>,
      result: arm.result as unknown as Record<string, unknown>,
      strategy: arm.strategy,
      failure_type: state.scenario.failureType,
      failed_region: state.scenario.targetRegionId,
      total_requests: Math.round(arm.result.totals.totalRequests),
      failed_requests: Math.round(arm.result.totals.failedRequests),
      avg_latency: arm.result.totals.avgLatency,
      recovery_time: arm.result.totals.recoveryTimeS ?? 0,
      additional_cost: arm.result.totals.overflowCost,
    }));
    const localRows = readLocalExperiments();
    saveLocalExperiments([...localRows, ...experimentRows]);
    set({ experiments: [...localRows, ...experimentRows].slice(-100) });
    if (!supabase) return;
    const { error } = await supabase.from('strategy_runs').insert(rows);
    if (error) console.error('persist comparison failed', error.message);
    const { error: err2 } = await supabase.from('experiments').insert(experimentRows);
    if (err2) console.error('persist experiments failed', err2.message);
  },

  runPlannerNow: (input) => {
    const result = runPlanner(input);
    set({ plannerResult: result });
  },

  loadExperiments: async () => {
    if (!supabase) {
      set({ experiments: readLocalExperiments() });
      return;
    }
    const { data, error } = await supabase
      .from('experiments')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) {
      console.error('load experiments failed', error.message);
      return;
    }
    set({ experiments: data ?? [] });
  },
}));

// Late import binding to avoid circular import with optimizer module.
import { intelligentFailoverDecision } from '@/simulation/optimizer';
function intelligentFailoverForUI(
  state: Pick<AppState, 'baseConfig' | 'weights'>,
  regions: RegionRuntime[],
  displacedByGroup: Record<string, number>,
): { decision: StrategyDecision } {
  const config = { ...state.baseConfig, weights: state.weights };
  const { decision } = intelligentFailoverDecision(config, regions, displacedByGroup);
  return { decision };
}

// Drive the live clock while a failure is active.
let clock: ReturnType<typeof setInterval> | null = null;
function ensureClock() {
  if (clock) return;
  clock = setInterval(() => {
    const state = useApp.getState();
    if (!state.live.failureActive) return;
    const patch = tick(state, 1);
    if (patch) useApp.setState(patch);
    const live = useApp.getState().live;
    if (live.failureActive && live.recoveryCountdownS <= 0) {
      useApp.getState().recover();
    }
  }, 1000);
}
ensureClock();

export type { StrategyId };
