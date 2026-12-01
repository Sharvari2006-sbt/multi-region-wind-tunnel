import { useState } from 'react';
import { Play } from 'lucide-react';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, Cell } from 'recharts';
import { PageHeader } from '@/components/AppShell';
import { EmptyState } from '@/components/ui';
import { useApp } from '@/store';
import type { PlannerInput } from '@/simulation/planner';

export function PlannerPage() {
  const groups = useApp((s) => s.groups);
  const regions = useApp((s) => s.regions);
  const runPlannerNow = useApp((s) => s.runPlannerNow);
  const result = useApp((s) => s.plannerResult);

  const [totalTrafficRps, setTotalTrafficRps] = useState(12000);
  const [budget, setBudget] = useState<number>(12000);
  const [wLatency, setWLatency] = useState(1.0);
  const [wCapacity, setWCapacity] = useState(0.8);
  const [wCost, setWCost] = useState(0.6);

  const run = () => {
    const input: PlannerInput = {
      regions: regions.map((region) => region.config),
      groups,
      weights: { latency: wLatency, capacity: wCapacity, cost: wCost },
      totalTrafficRps,
      budgetMonthly: budget,
      overloadThreshold: 0.9,
    };
    runPlannerNow(input);
  };

  const utilData = result
    ? Object.entries(result.regionUtilization).map(([id, u]) => ({
        name: regions.find((r) => r.config.id === id)?.config.name ?? id,
        utilization: +(u * 100).toFixed(1),
      }))
    : [];

  return (
    <div>
      <PageHeader
        title="Deployment Planner"
        subtitle={`Score ${regions.length} active regions on latency, capacity and cost, then split every user group's traffic across available headroom.`}
      />

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="card p-4">
          <span className="card-title">Constraints</span>
          <div className="mt-4 space-y-4">
            <div>
              <label className="label">Total traffic (rps)</label>
              <input
                type="number"
                className="input"
                value={totalTrafficRps}
                onChange={(e) => setTotalTrafficRps(+e.target.value)}
              />
            </div>
            <div>
              <label className="label">Monthly budget ($)</label>
              <input
                type="number"
                className="input"
                value={budget}
                onChange={(e) => setBudget(+e.target.value)}
              />
            </div>
            <div>
              <label className="label">Weight: latency ({wLatency.toFixed(1)})</label>
              <input
                type="range"
                min={0}
                max={3}
                step={0.1}
                className="w-full"
                value={wLatency}
                onChange={(e) => setWLatency(+e.target.value)}
              />
            </div>
            <div>
              <label className="label">Weight: capacity ({wCapacity.toFixed(1)})</label>
              <input
                type="range"
                min={0}
                max={3}
                step={0.1}
                className="w-full"
                value={wCapacity}
                onChange={(e) => setWCapacity(+e.target.value)}
              />
            </div>
            <div>
              <label className="label">Weight: cost ({wCost.toFixed(1)})</label>
              <input
                type="range"
                min={0}
                max={3}
                step={0.1}
                className="w-full"
                value={wCost}
                onChange={(e) => setWCost(+e.target.value)}
              />
            </div>
            <button className="btn-primary w-full" onClick={run}>
              <Play className="h-4 w-4" /> Run Placement Algorithm
            </button>
          </div>
        </div>

        <div className="card p-4 xl:col-span-2">
          <span className="card-title">Recommended Deployment</span>
          {!result ? (
            <div className="mt-4">
              <EmptyState message="Run the placement algorithm to see the recommendation." />
            </div>
          ) : (
            <div className="mt-4">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="table-head">User group</th>
                    <th className="table-head">Assigned region</th>
                    <th className="table-head">Allocation</th>
                    <th className="table-head">Traffic</th>
                    <th className="table-head">Latency</th>
                    <th className="table-head">Score</th>
                  </tr>
                </thead>
                <tbody>
                  {result.assignments.map((a) => (
                    <tr key={a.groupId} className="border-t border-navy-700/50">
                      <td className="table-cell">{groups.find((g) => g.id === a.groupId)?.name}</td>
                      <td className="table-cell font-medium text-sky-700">
                        {regions.find((r) => r.config.id === a.regionId)?.config.name ?? a.regionId}
                      </td>
                      <td className="table-cell font-mono">{(a.share * 100).toFixed(1)}%</td>
                      <td className="table-cell font-mono">{Math.round(a.trafficRps).toLocaleString()} rps</td>
                      <td className="table-cell font-mono">{a.latency.toFixed(0)} ms</td>
                      <td className="table-cell font-mono">{a.score.toFixed(3)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="mt-4 space-y-1 text-xs text-slate-400">
                {result.notes.map((n, i) => (
                  <p key={i}>• {n}</p>
                ))}
                <p className="pt-2 font-medium text-slate-300">
                  Total placement score: {result.totalScore.toFixed(3)} · {result.feasible ? 'all traffic placed' : 'some traffic unplaced'}
                </p>
              </div>
              {utilData.length > 0 && (
                <div className="mt-4 h-48">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={utilData}>
                      <CartesianGrid stroke="#1c2536" strokeDasharray="3 3" />
                      <XAxis dataKey="name" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                      <YAxis stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} unit="%" />
                      <Tooltip formatter={(v) => `${Number(v)}%`} />
                      <Bar dataKey="utilization" radius={[4, 4, 0, 0]}>
                        {utilData.map((d, i) => (
                          <Cell key={i} fill={d.utilization > 90 ? '#fb7185' : d.utilization > 70 ? '#fbbf24' : '#34d399'} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="card mt-6 p-4">
        <span className="card-title">User-to-Region Latency Matrix (ms)</span>
        <table className="mt-4 w-full">
          <thead>
            <tr>
              <th className="table-head">Group</th>
              {regions.map((r) => (
                <th key={r.config.id} className="table-head">{r.config.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.id} className="border-t border-navy-700/50">
                <td className="table-cell">{g.name}</td>
                {regions.map((r) => (
                  <td key={r.config.id} className="table-cell font-mono">
                    {r.config.latencyToGroups[g.id]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
