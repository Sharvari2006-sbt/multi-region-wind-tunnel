import type { HealthState } from '@/simulation/types';

export function HealthBadge({ health }: { health: HealthState }) {
  const map: Record<HealthState, { label: string; cls: string }> = {
    healthy: { label: 'Healthy', cls: 'bg-emerald-100 text-emerald-700 border-emerald-300' },
    overloaded: { label: 'Overloaded', cls: 'bg-amber-100 text-amber-700 border-amber-300' },
    failed: { label: 'Failed', cls: 'bg-rose-100 text-rose-700 border-rose-300' },
    recovering: { label: 'Recovering', cls: 'bg-sky-100 text-sky-700 border-sky-300' },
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
    default: 'text-slate-900',
    success: 'text-emerald-600',
    warning: 'text-amber-600',
    danger: 'text-rose-600',
    accent: 'text-sky-600',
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
    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
      <div className={`h-full rounded-full transition-all duration-500 ${color}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

export function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="text-lg font-semibold text-slate-900">{children}</h2>;
}

export function EmptyState({ message }: { message: string }) {
  return (
    <div className="card flex h-40 items-center justify-center text-sm text-slate-500">
      {message}
    </div>
  );
}
