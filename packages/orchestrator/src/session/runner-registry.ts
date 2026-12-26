import type { RuntimeStore } from '../store/runtime-store.js';
import type { RunnerConfig, RunnerInput } from './types.js';

function normalize(input: RunnerInput): RunnerConfig {
  const config: RunnerConfig = { command: [], maxConcurrency: 1, enabled: true, holdsSlotWhileWaitingHuman: true,
    ...input, contextPolicy: { rotationThresholdRatio: 0.7, maxSessionTurns: 20, ...input.contextPolicy } };
  const p = config.contextPolicy;
  if (!config.id || !config.name || !['replay', 'codex_app_server', 'acp', 'external_mcp'].includes(config.driverType)
    || !Number.isSafeInteger(config.maxConcurrency) || config.maxConcurrency < 1
    || !Number.isSafeInteger(p.contextWindowTokens) || p.contextWindowTokens < 1
    || !Number.isFinite(p.rotationThresholdRatio) || p.rotationThresholdRatio <= 0 || p.rotationThresholdRatio > 1
    || !Number.isSafeInteger(p.maxSessionTurns) || p.maxSessionTurns < 1
    || (p.hardTokenBudget !== undefined && (!Number.isSafeInteger(p.hardTokenBudget) || p.hardTokenBudget < 1))) throw new Error('invalid_runner');
  return config;
}
export class RunnerRegistry {
  constructor(private readonly store: RuntimeStore) {}
  create(input: RunnerInput): RunnerConfig {
    const config = normalize(input);
    this.store.putRunner(config, true);
    return this.get(config.id)!;
  }
  update(id: string, patch: Partial<Omit<RunnerInput, 'id'>>): RunnerConfig {
    const current = this.get(id);
    if (!current) throw new Error('unknown_runner');
    const config = normalize({ ...current, ...patch, id, contextPolicy: { ...current.contextPolicy, ...patch.contextPolicy } });
    this.store.putRunner(config);
    return this.get(id)!;
  }
  get(id: string): RunnerConfig | undefined { return this.store.getRunner(id); }
  list(): readonly RunnerConfig[] { return this.store.listRunners(); }
  remove(id: string): void { this.store.removeRunner(id); }
  slots(id: string): { readonly used: number; readonly max: number; readonly available: number } {
    const runner = this.get(id);
    if (!runner) throw new Error('unknown_runner');
    const used = this.store.countSlots(id);
    return { used, max: runner.maxConcurrency, available: Math.max(0, runner.maxConcurrency - used) };
  }
}
