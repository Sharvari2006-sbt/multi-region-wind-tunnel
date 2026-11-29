import { useApp } from '@/store';
import { PageHeader } from '@/components/AppShell';
import { StatCard, UtilBar, HealthBadge } from '@/components/ui';
import { RegionTopology } from '@/components/RegionTopology';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  CartesianGrid,
} from 'recharts';

export function SimulatorPage() {
  const regions = useApp((s) => s.regions);
  const scenario = useApp((s) => s.scenario);
  const setScenario = useApp((s) => s.setScenario);
  const live = useApp((s) => s.live);
  const startFailure = useApp((s) => s.startFailure);
  const recover = useApp((s) => s.recover);
  const lastDecision = useApp((s) => s.lastDecision);
  const metricsHistory = useApp((s) => s.metricsHistory);

  const trendData = metricsHistory.map((m) => ({
    t: m.t,
    latency: +m.avgLatency.toFixed(1),
    failed: +m.failed.toFixed(0),
    rps: Math.round(m.rps),
  }));

  return (
    <div>
      <PageHeader
        title="Failure Simulator"
        subtitle="Inject failures into the simulated deployment and watch traffic redistribution happen in real time."
        actions={
          live.failureActive ? (
            <button className="btn-danger" onClick={recover}>
              Recover Region
            </button>
          ) : (
            <button className="btn-primary" onClick={startFailure}>
              Start Simulation
            </button>
          )
        }
      />

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="card p-4">
          <span className="card-title">Scenario Configuration</span>
          <div className="mt-4 space-y-4">
            <div>
              <label className="label">Failure type</label>
              <select
                className="input"
                value={scenario.failureType}
                onChange={(e) => setScenario({ failureType: e.target.value as typeof scenario.failureType })}
                disabled={live.failureActive}
              >
                <option value="region_failure">Complete region failure</option>
                <option value="server_failure">Server/node failure</option>
                <option value="network_failure">Network connectivity failure</option>
                <option value="traffic_spike">Sudden traffic spike</option>
                <option value="latency_degradation">Inter-region latency degradation</option>
              </select>
            </div>
            <div>
              <label className="label">Target region</label>
              <select
                className="input"
                value={scenario.targetRegionId}
                onChange={(e) => setScenario({ targetRegionId: e.target.value })}
                disabled={live.failureActive}
              >
                {regions.map((r) => (
                  <option key={r.config.id} value={r.config.id}>
                    {r.config.name}
                  </option>
                ))}
              </select>
            </div>
            {scenario.failureType === 'server_failure' && (
              <div>
                <label className="label">Servers to fail: {scenario.serverCount}</label>
                <input
                  type="range"
                  min={1}
                  max={regions.find((r) => r.config.id === scenario.targetRegionId)?.config.serverCount ?? 10}
                  className="w-full"
                  value={scenario.serverCount}
                  onChange={(e) => setScenario({ serverCount: +e.target.value })}
                  disabled={live.failureActive}
                />
              </div>
            )}
            <div>
              <label className="label">Failure duration: {scenario.durationS}s</label>
              <input
                type="range"
                min={15}
                max={300}
                step={5}
                className="w-full"
                value={scenario.durationS}
                onChange={(e) => setScenario({ durationS: +e.target.value })}
                disabled={live.failureActive}
              />
            </div>
            <div>
              <label className="label">Traffic volume: {scenario.totalTrafficRps.toLocaleString()} rps</label>
              <input
                type="range"
                min={2000}
                max={40000}
                step={1000}
                className="w-full"
                value={scenario.totalTrafficRps}
                onChange={(e) => setScenario({ totalTrafficRps: +e.target.value })}
                disabled={live.failureActive}
              />
            </div>
            {scenario.failureType === 'traffic_spike' && (
              <div>
                <label className="label">Spike multiplier: x{scenario.spikeMultiplier}</label>
                <input
                  type="range"
                  min={1.2}
                  max={4}
                  step={0.1}
                  className="w-full"
                  value={scenario.spikeMultiplier}
                  onChange={(e) => setScenario({ spikeMultiplier: +e.target.value })}
                  disabled={live.failureActive}
                />
              </div>
            )}
            {scenario.failureType === 'latency_degradation' && (
              <div>
                <label className="label">Extra latency: +{scenario.extraLatencyMs} ms</label>
                <input
                  type="range"
                  min={10}
                  max={200}
                  step={5}
                  className="w-full"
                  value={scenario.extraLatencyMs}
                  onChange={(e) => setScenario({ extraLatencyMs: +e.target.value })}
                  disabled={live.failureActive}
                />
              </div>
            )}
          </div>
        </div>

        <div className="xl:col-span-2 space-y-4">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard
              label="Sim status"
              value={live.failureActive ? 'Failing' : 'Steady'}
              tone={live.failureActive ? 'danger' : 'success'}
            />
            <StatCard
              label="Auto-recovery in"
              value={live.failureActive ? `${live.recoveryCountdownS}s` : '—'}
            />
            <StatCard
              label="Routed traffic"
              value={`${Math.round(regions.reduce((s, r) => s + r.loadRps, 0)).toLocaleString()} rps`}
              tone="accent"
            />
            <StatCard
              label="Backup regions used"
              value={String(lastDecision?.allocations.length ?? 0)}
            />
          </div>

          <div className="card">
            <div className="card-header">
              <span className="card-title">Topology</span>
              <span className="text-xs text-slate-500">node color = health · % = utilization</span>
            </div>
            <div className="p-4">
              <RegionTopology regions={regions} />
            </div>
          </div>
        </div>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div className="card">
          <div className="card-header">
            <span className="card-title">Live Metrics</span>
            <span className="text-xs text-slate-500">simulated — sampled every second</span>
          </div>
          <div className="p-4">
            {trendData.length ? (
              <ResponsiveContainer width="100%" height={240}>
                <LineChart data={trendData}>
                  <CartesianGrid stroke="#1c2536" strokeDasharray="3 3" />
                  <XAxis dataKey="t" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                  <YAxis yAxisId="l" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                  <YAxis yAxisId="r" orientation="right" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                  <Tooltip />
                  <Legend />
                  <Line yAxisId="l" type="monotone" dataKey="latency" name="avg latency (ms)" stroke="#22d3ee" dot={false} />
                  <Line yAxisId="r" type="monotone" dataKey="rps" name="routed rps" stroke="#34d399" dot={false} />
                  <Line yAxisId="r" type="monotone" dataKey="failed" name="failed rps" stroke="#fb7185" dot={false} />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-56 items-center justify-center text-sm text-slate-500">
                Start a failure to see live metrics.
              </div>
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <span className="card-title">Region Status</span>
          </div>
          <div className="space-y-3 p-4">
            {regions.map((r) => (
              <div key={r.config.id}>
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-sm text-slate-300">{r.config.name}</span>
                  <HealthBadge health={r.health} />
                </div>
                <UtilBar value={r.utilization} />
                <div className="mt-1 flex justify-between font-mono text-xs text-slate-500">
                  <span>{Math.round(r.loadRps).toLocaleString()} rps</span>
                  <span>{r.serversUp}/{r.config.serverCount} servers</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
