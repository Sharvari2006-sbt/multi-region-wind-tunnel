import { useState } from 'react';
import { Play, Loader2 } from 'lucide-react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  CartesianGrid,
  BarChart,
  Bar,
} from 'recharts';
import { useApp } from '@/store';
import { PageHeader } from '@/components/AppShell';
import { EmptyState, StatCard } from '@/components/ui';
import type { StrategyId } from '@/simulation/types';

const STRATEGY_META: Record<StrategyId, { label: string; color: string }> = {
  fixed: { label: 'Fixed Failover', color: '#fb7185' },
  round_robin: { label: 'Round-Robin Failover', color: '#fbbf24' },
  intelligent: { label: 'Intelligent Failover', color: '#34d399' },
};

export function ComparisonPage() {
  const scenario = useApp((s) => s.scenario);
  const setScenario = useApp((s) => s.setScenario);
  const comparison = useApp((s) => s.lastComparison);
  const runComparisonNow = useApp((s) => s.runComparisonNow);
  const regions = useApp((s) => s.regions);
  const [running, setRunning] = useState(false);

  const run = async () => {
    setRunning(true);
    try {
      await runComparisonNow();
    } finally {
      setRunning(false);
    }
  };

  const rows = comparison
    ? comparison.arms.map((arm) => ({
        strategy: arm.strategy,
        failed: Math.round(arm.result.totals.failedRequests),
        avgLatency: +arm.result.totals.avgLatency.toFixed(1),
        worstLatency: +arm.result.totals.worstGroupLatency.toFixed(1),
        recovery: arm.result.totals.recoveryTimeS ?? 0,
        cost: +arm.result.totals.overflowCost.toFixed(0),
        peakUtil:
          Math.max(
            ...Object.values(arm.result.totals.peakUtilization).map((v) => v * 100),
          ) ?? 0,
      }))
    : [];

  const latencySeries = comparison
    ? comparison.arms.map((arm) => ({
        name: STRATEGY_META[arm.strategy].label,
        failed: Math.round(arm.result.totals.failedRequests),
        avgLatency: +arm.result.totals.avgLatency.toFixed(1),
        recovery: arm.result.totals.recoveryTimeS ?? 0,
        cost: +arm.result.totals.overflowCost.toFixed(0),
      }))
    : [];

  const timeline = comparison
    ? comparison.arms[0].result.metrics.map((m, i) => {
        const point: Record<string, number> = { t: m.t };
        for (const arm of comparison.arms) {
          point[STRATEGY_META[arm.strategy].label] = +arm.result.metrics[i].avgLatency.toFixed(1);
        }
        return point;
      })
    : [];

  return (
    <div>
      <PageHeader
        title="Strategy Comparison"
        subtitle="Run the identical failure scenario through Fixed, Round-Robin and Intelligent failover. Same inputs, same seed — only the strategy differs."
        actions={
          <button className="btn-primary" onClick={run} disabled={running}>
            {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            Run Comparison
          </button>
        }
      />

      <div className="card mb-6 p-4">
        <span className="card-title">Scenario (applied identically to all three arms)</span>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="label">Failure type</label>
            <select
              className="input"
              value={scenario.failureType}
              onChange={(e) => setScenario({ failureType: e.target.value as typeof scenario.failureType })}
            >
              <option value="region_failure">Complete region failure</option>
              <option value="server_failure">Server/node failure</option>
              <option value="network_failure">Network connectivity failure</option>
              <option value="traffic_spike">Sudden traffic spike</option>
              <option value="latency_degradation">Latency degradation</option>
            </select>
          </div>
          <div>
            <label className="label">Target region</label>
            <select
              className="input"
              value={scenario.targetRegionId}
              onChange={(e) => setScenario({ targetRegionId: e.target.value })}
            >
              {regions.map((r) => (
                <option key={r.config.id} value={r.config.id}>
                  {r.config.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Duration: {scenario.durationS}s</label>
            <input
              type="range"
              min={15}
              max={300}
              step={5}
              className="w-full"
              value={scenario.durationS}
              onChange={(e) => setScenario({ durationS: +e.target.value })}
            />
          </div>
          <div>
            <label className="label">Traffic: {scenario.totalTrafficRps.toLocaleString()} rps</label>
            <input
              type="range"
              min={2000}
              max={40000}
              step={1000}
              className="w-full"
              value={scenario.totalTrafficRps}
              onChange={(e) => setScenario({ totalTrafficRps: +e.target.value })}
            />
          </div>
        </div>
      </div>

      {!comparison ? (
        <EmptyState message="Run the comparison to execute all three strategies on the same scenario. Results persist to the experiment database." />
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {comparison.arms.map((arm) => {
              const meta = STRATEGY_META[arm.strategy];
              return (
                <div key={arm.strategy} className="card p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold" style={{ color: meta.color }}>
                      {meta.label}
                    </span>
                    <span className="font-mono text-xs text-slate-500">
                      {Math.round(arm.result.totals.failedRequests)} failed
                    </span>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <div className="text-slate-500">Avg latency</div>
                      <div className="font-mono text-slate-200">
                        {arm.result.totals.avgLatency.toFixed(1)} ms
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Worst group</div>
                      <div className="font-mono text-slate-200">
                        {arm.result.totals.worstGroupLatency.toFixed(0)} ms
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Recovery</div>
                      <div className="font-mono text-slate-200">
                        {arm.result.totals.recoveryTimeS ?? '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Overflow cost</div>
                      <div className="font-mono text-slate-200">
                        ${arm.result.totals.overflowCost.toFixed(0)}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="card">
            <div className="card-header">
              <span className="card-title">Average Latency Over Time (all strategies)</span>
            </div>
            <div className="p-4">
              <ResponsiveContainer width="100%" height={280}>
                <LineChart data={timeline}>
                  <CartesianGrid stroke="#1c2536" strokeDasharray="3 3" />
                  <XAxis dataKey="t" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} unit="s" />
                  <YAxis stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} unit=" ms" />
                  <Tooltip />
                  <Legend />
                  {(Object.keys(STRATEGY_META) as StrategyId[]).map((s) => (
                    <Line
                      key={s}
                      type="monotone"
                      dataKey={STRATEGY_META[s].label}
                      stroke={STRATEGY_META[s].color}
                      dot={false}
                      strokeWidth={2}
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <div className="card p-4">
              <span className="card-title">Failed Requests</span>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={latencySeries}>
                  <CartesianGrid stroke="#1c2536" strokeDasharray="3 3" />
                  <XAxis dataKey="name" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 10 }} />
                  <YAxis stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="failed" name="failed requests" radius={[4, 4, 0, 0]} fill="#fb7185" />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="card p-4">
              <span className="card-title">Recovery Time (s)</span>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={latencySeries}>
                  <CartesianGrid stroke="#1c2536" strokeDasharray="3 3" />
                  <XAxis dataKey="name" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 10 }} />
                  <YAxis stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="recovery" name="recovery (s)" radius={[4, 4, 0, 0]} fill="#38bdf8" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <span className="card-title">Detailed Metrics Table</span>
            </div>
            <table className="w-full">
              <thead>
                <tr>
                  <th className="table-head">Strategy</th>
                  <th className="table-head">Failed requests</th>
                  <th className="table-head">Avg latency</th>
                  <th className="table-head">Worst group latency</th>
                  <th className="table-head">Recovery (s)</th>
                  <th className="table-head">Overflow cost ($)</th>
                  <th className="table-head">Peak backup utilization</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.strategy} className="border-t border-navy-700/50">
                    <td className="table-cell font-medium" style={{ color: STRATEGY_META[r.strategy].color }}>
                      {STRATEGY_META[r.strategy].label}
                    </td>
                    <td className="table-cell font-mono">{r.failed.toLocaleString()}</td>
                    <td className="table-cell font-mono">{r.avgLatency} ms</td>
                    <td className="table-cell font-mono">{r.worstLatency} ms</td>
                    <td className="table-cell font-mono">{r.recovery}</td>
                    <td className="table-cell font-mono">${r.cost.toLocaleString()}</td>
                    <td className="table-cell font-mono">{r.peakUtil.toFixed(0)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card p-4">
            <span className="card-title">Per-Region Peak Utilization</span>
            <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
              {comparison.arms.map((arm) => (
                <div key={arm.strategy}>
                  <div className="mb-2 text-sm font-medium" style={{ color: STRATEGY_META[arm.strategy].color }}>
                    {STRATEGY_META[arm.strategy].label}
                  </div>
                  <div className="space-y-1 text-xs">
                    {Object.entries(arm.result.totals.peakUtilization).map(([rid, u]) => (
                      <div key={rid} className="flex justify-between">
                        <span className="text-slate-400">{rid}</span>
                        <span className={`font-mono ${u > 0.9 ? 'text-rose-400' : u > 0.7 ? 'text-amber-400' : 'text-emerald-400'}`}>
                          {(u * 100).toFixed(0)}%
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
