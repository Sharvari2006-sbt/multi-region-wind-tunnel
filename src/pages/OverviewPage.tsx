import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  CartesianGrid,
} from 'recharts';
import { useApp } from '@/store';
import { PageHeader } from '@/components/AppShell';
import { StatCard, UtilBar, HealthBadge } from '@/components/ui';
import { RegionTopology } from '@/components/RegionTopology';
import { useEffect } from 'react';

const COLORS = ['#22d3ee', '#38bdf8', '#34d399', '#fbbf24', '#fb7185'];

export function OverviewPage() {
  const regions = useApp((s) => s.regions);
  const groups = useApp((s) => s.groups);
  const baseConfig = useApp((s) => s.baseConfig);
  const live = useApp((s) => s.live);
  const metricsHistory = useApp((s) => s.metricsHistory);
  const setPage = useApp((s) => s.setPage);
  const loadExperiments = useApp((s) => s.loadExperiments);

  useEffect(() => {
    void loadExperiments();
  }, [loadExperiments]);

  const healthy = regions.filter((r) => r.health === 'healthy').length;
  const failed = regions.filter((r) => r.health === 'failed').length;
  const totalRps = regions.reduce((s, r) => s + r.loadRps, 0);
  const totalCost = regions.reduce((s, r) => s + r.config.monthlyCost, 0);

  const distData = regions.map((r) => ({ name: r.config.name, value: Math.round(r.loadRps) }));
  const utilData = regions.map((r) => ({
    name: r.config.name,
    utilization: +(r.utilization * 100).toFixed(1),
  }));
  const latencyTrend = metricsHistory.map((m) => ({
    t: m.t,
    latency: +m.avgLatency.toFixed(1),
  }));

  return (
    <div>
      <PageHeader
        title="Overview"
        subtitle="Simulated multi-region deployment status. All values are modeled estimates from the wind-tunnel engine, not live cloud telemetry."
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-6">
        <StatCard label="Total Regions" value={String(regions.length)} />
        <StatCard label="Healthy" value={String(healthy)} tone="success" />
        <StatCard label="Failed" value={String(failed)} tone={failed ? 'danger' : 'default'} />
        <StatCard label="Active Traffic" value={`${Math.round(totalRps).toLocaleString()} rps`} tone="accent" />
        <StatCard
          label="Avg Latency"
          value={`${(metricsHistory.at(-1)?.avgLatency ?? 0).toFixed(0)} ms`}
          sub="current simulated average"
        />
        <StatCard label="Monthly Cost" value={`$${totalCost.toLocaleString()}`} sub="all regions combined" />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="card xl:col-span-2">
          <div className="card-header">
            <span className="card-title">Global Region Topology</span>
            <span className="text-xs text-slate-500">click a region to manage it</span>
          </div>
          <div className="p-4">
            <RegionTopology regions={regions} onSelect={() => setPage('regions')} />
          </div>
        </div>
        <div className="card">
          <div className="card-header">
            <span className="card-title">Live Request Distribution</span>
          </div>
          <div className="p-4">
            {totalRps > 0 ? (
              <ResponsiveContainer width="100%" height={256}>
                <PieChart>
                  <Pie data={distData} dataKey="value" nameKey="name" innerRadius={55} outerRadius={90} paddingAngle={2}>
                    {distData.map((_, i) => (
                      <Cell key={i} fill={COLORS[i % COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(v) => `${Number(v).toLocaleString()} rps`} />
                  <Legend />
                </PieChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-64 items-center justify-center text-sm text-slate-500">
                No traffic routed — trigger a failure in the simulator to see redistribution.
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="card xl:col-span-2">
          <div className="card-header">
            <span className="card-title">Average Latency Trend</span>
            <span className="text-xs text-slate-500">simulated seconds</span>
          </div>
          <div className="p-4">
            {latencyTrend.length ? (
              <ResponsiveContainer width="100%" height={220}>
                <LineChart data={latencyTrend}>
                  <CartesianGrid stroke="#1c2536" strokeDasharray="3 3" />
                  <XAxis dataKey="t" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                  <YAxis stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} unit=" ms" />
                  <Tooltip />
                  <Line type="monotone" dataKey="latency" stroke="#22d3ee" strokeWidth={2} dot={false} name="avg latency (ms)" />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-52 items-center justify-center text-sm text-slate-500">
                Latency trend appears here while a failure simulation runs.
              </div>
            )}
          </div>
        </div>
        <div className="card">
          <div className="card-header">
            <span className="card-title">Region Utilization</span>
          </div>
          <div className="space-y-4 p-4">
            {regions.map((r) => (
              <div key={r.config.id}>
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-sm text-slate-300">{r.config.name}</span>
                  <HealthBadge health={r.health} />
                </div>
                <UtilBar value={r.utilization} threshold={baseConfig.overloadThreshold} />
                <div className="mt-1 flex justify-between font-mono text-xs text-slate-500">
                  <span>{Math.round(r.loadRps).toLocaleString()} rps</span>
                  <span>{(r.utilization * 100).toFixed(0)}% of {r.config.capacityRps.toLocaleString()}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div className="card">
          <div className="card-header">
            <span className="card-title">User Groups</span>
            <button className="btn-ghost !py-1 !px-2 text-xs" onClick={() => setPage('planner')}>
              Configure in planner
            </button>
          </div>
          <table className="w-full">
            <thead>
              <tr>
                <th className="table-head">Group</th>
                <th className="table-head">Traffic share</th>
                <th className="table-head">Latency SLO</th>
                <th className="table-head">Critical share</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.id} className="border-t border-navy-700/50">
                  <td className="table-cell">{g.name}</td>
                  <td className="table-cell">{(g.trafficShare * 100).toFixed(0)}%</td>
                  <td className="table-cell">{g.latencySloMs} ms</td>
                  <td className="table-cell">{(g.criticalShare * 100).toFixed(0)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="card">
          <div className="card-header">
            <span className="card-title">Recent Failure Events</span>
          </div>
          <div className="p-4">
            {live.failureActive ? (
              <ul className="space-y-2 text-sm">
                <li className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-rose-500" />
                  <span className="text-slate-300">
                    {live.failureType} on {regions.find((r) => r.config.id === live.failedRegionId)?.config.name ?? '—'} · {live.recoveryCountdownS}s to auto-recovery
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-amber-500" />
                  <span className="text-slate-400">
                    Failover decision: {useApp.getState().lastDecision?.allocations.length ?? 0} backup region(s) selected
                  </span>
                </li>
              </ul>
            ) : (
              <div className="text-sm text-slate-500">
                No failure events yet. Open the Failure Simulator to inject one.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
