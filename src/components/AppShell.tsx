import { useEffect } from 'react';
import {
  LayoutDashboard,
  Server,
  MapPin,
  Zap,
  BrainCircuit,
  GitCompareArrows,
  BarChart3,
  Settings as SettingsIcon,
  Activity,
} from 'lucide-react';
import { useApp, type PageId } from '@/store';
import { HealthBadge } from '@/components/ui';

const NAV: Array<{ id: PageId; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'regions', label: 'Region Management', icon: Server },
  { id: 'planner', label: 'Deployment Planner', icon: MapPin },
  { id: 'simulator', label: 'Failure Simulator', icon: Zap },
  { id: 'optimizer', label: 'Failover Optimizer', icon: BrainCircuit },
  { id: 'comparison', label: 'Strategy Comparison', icon: GitCompareArrows },
  { id: 'analytics', label: 'Analytics & Reports', icon: BarChart3 },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const page = useApp((s) => s.page);
  const setPage = useApp((s) => s.setPage);
  const live = useApp((s) => s.live);
  const regions = useApp((s) => s.regions);

  useEffect(() => {
    document.title = 'Multi-Region Wind Tunnel';
  }, []);

  const healthy = regions.filter((r) => r.health === 'healthy').length;
  const failed = regions.filter((r) => r.health === 'failed').length;

  return (
    <div className="flex min-h-screen">
      <aside className="fixed inset-y-0 left-0 z-20 flex w-60 flex-col border-r border-navy-700/70 bg-navy-900/80 backdrop-blur">
        <div className="flex items-center gap-2 border-b border-navy-700/70 px-4 py-4">
          <div className="rounded-md bg-sky-500/15 p-2">
            <Activity className="h-5 w-5 text-accent" />
          </div>
          <div>
            <div className="text-sm font-semibold text-white">Wind Tunnel</div>
            <div className="text-xs text-slate-500">Multi-Region Cloud Lab</div>
          </div>
        </div>
        <nav className="flex-1 space-y-1 overflow-y-auto p-3">
          {NAV.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setPage(id)}
              className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors ${
                page === id
                  ? 'bg-sky-500/15 font-medium text-sky-300'
                  : 'text-slate-400 hover:bg-navy-800 hover:text-slate-200'
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </nav>
        <div className="border-t border-navy-700/70 p-4 text-xs text-slate-500">
          <div className="flex items-center justify-between">
            <span>Regions</span>
            <span className="font-mono text-slate-300">
              {healthy} healthy / {failed} failed
            </span>
          </div>
          <div className="mt-2 flex items-center justify-between">
            <span>Sim clock</span>
            <span className="font-mono text-slate-300">{live.t}s</span>
          </div>
          {live.failureActive && (
            <div className="mt-2 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-rose-400">
              Failure active: {live.failureType}
            </div>
          )}
        </div>
      </aside>
      <main className="ml-60 flex-1 p-6">{children}</main>
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 className="text-xl font-semibold text-white">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-400">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

export function HealthBadgeExport(props: { health: Parameters<typeof HealthBadge>[0]['health'] }) {
  return <HealthBadge {...props} />;
}
