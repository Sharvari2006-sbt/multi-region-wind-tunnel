import { useState } from 'react';
import { Plus, Pencil, Save, X } from 'lucide-react';
import { useApp } from '@/store';
import { PageHeader } from '@/components/AppShell';
import { HealthBadge, UtilBar } from '@/components/ui';
import type { RegionConfig } from '@/simulation/types';

const EMPTY: RegionConfig = {
  id: '',
  name: '',
  mapX: 50,
  mapY: 40,
  capacityRps: 5000,
  serverCount: 8,
  monthlyCost: 7000,
  overflowCostPerMillion: 10,
  latencyToGroups: { india: 60, sea: 70, europe: 90 },
};

export function RegionsPage() {
  const regions = useApp((s) => s.regions);
  const groups = useApp((s) => s.groups);
  const addRegion = useApp((s) => s.addRegion);
  const updateRegion = useApp((s) => s.updateRegion);
  const [editing, setEditing] = useState<RegionConfig | null>(null);
  const [isNew, setIsNew] = useState(false);

  const startNew = () => {
    setEditing({ ...EMPTY, latencyToGroups: Object.fromEntries(groups.map((g) => [g.id, 60])) });
    setIsNew(true);
  };
  const startEdit = (r: RegionConfig) => {
    setEditing({ ...r, latencyToGroups: { ...r.latencyToGroups } });
    setIsNew(false);
  };
  const save = () => {
    if (!editing) return;
    if (isNew) {
      const id = editing.name.toLowerCase().replace(/\s+/g, '_') || `region_${Date.now()}`;
      addRegion({ ...editing, id });
    } else {
      updateRegion(editing.id, editing);
    }
    setEditing(null);
  };

  return (
    <div>
      <PageHeader
        title="Region Management"
        subtitle="Configure simulated cloud regions: capacity, cost, servers and per-group latency."
        actions={
          <button className="btn-primary" onClick={startNew}>
            <Plus className="h-4 w-4" /> Add Region
          </button>
        }
      />

      {editing && (
        <div className="card mb-6 p-4">
          <div className="mb-4 flex items-center justify-between">
            <span className="card-title">{isNew ? 'New Region' : `Edit ${editing.name}`}</span>
            <button onClick={() => setEditing(null)} className="text-slate-400 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className="label">Name</label>
              <input
                className="input"
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                placeholder="e.g. Virginia"
              />
            </div>
            <div>
              <label className="label">Capacity (rps)</label>
              <input
                type="number"
                className="input"
                value={editing.capacityRps}
                onChange={(e) => setEditing({ ...editing, capacityRps: +e.target.value })}
              />
            </div>
            <div>
              <label className="label">Servers</label>
              <input
                type="number"
                className="input"
                value={editing.serverCount}
                onChange={(e) => setEditing({ ...editing, serverCount: +e.target.value })}
              />
            </div>
            <div>
              <label className="label">Monthly cost ($)</label>
              <input
                type="number"
                className="input"
                value={editing.monthlyCost}
                onChange={(e) => setEditing({ ...editing, monthlyCost: +e.target.value })}
              />
            </div>
            {groups.map((g) => (
              <div key={g.id}>
                <label className="label">Latency to {g.name} (ms)</label>
                <input
                  type="number"
                  className="input"
                  value={editing.latencyToGroups[g.id] ?? 0}
                  onChange={(e) =>
                    setEditing({
                      ...editing,
                      latencyToGroups: { ...editing.latencyToGroups, [g.id]: +e.target.value },
                    })
                  }
                />
              </div>
            ))}
          </div>
          <div className="mt-4 flex justify-end">
            <button className="btn-primary" onClick={save}>
              <Save className="h-4 w-4" /> Save Region
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
        {regions.map((r) => (
          <div key={r.config.id} className="card p-4">
            <div className="flex items-start justify-between">
              <div>
                <div className="font-semibold text-white">{r.config.name}</div>
                <div className="text-xs text-slate-500">
                  {r.serversUp}/{r.config.serverCount} servers up
                </div>
              </div>
              <div className="flex items-center gap-2">
                <HealthBadge health={r.health} />
                <button onClick={() => startEdit(r.config)} className="text-slate-400 hover:text-white">
                  <Pencil className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="mt-3">
              <UtilBar value={r.utilization} />
              <div className="mt-1 flex justify-between font-mono text-xs text-slate-500">
                <span>{Math.round(r.loadRps).toLocaleString()} rps load</span>
                <span>{(r.utilization * 100).toFixed(0)}%</span>
              </div>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
              <div>
                <dt className="text-slate-500">Capacity</dt>
                <dd className="font-mono text-slate-300">{r.config.capacityRps.toLocaleString()} rps</dd>
              </div>
              <div>
                <dt className="text-slate-500">Monthly cost</dt>
                <dd className="font-mono text-slate-300">${r.config.monthlyCost.toLocaleString()}</dd>
              </div>
              {groups.map((g) => (
                <div key={g.id}>
                  <dt className="text-slate-500">→ {g.name}</dt>
                  <dd className="font-mono text-slate-300">
                    {(r.config.latencyToGroups[g.id] * r.latencyPenalty).toFixed(0)} ms
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </div>
  );
}
