import type { StrategyDecision } from './types';

/** Fixed failover: all displaced traffic goes to the first predefined backup region. */
export function fixedDecision(
  backupOrder: string[],
  displacedTotal: number,
  explain: (regionId: string) => string,
): StrategyDecision {
  return {
    strategy: 'fixed',
    allocations: [{ regionId: backupOrder[0], share: 1 }],
    rationale: `Fixed failover: 100% of ${Math.round(displacedTotal)} rps redirected to the predefined backup region ${backupOrder[0]}, regardless of its current load.`,
    details: [
      {
        regionId: backupOrder[0],
        share: 1,
        predictedLatency: 0,
        overloadRisk: 2,
        reason: explain(backupOrder[0]),
      },
    ],
  };
}

/** Round-robin failover: displaced traffic split equally across backup regions. */
export function roundRobinDecision(
  backupOrder: string[],
  displacedTotal: number,
  explain: (regionId: string, share: number) => string,
): StrategyDecision {
  const share = backupOrder.length ? 1 / backupOrder.length : 0;
  return {
    strategy: 'round_robin',
    allocations: backupOrder.map((regionId) => ({ regionId, share })),
    rationale: `Round-robin failover: ${Math.round(displacedTotal)} rps split equally across ${backupOrder.length} backup region(s) (${(share * 100).toFixed(0)}% each), ignoring capacity and latency differences.`,
    details: backupOrder.map((regionId) => ({
      regionId,
      share,
      predictedLatency: 0,
      overloadRisk: 1.5,
      reason: explain(regionId, share),
    })),
  };
}
