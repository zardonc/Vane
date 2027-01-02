import { runH4b, runT02 } from './phase1a-measured-workflow.js';
import { initializeKit, freezeExperiment, checkKit } from './phase1a-validation-kit.js';
import { discoverBirth, sampleOwnedTrees } from './phase1a-process-sampling.js';

const [action, argument, extra] = process.argv.slice(2);
if (action === 'h4b' && ['serial', 'copies-2', 'copies-3'].includes(argument ?? '')) {
  const result = await runH4b(argument as 'serial' | 'copies-2' | 'copies-3', true);
  process.stdout.write(JSON.stringify({ outcome: result.outcome, elapsedMs: result.totalElapsedMs, diskBytes: result.diskBytes, decision: result.decision }) + '\n');
  if (result.outcome !== 'passed') process.exitCode = 1;
} else if (action === 't02') {
  const result = await runT02(Number(argument ?? 0), extra === 'warm' ? 'warm' : 'cold'); process.stdout.write(JSON.stringify(result) + '\n'); if (result.outcome !== 'passed') process.exitCode = 1;
} else if (action === 'kit-init' && argument) process.stdout.write(JSON.stringify(initializeKit(argument)) + '\n');
else if (action === 'kit-freeze' && argument) process.stdout.write(JSON.stringify(freezeExperiment(argument)) + '\n');
else if (action === 'kit-check' && argument) process.stdout.write(JSON.stringify(checkKit(argument)) + '\n');
else if (action === 'sample' && argument) {
  const roots = async (value: string) => { const pids = value.split(',').map(Number); if (pids.some(pid => !Number.isSafeInteger(pid) || pid <= 0)) throw new Error('INVALID_PROCESS_ROOT'); return Promise.all(pids.map(discoverBirth)); };
  const sample = await sampleOwnedTrees(await roots(argument), extra ? await roots(extra) : []);
  process.stdout.write(JSON.stringify(sample) + '\n');
}
else throw new Error('Usage: node --import tsx scripts/measure-phase1a.ts h4b serial|copies-2|copies-3; t02 BLOCK cold|warm; kit-init|kit-freeze|kit-check target/issue-33/KIT');
