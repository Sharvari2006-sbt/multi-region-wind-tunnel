import type { RegionRuntime } from '@/simulation/types';

/**
 * Stylized world-map region topology (not a real geographic projection).
 * Each region node is positioned by its config's mapX / mapY percentages.
 */
export function RegionTopology({
  regions,
  onSelect,
}: {
  regions: RegionRuntime[];
  onSelect?: (id: string) => void;
}) {
  return (
    <div className="relative h-72 w-full overflow-hidden rounded-lg border border-navy-700/70 bg-navy-950">
      <svg viewBox="0 0 100 60" className="absolute inset-0 h-full w-full" preserveAspectRatio="none">
        {/* graticule */}
        {Array.from({ length: 11 }, (_, i) => (
          <line key={`v${i}`} x1={i * 10} y1={0} x2={i * 10} y2={60} stroke="#1c2536" strokeWidth="0.2" />
        ))}
        {Array.from({ length: 7 }, (_, i) => (
          <line key={`h${i}`} x1={0} y1={i * 10} x2={100} y2={i * 10} stroke="#1c2536" strokeWidth="0.2" />
        ))}
        {/* abstract landmasses */}
        <ellipse cx="24" cy="32" rx="14" ry="18" fill="#1a2434" />
        <ellipse cx="50" cy="27" rx="9" ry="7" fill="#1a2434" />
        <ellipse cx="55" cy="33" rx="6" ry="11" fill="#1a2434" />
        <ellipse cx="68" cy="40" rx="6" ry="6" fill="#1a2434" />
        <ellipse cx="80" cy="36" rx="10" ry="8" fill="#1a2434" />
        <ellipse cx="48" cy="54" rx="4" ry="3" fill="#1a2434" />
      </svg>
      {regions.map((r) => {
        const color =
          r.health === 'failed'
            ? 'border-rose-500 bg-rose-500/20 shadow-rose-500/40'
            : r.health === 'overloaded'
              ? 'border-amber-500 bg-amber-500/20 shadow-amber-500/40'
              : 'border-emerald-500 bg-emerald-500/15 shadow-emerald-500/30';
        return (
          <button
            key={r.config.id}
            onClick={() => onSelect?.(r.config.id)}
            className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 px-3 py-2 text-xs font-semibold shadow-lg transition-all ${color}`}
            style={{ left: `${r.config.mapX}%`, top: `${r.config.mapY}%` }}
          >
            {r.config.name}
            <span className="ml-1 font-mono text-[10px] text-slate-300">
              {(r.utilization * 100).toFixed(0)}%
            </span>
          </button>
        );
      })}
    </div>
  );
}
