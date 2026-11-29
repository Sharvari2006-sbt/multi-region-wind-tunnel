import { useState } from 'react';
import { Plus, Pencil, Save, X, AlertCircle } from 'lucide-react';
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

function validateRegion(
  editing: RegionConfig,
  groups: Array<{ id: string }>,
  existingIds: string[],
  isNew: boolean,
): string | null {
  if (!editing.name.trim()) return 'Region name is required.';
  if (editing.capacityRps <= 0) return 'Capacity must be greater than 0.';
  if (editing.serverCount <= 0) return 'Server count must be greater than 0.';
  for (const g of groups) {
    const lat = editing.latencyToGroups[g.id];
    if (lat === undefined || !Number.isFinite(lat) || lat <= 0) {
      return `Latency to group "${g.id}" must be a positive finite number.`;
    }
  }
  if (isNew) {
    const id = editing.name.toLowerCase().replace(/\s+/g, '_');
    if (existingIds.includes(id)) return `A region with id "${id}" already exists. Use a unique name.`;
  }
  return null;
}

export function RegionsPage() {
  const regions = useApp((s) => s.regions);
  const groups = useApp((s) => s.groups);
  const addRegion = useApp((s) => s.addRegion);
  const updateRegion = useApp((s) => s.updateRegion);
  const setPage = useApp((s) => s.setPage);
  const [editing, setEditing] = useState<RegionConfig | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startNew = () => {
    setEditing({ ...EMPTY, latencyToGroups: Object.fromEntries(groups.map((g) => [g.id, 60])) });
    setIsNew(true);
    setError(null);
  };
  const startEdit = (r: RegionConfig) => {
    setEditing({ ...r, latencyToGroups: { ...r.latencyToGroups } });
    setIsNew(false);
    setError(null);
  };
  const save = () => {
    if (!editing) return;
    const err = validateRegion(editing, groups, regions.map((r) => r.config.id), isNew);
    if (err) {
      setError(err);
      return;
    }
    setError(null);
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
        subtitle={`Configure simulated cloud regions: capacity, cost, servers and per-group latency. ${regions.length} active region(s).`}
        actions={
          <button className="btn-primary" onClick={startNew}>
            <Plus className="h-4 w-4" /> Add Region
          </button>
        }
      />

      <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-4 py-2 text-xs text-sky-800">
        Every region must define a positive latency to every user group before it can be saved.
        User groups are configured in Settings.
      </div>

      {editing && (
        <div className="card mb-6 p-4">
          <div className="mb-4 flex items-center justify-between">
            <span className="card-title">{isNew ? 'New Region' : `Edit ${editing.name}`}</span>
            <button onClick={() => setEditing(null)} className="text-slate-500 hover:text-slate-800">
              <X className="h-4 w-4" />
            </button>
          </div>
          {error && (
            <div className="mb-4 flex items-start gap-2 rounded-md border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-800">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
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
            <div>
              <label className="label">Map X (%)</label>
              <input
                type="number"
                min={0}
                max={100}
                className="input"
                value={editing.mapX}
                onChange={(e) => setEditing({ ...editing, mapX: +e.target.value })}
              />
            </div>
            <div>
              <label className="label">Map Y (%)</label>
              <input
                type="number"
                min={0}
                max={100}
                className="input"
                value={editing.mapY}
                onChange={(e) => setEditing({ ...editing, mapY: +e.target.value })}
              />
            </div>
            <div>
              <label className="label">Overflow cost ($/M req)</label>
              <input
                type="number"
                step={0.1}
                className="input"
                value={editing.overflowCostPerMillion}
                onChange={(e) => setEditing({ ...editing, overflowCostPerMillion: +e.target.value })}
              />
            </div>
            <div className="hidden" />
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
          {groups.length === 0 && (
            <p className="mt-3 text-sm text-amber-700">
              No user groups configured. Add groups in Settings before adding regions.
            </p>
          )}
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
                <div className="font-semibold text-slate-900">{r.config.name}</div>
                <div className="text-xs text-slate-500">
                  {r.serversUp}/{r.config.serverCount} servers up
                </div>
              </div>
              <div className="flex items-center gap-2">
                <HealthBadge health={r.health} />
                <button onClick={() => startEdit(r.config)} className="text-slate-500 hover:text-slate-800">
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
                <dd className="font-mono text-slate-700">{r.config.capacityRps.toLocaleString()} rps</dd>
              </div>
              <div>
                <dt className="text-slate-500">Monthly cost</dt>
                <dd className="font-mono text-slate-700">${r.config.monthlyCost.toLocaleString()}</dd>
              </div>
              {groups.map((g) => (
                <div key={g.id}>
                  <dt className="text-slate-500">→ {g.name}</dt>
                  <dd className="font-mono text-slate-700">
                    {(r.config.latencyToGroups[g.id] * r.latencyPenalty).toFixed(0)} ms
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>

      <div className="mt-6 text-sm text-slate-500">
        User groups and priority policy are managed in{' '}
        <button className="text-sky-700 underline hover:text-sky-900" onClick={() => setPage('settings')}>
          Settings
        </button>
        .
      </div>
    </div>
  );
}
