import { runSimulation } from './engine';
import type { ScenarioSpec, SimulationConfig, SimulationResult, StrategyId } from './types';

export interface ComparisonArm {
  strategy: StrategyId;
  result: SimulationResult;
}

export interface ComparisonResult {
  scenario: ScenarioSpec;
  arms: ComparisonArm[];
}

/**
 * Run the identical failure scenario through every strategy.
 * Same region configs, same traffic mix, same seed, same failure injection —
 * only the failover decision logic differs.
 */
export function runComparison(
  baseConfig: SimulationConfig,
  scenario: Omit<ScenarioSpec, 'strategy'>,
): ComparisonResult {
  const strategies: StrategyId[] = ['fixed', 'round_robin', 'intelligent'];
  const arms = strategies.map((strategy) => ({
    strategy,
    result: runSimulation(baseConfig, { ...scenario, strategy }),
  }));
  return { scenario: { ...scenario, strategy: 'intelligent' }, arms };
}
