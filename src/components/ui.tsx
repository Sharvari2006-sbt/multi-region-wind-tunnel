import type { HealthState } from '@/simulation/types';

export function HealthBadge({ health }: { health: HealthState }) {
  const map: Record<HealthState, { label: string; cls: string }> = {
    healthy: { label: 'Healthy', cls: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30' },
    overloaded: { label: 'Overloaded', cls: 'bg-amber-500/15 text-amber-400 border-amber-500/30' },
    failed: { label: 'Failed', cls: 'bg-rose-500/15 text-rose-400 border-rose-500/30' },
    recovering: { label: 'Recovering', cls: 'bg-sky-500/15 text-sky-400 border-sky-500/30' },
  };
  const { label, cls } = map[health];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium ${cls}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {label}
    </span>
  );
}

export function StatCard({
  label,
  value,
  sub,
  tone = 'default',
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: 'default' | 'success' | 'warning' | 'danger' | 'accent';
}) {
  const toneCls = {
    default: 'text-white',
    success: 'text-emerald-400',
    warning: 'text-amber-400',
    danger: 'text-rose-400',
    accent: 'text-accent',
  }[tone];
  return (
    <div className="card p-4">
      <div className="stat-label">{label}</div>
      <div className={`stat-value mt-1 ${toneCls}`}>{value}</div>
      {sub && <div className="mt-1 text-xs text-slate-500">{sub}</div>}
    </div>
  );
}

export function UtilBar({ value, threshold = 0.9 }: { value: number; threshold?: number }) {
  const pct = Math.min(100, value * 100);
  const color =
    value >= 1 ? 'bg-rose-500' : value >= threshold ? 'bg-amber-500' : 'bg-emerald-500';
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-navy-700">
      <div className={`h-full rounded-full transition-all duration-500 ${color}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

export function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="text-lg font-semibold text-white">{children}</h2>;
}

export function EmptyState({ message }: { message: string }) {
  return (
    <div className="card flex h-40 items-center justify-center text-sm text-slate-500">
      {message}
    </div>
  );
}
