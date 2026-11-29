import { useMemo } from 'react';
import { BrainCircuit, Play } from 'lucide-react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
} from 'recharts';
import { useApp } from '@/store';
import { PageHeader } from '@/components/AppShell';
import { EmptyState, StatCard } from '@/components/ui';
import { intelligentFailoverDecision } from '@/simulation/optimizer';
import type { RegionRuntime } from '@/simulation/types';

export function OptimizerPage() {
  const regions = useApp((s) => s.regions);
  const groups = useApp((s) => s.groups);
  const baseConfig = useApp((s) => s.baseConfig);
  const weights = useApp((s) => s.weights);
  const setWeights = useApp((s) => s.setWeights);
  const live = useApp((s) => s.live);
  const scenario = useApp((s) => s.scenario);
  const runOptimizerOnce = useApp((s) => s.runOptimizerOnce);
  const lastResult = useApp((s) => s.lastResult);

  const failedRegion = regions.find((r) => r.config.id === live.failedRegionId);
  const homeRegionId = scenario.targetRegionId;

  const displacedByGroup = useMemo(() => {
    const out: Record<string, number> = {};
    for (const g of groups) {
      const home = regions
        .filter((r) => r.health !== 'failed')
        .sort((a, b) => a.config.latencyToGroups[g.id] - b.config.latencyToGroups[g.id])[0];
      if (home?.config.id === homeRegionId) {
        out[g.id] = g.trafficShare * scenario.totalTrafficRps;
      }
    }
    return out;
  }, [regions, groups, homeRegionId, scenario.totalTrafficRps]);

  const analysis = useMemo(() => {
    if (Object.values(displacedByGroup).every((v) => v === 0)) return null;
    const simulated: RegionRuntime[] = regions.map((r) => ({ ...r }));
    const failed = simulated.find((r) => r.config.id === homeRegionId);
    if (failed) {
      failed.utilization = 1.5;
    }
    return intelligentFailoverDecision(
      { ...baseConfig, weights },
      simulated.filter((r) => r.config.id !== homeRegionId),
      displacedByGroup,
    );
  }, [regions, baseConfig, weights, displacedByGroup, homeRegionId]);

  return (
    <div>
      <PageHeader
        title="Failover Optimizer"
        subtitle="Capacity-aware and user-impact-aware traffic redistribution: real constrained optimization, executed on every run."
        actions={
          <button className="btn-primary" onClick={runOptimizerOnce}>
            <Play className="h-4 w-4" /> Run Optimizer
          </button>
        }
      />

      {!analysis ? (
        <EmptyState message="No displaced traffic under the current scenario. Configure a failure in the Failure Simulator first." />
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="Failed region" value={failedRegion?.config.name ?? '—'} tone="danger" />
            <StatCard
              label="Displaced traffic"
              value={`${Math.round(Object.values(displacedByGroup).reduce((s, v) => s + v, 0)).toLocaleString()} rps`}
              tone="accent"
            />
            <StatCard label="Solver iterations" value={String(analysis.output.iterationsUsed)} />
            <StatCard label="Objective value" value={analysis.output.objective.toFixed(3)} sub="lower is better" />
          </div>

          <div className="card p-4">
            <div className="flex items-center gap-2">
              <BrainCircuit className="h-5 w-5 text-accent" />
              <span className="card-title">Algorithm Decision</span>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-slate-300">{analysis.decision.rationale}</p>
            <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Objective function (minimised)
                </h4>
                <pre className="overflow-x-auto rounded-md border border-navy-700 bg-navy-950 p-3 font-mono text-xs leading-relaxed text-slate-300">
{`J(x) = w_lat · Σ_g p_g Σ_r x[g][r]·L(g,r)/SLO_g
     + w_ovl · Σ_r ((load_r − cap_r)/cap_r)²   [if load > cap]
     + w_fai · rejectedDemand / totalDemand
     + w_cst · overflowCost(x)

subject to:
  Σ_r x[g][r] = 1            (all demand placed)
  Σ_g d_g·x[g][r] ≤ cap_r    (hard capacity)`}
                </pre>
                <p className="mt-2 text-xs text-slate-500">
                  Solved with projected gradient descent + water-filling capacity projection.
                  Current weights: latency {weights.latency}, failures {weights.failures}, cost {weights.cost}, overload {weights.overload}.
                </p>
              </div>
              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Weight tuning</h4>
                <div className="space-y-3">
                  {(['latency', 'failures', 'cost', 'overload'] as const).map((k) => (
                    <div key={k}>
                      <label className="label capitalize">{k}: {weights[k].toFixed(1)}</label>
                      <input
                        type="range"
                        min={0}
                        max={4}
                        step={0.1}
                        className="w-full"
                        value={weights[k]}
                        onChange={(e) => setWeights({ [k]: +e.target.value })}
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="card p-4">
            <span className="card-title">Backup Region Allocation</span>
            <table className="mt-4 w-full">
              <thead>
                <tr>
                  <th className="table-head">Region</th>
                  <th className="table-head">Traffic share</th>
                  <th className="table-head">Predicted latency</th>
                  <th className="table-head">Overload risk</th>
                  <th className="table-head">Why selected</th>
                </tr>
              </thead>
              <tbody>
                {analysis.decision.details.map((d) => (
                  <tr key={d.regionId} className="border-t border-navy-700/50">
                    <td className="table-cell font-medium">
                      {regions.find((r) => r.config.id === d.regionId)?.config.name ?? d.regionId}
                    </td>
                    <td className="table-cell font-mono">{(d.share * 100).toFixed(1)}%</td>
                    <td className="table-cell font-mono">{d.predictedLatency.toFixed(0)} ms</td>
                    <td className="table-cell font-mono">
                      <span className={d.overloadRisk > 1 ? 'text-rose-400' : d.overloadRisk > 0.8 ? 'text-amber-400' : 'text-emerald-400'}>
                        {(d.overloadRisk * 100).toFixed(0)}%
                      </span>
                    </td>
                    <td className="table-cell text-xs text-slate-400">{d.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <div className="card">
              <div className="card-header">
                <span className="card-title">Solver Convergence</span>
                <span className="text-xs text-slate-500">objective value per iteration</span>
              </div>
              <div className="p-4">
                <ResponsiveContainer width="100%" height={220}>
                  <LineChart
                    data={analysis.output.objectiveTrace.map((v, i) => ({ it: i, obj: +v.toFixed(4) }))}
                  >
                    <CartesianGrid stroke="#1c2536" strokeDasharray="3 3" />
                    <XAxis dataKey="it" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                    <YAxis stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                    <Tooltip />
                    <Line type="monotone" dataKey="obj" name="objective" stroke="#22d3ee" dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div className="card">
              <div className="card-header">
                <span className="card-title">User-Group Impact</span>
              </div>
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="table-head">Group</th>
                    <th className="table-head">Displaced (rps)</th>
                    <th className="table-head">Latency SLO</th>
                    <th className="table-head">Priority weight</th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => (
                    <tr key={g.id} className="border-t border-navy-700/50">
                      <td className="table-cell">{g.name}</td>
                      <td className="table-cell font-mono">
                        {Math.round(displacedByGroup[g.id] ?? 0).toLocaleString()}
                      </td>
                      <td className="table-cell font-mono">{g.latencySloMs} ms</td>
                      <td className="table-cell font-mono">
                        {(1 + g.criticalShare / Math.max(weights.failures, 0.05)).toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {lastResult && (
            <div className="card">
              <div className="card-header">
                <span className="card-title">Last Full Simulation Run (intelligent strategy)</span>
                <span className="text-xs text-slate-500">
                  {lastResult.totals.failedRequests.toFixed(0)} failed requests · recovery{' '}
                  {lastResult.totals.recoveryTimeS ?? '—'}s
                </span>
              </div>
              <div className="p-4">
                <ResponsiveContainer width="100%" height={220}>
                  <LineChart
                    data={lastResult.metrics.map((m) => ({
                      t: m.t,
                      latency: +m.avgLatency.toFixed(1),
                      failures: +m.failedRequests.toFixed(0),
                    }))}
                  >
                    <CartesianGrid stroke="#1c2536" strokeDasharray="3 3" />
                    <XAxis dataKey="t" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                    <YAxis yAxisId="l" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                    <YAxis yAxisId="r" orientation="right" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                    <Tooltip />
                    <Legend />
                    <Line yAxisId="l" type="monotone" dataKey="latency" name="avg latency (ms)" stroke="#22d3ee" dot={false} />
                    <Line yAxisId="r" type="monotone" dataKey="failures" name="cumulative failed" stroke="#fb7185" dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
