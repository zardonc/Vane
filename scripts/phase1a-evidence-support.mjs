import { dirname } from 'node:path';

export function collectorEnvironment(inherited, cargo, platform) {
  const environment = { ...inherited, ...(platform === 'win32' ? { RUST_TEST_THREADS: '1' } : {}) };
  // Node forwards the first case-insensitive key in lexical order on Windows.
  // Preserve that effective inherited entry and remove its duplicate spellings.
  const keys = platform === 'win32'
    ? Object.keys(inherited).filter(key => key.toUpperCase() === 'PATH').sort()
    : Object.keys(inherited).filter(key => key === 'PATH');
  const key = keys[0] ?? 'PATH';
  const value = inherited[key] ?? '';
  for (const duplicate of keys) delete environment[duplicate];
  environment[key] = `${dirname(cargo)}${platform === 'win32' ? ';' : ':'}${value}`;
  return environment;
}

export function nativeCounts(text) {
  const summaries = [...text.matchAll(/test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored; (\d+) measured; (\d+) filtered out/g)];
  const counts = summaries.reduce((sum, row) => ({ passed: sum.passed + Number(row[1]), failed: sum.failed + Number(row[2]), skipped: sum.skipped + Number(row[3]), filtered: sum.filtered + Number(row[5]) }), { passed: 0, failed: 0, skipped: 0, filtered: 0 });
  return { ...counts, collected: counts.passed + counts.failed + counts.skipped };
}

export function commandFailed(command) {
  return command.exitCode !== 0 || command.zeroCollection || command.counts?.failed > 0 || command.reportSuccess === false;
}
