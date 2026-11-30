import { useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  CartesianGrid,
  BarChart,
  Bar,
} from 'recharts';
import { useApp } from '@/store';
import { PageHeader } from '@/components/AppShell';
import { EmptyState, StatCard } from '@/components/ui';

interface ExperimentRow {
  id: string;
  created_at: string;
  strategy: string;
  failure_type: string;
  failed_region: string;
  total_requests: number;
  failed_requests: number;
  avg_latency: number;
  recovery_time: number;
  additional_cost: number;
}

export function AnalyticsPage() {
  const experiments = useApp((s) => s.experiments);
  const loadExperiments = useApp((s) => s.loadExperiments);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadExperiments().catch((e) => setError(String(e)));
  }, [loadExperiments]);

  const rows = experiments as unknown as ExperimentRow[];

  const stats = useMemo(() => {
    if (!rows.length) return null;
    const failedReqs = rows.reduce((s, r) => s + r.failed_requests, 0) / rows.length;
    const avgLat = rows.reduce((s, r) => s + r.avg_latency, 0) / rows.length;
    const avgRec = rows.reduce((s, r) => s + r.recovery_time, 0) / rows.length;
    const cost = rows.reduce((s, r) => s + r.additional_cost, 0);
    return { failedReqs, avgLat, avgRec, cost };
  }, [rows]);

  const failureFreq = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.failure_type] = (counts[r.failure_type] ?? 0) + 1;
    return Object.entries(counts).map(([type, count]) => ({ type, count }));
  }, [rows]);

  const costTrend = useMemo(
    () =>
      rows
        .slice()
        .reverse()
        .map((r, i) => ({
          idx: i,
          cost: +r.additional_cost.toFixed(0),
          latency: +r.avg_latency.toFixed(1),
        })),
    [rows],
  );

  const byStrategy = useMemo(() => {
    const groups: Record<string, { failed: number; latency: number; n: number }> = {};
    for (const r of rows) {
      groups[r.strategy] ??= { failed: 0, latency: 0, n: 0 };
      groups[r.strategy].failed += r.failed_requests;
      groups[r.strategy].latency += r.avg_latency;
      groups[r.strategy].n += 1;
    }
    return Object.entries(groups).map(([strategy, v]) => ({
      strategy,
      failedRequests: Math.round(v.failed / v.n),
      avgLatency: +(v.latency / v.n).toFixed(1),
    }));
  }, [rows]);

  const exportCsv = () => {
    const cell = (value: string | number): string => {
      const text = String(value);
      const safeText = typeof value === 'string' && /^[=+\-@]/.test(text) ? `'${text}` : text;
      return `"${safeText.replace(/"/g, '""')}"`;
    };
    const headers = [
      'Timestamp',
      'Strategy',
      'Failure Type',
      'Failed Region',
      'Total Requests',
      'Failed Requests',
      'Average Latency (ms)',
      'Recovery Time (s)',
      'Additional Cost ($)',
    ];
    const values = rows.map((r) => [
      r.created_at,
      r.strategy,
      r.failure_type,
      r.failed_region,
      r.total_requests,
      r.failed_requests,
      r.avg_latency,
      r.recovery_time,
      r.additional_cost,
    ]);
    const csv = [headers, ...values].map((row) => row.map(cell).join(',')).join('\r\n');
    const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `wind-tunnel-report-${new Date().toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  if (error) {
    return (
      <div>
        <PageHeader title="Analytics & Reports" />
        <div className="card border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-300">
          Could not load experiment history: {error}
        </div>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Analytics & Reports"
        subtitle="Persisted experiment history across all simulation runs. Values are modeled estimates."
        actions={
          <>
            <button className="btn-ghost" onClick={() => void loadExperiments()}>
              <RefreshCw className="h-4 w-4" /> Refresh
            </button>
            <button className="btn-primary" onClick={exportCsv} disabled={!rows.length}>
              <Download className="h-4 w-4" /> Export CSV
            </button>
          </>
        }
      />

      {!rows.length ? (
        <EmptyState message="No persisted experiments yet. Run a strategy comparison to record results." />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="Experiments" value={String(rows.length)} />
            <StatCard label="Avg failed requests" value={stats!.failedReqs.toFixed(0)} tone="danger" />
            <StatCard label="Avg latency" value={`${stats!.avgLat.toFixed(1)} ms`} tone="accent" />
            <StatCard label="Avg recovery" value={`${stats!.avgRec.toFixed(0)} s`} />
          </div>

          <div className="mt-6 grid grid-cols-1 gap-4 xl:grid-cols-2">
            <div className="card p-4">
              <span className="card-title">Failure Frequency by Type</span>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={failureFreq}>
                  <CartesianGrid stroke="#1c2536" strokeDasharray="3 3" />
                  <XAxis dataKey="type" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 10 }} />
                  <YAxis stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} allowDecimals={false} />
                  <Tooltip />
                  <Bar dataKey="count" name="experiments" fill="#38bdf8" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="card p-4">
              <span className="card-title">Mean Result per Strategy</span>
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={byStrategy}>
                  <CartesianGrid stroke="#1c2536" strokeDasharray="3 3" />
                  <XAxis dataKey="strategy" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 10 }} />
                  <YAxis stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                  <Tooltip />
                  <Legend />
                  <Bar dataKey="failedRequests" name="failed requests" fill="#fb7185" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="avgLatency" name="avg latency (ms)" fill="#22d3ee" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="card mt-6 p-4">
            <span className="card-title">Cost & Latency Trend (chronological)</span>
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={costTrend}>
                <CartesianGrid stroke="#1c2536" strokeDasharray="3 3" />
                <XAxis dataKey="idx" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                <YAxis yAxisId="l" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                <YAxis yAxisId="r" orientation="right" stroke="#475b77" tick={{ fill: '#7a91ad', fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Line yAxisId="l" type="monotone" dataKey="cost" name="overflow cost ($)" stroke="#fbbf24" dot={false} />
                <Line yAxisId="r" type="monotone" dataKey="latency" name="avg latency (ms)" stroke="#22d3ee" dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>

          <div className="card mt-6">
            <div className="card-header">
              <span className="card-title">Experiment Log</span>
            </div>
            <div className="max-h-96 overflow-y-auto">
              <table className="w-full">
                <thead className="sticky top-0 bg-navy-900">
                  <tr>
                    <th className="table-head">Time</th>
                    <th className="table-head">Strategy</th>
                    <th className="table-head">Failure</th>
                    <th className="table-head">Region</th>
                    <th className="table-head">Failed reqs</th>
                    <th className="table-head">Avg latency</th>
                    <th className="table-head">Recovery</th>
                    <th className="table-head">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="border-t border-navy-700/50">
                      <td className="table-cell font-mono text-xs">
                        {new Date(r.created_at).toLocaleTimeString()}
                      </td>
                      <td className="table-cell">{r.strategy}</td>
                      <td className="table-cell">{r.failure_type}</td>
                      <td className="table-cell">{r.failed_region}</td>
                      <td className="table-cell font-mono">{r.failed_requests.toLocaleString()}</td>
                      <td className="table-cell font-mono">{r.avg_latency.toFixed(1)} ms</td>
                      <td className="table-cell font-mono">{r.recovery_time.toFixed(0)} s</td>
                      <td className="table-cell font-mono">${r.additional_cost.toFixed(0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
