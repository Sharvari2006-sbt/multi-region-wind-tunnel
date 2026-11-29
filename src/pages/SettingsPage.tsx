import { useState } from 'react';
import { Save, Check, Server } from 'lucide-react';
import { useApp } from '@/store';
import { PageHeader } from '@/components/AppShell';
import { HealthBadge } from '@/components/ui';

export function SettingsPage() {
  const baseConfig = useApp((s) => s.baseConfig);
  const groups = useApp((s) => s.groups);
  const regions = useApp((s) => s.regions);
  const updateGroup = useApp((s) => s.updateGroup);
  const resetSim = useApp((s) => s.resetSim);
  const setPage = useApp((s) => s.setPage);

  const [healthCheck, setHealthCheck] = useState(baseConfig.healthCheckIntervalS);
  const [failoverDelay, setFailoverDelay] = useState(baseConfig.failoverDelayS);
  const [overload, setOverload] = useState(baseConfig.overloadThreshold);
  const [criticalRes, setCriticalRes] = useState(baseConfig.criticalReservation);
  const [saved, setSaved] = useState(false);

  const save = () => {
    const { baseConfig: cfg } = useApp.getState();
    useApp.setState({
      baseConfig: {
        ...cfg,
        healthCheckIntervalS: healthCheck,
        failoverDelayS: failoverDelay,
        overloadThreshold: overload,
        criticalReservation: criticalRes,
      },
    });
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  const totalShare = groups.reduce((s, g) => s + g.trafficShare, 0);

  return (
    <div>
      <PageHeader
        title="Settings"
        subtitle="Simulation engine parameters, user group policy and region fleet overview. Changes propagate to every panel immediately."
      />

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div className="card p-4">
          <span className="card-title">Engine Parameters</span>
          <div className="mt-4 space-y-4">
            <div>
              <label className="label">Health-check interval: {healthCheck}s</label>
              <input
                type="range"
                min={1}
                max={30}
                className="w-full"
                value={healthCheck}
                onChange={(e) => setHealthCheck(+e.target.value)}
              />
              <p className="mt-1 text-xs text-slate-500">
                How often the simulated monitor probes region health. Larger values delay failure detection.
              </p>
            </div>
            <div>
              <label className="label">Failover delay: {failoverDelay}s</label>
              <input
                type="range"
                min={0}
                max={60}
                className="w-full"
                value={failoverDelay}
                onChange={(e) => setFailoverDelay(+e.target.value)}
              />
              <p className="mt-1 text-xs text-slate-500">
                Time between detecting a failure and completing the traffic reroute.
              </p>
            </div>
            <div>
              <label className="label">Overload threshold: {(overload * 100).toFixed(0)}%</label>
              <input
                type="range"
                min={0.5}
                max={1}
                step={0.01}
                className="w-full"
                value={overload}
                onChange={(e) => setOverload(+e.target.value)}
              />
              <p className="mt-1 text-xs text-slate-500">
                Utilization above this marks a region overloaded; the optimizer treats remaining headroom as capacity.
              </p>
            </div>
            <div>
              <label className="label">Critical reservation: {(criticalRes * 100).toFixed(0)}%</label>
              <input
                type="range"
                min={0}
                max={0.6}
                step={0.01}
                className="w-full"
                value={criticalRes}
                onChange={(e) => setCriticalRes(+e.target.value)}
              />
              <p className="mt-1 text-xs text-slate-500">
                Share of each backup region's headroom reserved for critical-priority requests.
              </p>
            </div>
            <button className="btn-primary" onClick={save}>
              {saved ? <Check className="h-4 w-4" /> : <Save className="h-4 w-4" />}
              {saved ? 'Saved' : 'Save Parameters'}
            </button>
          </div>
        </div>

        <div className="card p-4">
          <div className="flex items-center justify-between">
            <span className="card-title">User Groups & Priority Policy</span>
            <span className={`text-xs font-medium ${Math.abs(totalShare - 1) < 0.001 ? 'text-emerald-600' : 'text-amber-600'}`}>
              shares sum: {(totalShare * 100).toFixed(0)}%
            </span>
          </div>
          <div className="mt-4 space-y-4">
            {groups.map((g) => (
              <div key={g.id} className="rounded-md border border-slate-200 p-3">
                <div className="mb-2 text-sm font-medium text-slate-800">{g.name}</div>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="label">Traffic share</label>
                    <input
                      type="number"
                      step={0.05}
                      min={0}
                      max={1}
                      className="input"
                      value={g.trafficShare}
                      onChange={(e) => updateGroup(g.id, { trafficShare: +e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="label">Latency SLO (ms)</label>
                    <input
                      type="number"
                      className="input"
                      value={g.latencySloMs}
                      onChange={(e) => updateGroup(g.id, { latencySloMs: +e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="label">Critical share</label>
                    <input
                      type="number"
                      step={0.05}
                      min={0}
                      max={1}
                      className="input"
                      value={g.criticalShare}
                      onChange={(e) => updateGroup(g.id, { criticalShare: +e.target.value })}
                    />
                  </div>
                </div>
              </div>
            ))}
            {groups.length === 0 && (
              <p className="text-sm text-slate-500">No user groups configured.</p>
            )}
            <p className="text-xs text-slate-500">
              Traffic shares should sum to 1.0. Group changes immediately recalculate routing across all regions.
            </p>
          </div>
        </div>
      </div>

      <div className="card mt-6 p-4">
        <div className="flex items-center justify-between">
          <span className="card-title">Region Fleet</span>
          <button className="btn-ghost !py-1 !px-3 text-xs" onClick={() => setPage('regions')}>
            <Server className="h-3.5 w-3.5" /> Manage regions
          </button>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {regions.map((r) => (
            <div key={r.config.id} className="rounded-md border border-slate-200 p-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-slate-800">{r.config.name}</span>
                <HealthBadge health={r.health} />
              </div>
              <div className="mt-2 grid grid-cols-2 gap-1 text-xs text-slate-500">
                <span>{r.config.capacityRps.toLocaleString()} rps</span>
                <span>{r.config.serverCount} servers</span>
                <span>${r.config.monthlyCost.toLocaleString()}/mo</span>
                <span>{groups.length} group links</span>
              </div>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-slate-500">
          {regions.length} region(s) active. Every region defines latency to each user group and is used by the
          planner, optimizer and failure simulator.
        </p>
      </div>

      <div className="card mt-6 p-4">
        <span className="card-title">Research Context</span>
        <p className="mt-2 max-w-4xl text-sm leading-relaxed text-slate-600">
          This platform evaluates the research question: can capacity-aware and user-impact-aware
          traffic redistribution across multiple cloud regions reduce latency violations, request
          failures and recovery costs compared with conventional fixed failover? Every experiment
          reruns the same scenario under all three strategies and persists the outcome, so the
          hypothesis can be tested rather than assumed.
        </p>
        <button className="btn-ghost mt-4" onClick={resetSim}>
          Reset simulation to sample deployment
        </button>
      </div>
    </div>
  );
}
