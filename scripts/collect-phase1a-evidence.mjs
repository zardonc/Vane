import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { Buffer } from 'node:buffer';

// No test concurrency/timeout overrides. Only Windows libtest's heavy native
// processes are serialized; Vitest uses the checked-in default configuration.
const root = process.cwd(), output = resolve(process.env.VANE_EVIDENCE_OUTPUT_DIR ?? 'target/issue-32'); mkdirSync(output, { recursive: true });
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim();
const nativeName = process.platform === 'win32' ? 'vane-mcp.exe' : 'vane-mcp';
const binary = resolve('target/debug', nativeName);
const files = () => git('ls-files', '--cached', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean).sort()
  .filter(path => existsSync(path) && statSync(path).isFile()).map(path => ({ path, sha256: sha256(readFileSync(path)) }));
const sourceSnapshot = () => {
  const manifest = files(), index = resolve(git('rev-parse', '--git-path', 'index'));
  return { head: git('rev-parse', 'HEAD'), files: manifest, manifestSha256: sha256(JSON.stringify(manifest)), indexSha256: sha256(readFileSync(index)) };
};
const safeLog = text => text.replace(/(Bearer\s+|vane-auth\.)([A-Za-z0-9_-]+)/gi, '$1[REDACTED]')
  .replace(/("(?:managementToken|sessionToken|token)"\s*:\s*")[^"]+"/g, '$1[REDACTED]"');
const receiptPath = join(output, 'receipt.json');
const scenarioPaths = () => {
  // Public fixtures retain this canonical directory even when the receipt
  // goes to a separate repair/archive output namespace.
  const directory = resolve('target/issue-32/scenarios');
  return existsSync(directory) ? readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory())
    .map(entry => join(directory, entry.name, 'evidence.json')).filter(existsSync) : [];
};
const cleanupPaths = () => {
  const directory = join(output, 'cleanup-diagnostics');
  return existsSync(directory) ? readdirSync(directory).filter(name => name.endsWith('.json')).map(name => join(directory, name)) : [];
};
if (process.argv.includes('--seal')) {
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')), after = sourceSnapshot();
  if (JSON.stringify(receipt.sourceBefore.files) !== JSON.stringify(receipt.sourceAfter.files)
    || JSON.stringify(after.files) !== JSON.stringify(receipt.sourceAfter.files)) throw new Error('SOURCE_CHANGED_SINCE_CHECKS');
  receipt.commit = after.head; receipt.sealedSource = after; receipt.sealedAt = new Date().toISOString();
  writeFileSync(receiptPath, JSON.stringify(receipt, null, 2)); process.stdout.write(`Sealed ${after.head}\n`);
} else {
  if (existsSync(join(output, 'default-tests.json')) || existsSync(receiptPath)) throw new Error('OUTPUT_ALREADY_CONTAINS_EVIDENCE');
  const cargo = execFileSync('rustup', ['which', 'cargo'], { encoding: 'utf8', windowsHide: true }).trim();
  const environment = { ...process.env, ...(process.platform === 'win32' ? { RUST_TEST_THREADS: '1' } : {}) };
  environment.PATH = `${dirname(cargo)}${process.platform === 'win32' ? ';' : ':'}${environment.PATH ?? ''}`;
  const target = environment.CARGO_TARGET_DIR ?? resolve('target/native'); environment.CARGO_TARGET_DIR = target;
  const version = (command, args) => execFileSync(command, args, { encoding: 'utf8', windowsHide: true }).trim();
  const commands = [], before = sourceSnapshot(), previousScenarios = new Set(scenarioPaths()), previousCleanup = new Set(cleanupPaths());
  const run = async (id, command, category) => {
    const start = performance.now(), chunks = [];
    const result = await new Promise(done => {
      const child = spawn(command, { cwd: root, env: environment, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', bytes => chunks.push(bytes)); child.stderr.on('data', bytes => chunks.push(bytes));
      child.on('error', error => { chunks.push(Buffer.from(error.message)); done({ exit: null, error: error.code }); });
      child.on('close', (exit, signal) => done({ exit, signal }));
    });
    const log = join(output, `${id}.log`), text = safeLog(Buffer.concat(chunks).toString()); writeFileSync(log, text);
    const record = { id, command, category, cwd: root, durationMs: performance.now() - start, ...result, exitCode: result.exit, log, logSha256: sha256(readFileSync(log)) };
    if (category === 'native-runtime') {
      const summaries = [...text.matchAll(/test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored; (\d+) measured; (\d+) filtered out/g)];
      record.counts = summaries.reduce((sum, row) => ({ passed: sum.passed + Number(row[1]), failed: sum.failed + Number(row[2]), skipped: sum.skipped + Number(row[3]), filtered: sum.filtered + Number(row[5]) }), { passed: 0, failed: 0, skipped: 0, filtered: 0 });
      record.counts.collected = record.counts.passed + record.counts.failed + record.counts.skipped;
      if (!record.counts.collected) record.zeroCollection = true;
    }
    commands.push(record); process.stdout.write(`${id}: exit=${result.exit}, ${(record.durationMs / 1000).toFixed(2)}s\n`);
    return record;
  };
  const metadata = JSON.parse(execFileSync(cargo, ['metadata', '--locked', '--offline', '--no-deps', '--format-version', '1'], { encoding: 'utf8', env: environment, windowsHide: true }));
  const tools = { node: process.version, git: version('git', ['--version']), cargo: version(cargo, ['--version']), rustc: version(execFileSync('rustup', ['which', 'rustc'], { encoding: 'utf8', windowsHide: true }).trim(), ['--version']),
    pnpm: process.platform === 'win32' ? version(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', 'pnpm --version']) : version('pnpm', ['--version']),
    declaredPackageManager: JSON.parse(readFileSync('package.json', 'utf8')).packageManager, vitest: JSON.parse(readFileSync('node_modules/vitest/package.json', 'utf8')).version,
    typescript: JSON.parse(readFileSync('node_modules/typescript/package.json', 'utf8')).version };
  const build = await run('native-build', `"${cargo}" build --locked -p vane-mcp`, 'compilation');
  if (build.exit === 0) { mkdirSync(resolve('target/debug'), { recursive: true }); copyFileSync(join(target, 'debug', nativeName), binary); environment.VANE_TEST_NATIVE_SHA256 = sha256(readFileSync(binary)); }
  environment.VANE_TEST_CLEANUP_EVIDENCE_DIR = join(output, 'cleanup-diagnostics');
  await run('native-tests', `"${cargo}" test --locked -p vane-mcp`, 'native-runtime');
  await run('clippy', `"${cargo}" clippy --locked -p vane-mcp --all-targets -- -D warnings`, 'static');
  await run('rust-format', `"${cargo}" fmt --all -- --check`, 'static');
  await run('build', 'pnpm build', 'compilation');
  await run('typecheck', 'pnpm typecheck', 'static');
  await run('lint', 'pnpm lint', 'static');
  await run('ui-bundle', 'pnpm --filter @vane/workbench-ui bundle', 'compilation');
  const report = join(output, 'default-tests.json');
  const testRun = await run('default-tests', `pnpm test --reporter=json --outputFile="${report}"`, 'default-runtime');
  let assertions = [];
  if (existsSync(report)) {
    writeFileSync(report, safeLog(readFileSync(report, 'utf8')));
    const parsed = JSON.parse(readFileSync(report, 'utf8')); assertions = parsed.testResults.flatMap(suite => suite.assertionResults.map(test => ({ file: suite.name, ...test })));
    testRun.reportSuccess = parsed.success === true;
    testRun.suiteFailures = parsed.testResults.filter(suite => suite.status === 'failed').map(suite => ({ file: suite.name, message: suite.message }));
    testRun.counts = { collected: assertions.length, passed: assertions.filter(test => test.status === 'passed').length,
      failed: assertions.filter(test => test.status === 'failed').length, skipped: assertions.filter(test => ['pending', 'skipped', 'todo', 'disabled'].includes(test.status)).length };
    testRun.reportSha256 = sha256(readFileSync(report)); testRun.zeroCollection = assertions.length === 0;
  } else testRun.zeroCollection = true;
  await run('diff-check', 'git diff --check', 'static');
  const scenarioTestNames = { 'dual-copy': 'workbench dual-copy barrier', 'replay-crash': 'Replay workbench survives abnormal daemon exit', 'runbook-replay': 'Replay workbench stops after two nonconverging rounds' };
  const scenarios = scenarioPaths().filter(path => !previousScenarios.has(path)).map(path => {
    const evidence = JSON.parse(readFileSync(path, 'utf8'));
    const actual = assertions.filter(test => test.fullName.includes(scenarioTestNames[evidence.scenario] ?? '__unmapped_scenario__'));
    evidence.tools = tools; evidence.command = testRun.command; evidence.commandExit = testRun.exit; evidence.reportSha256 = testRun.reportSha256;
    evidence.packageReceipt = receiptPath;
    evidence.actualResults = { collected: actual.length, passed: actual.filter(test => test.status === 'passed').length,
      failed: actual.filter(test => test.status === 'failed').length, skipped: actual.filter(test => ['pending', 'skipped', 'todo', 'disabled'].includes(test.status)).length };
    evidence.testResults = actual; evidence.sourceManifestSha256 = before.manifestSha256;
    evidence.limitations = ['Synthetic providers and Replay only; real authenticated Agent unverified', 'This host only; clean VM/other platform/human T02/H4b unverified', 'Cooperative protection is not an OS sandbox; ACP code writes disabled'];
    writeFileSync(path, JSON.stringify(evidence, null, 2));
    return { path, sha256: sha256(readFileSync(path)), evidence };
  });
  const measures = scenarios.flatMap(item => item.evidence.samples ?? []), grouped = {};
  for (const sample of measures) (grouped[sample.action.replace(/\/api\/tasks\/[^/]+/g, '/api/tasks/:id').replace(/\/api\/workspaces\/[^/]+/g, '/api/workspaces/:id')] ??= []).push(sample.durationMs);
  const percentile = (values, fraction) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * fraction) - 1)];
  const timings = Object.entries(grouped).map(([action, values]) => ({ action, n: values.length, p50Ms: percentile(values, .5), p95Ms: percentile(values, .95) }));
  const mapping = JSON.parse(readFileSync('docs/evidence/issue-32/scenarios.json', 'utf8'));
  const coverage = mapping.automated.map(group => {
    const selected = assertions.filter(test => group.files.some(file => test.file.replaceAll('\\', '/').endsWith(`/${file}`)));
    const durations = selected.filter(test => test.status === 'passed' && typeof test.duration === 'number').map(test => test.duration);
    return { ...group, collected: selected.length, passed: selected.filter(test => test.status === 'passed').length,
      failed: selected.filter(test => test.status === 'failed').length, skipped: selected.filter(test => ['pending', 'skipped', 'todo', 'disabled'].includes(test.status)).length,
      testDuration: durations.length ? { n: durations.length, p50Ms: percentile(durations, .5), p95Ms: percentile(durations, .95), interpretation: 'test case duration, not product latency' } : null };
  });
  const after = sourceSnapshot(), sourceChangedDuringChecks = JSON.stringify(before.files) !== JSON.stringify(after.files);
  const failed = sourceChangedDuringChecks || commands.some(command => command.exitCode !== 0 || command.zeroCollection || command.counts?.failed > 0 || command.reportSuccess === false)
    || scenarios.length !== 3 || scenarios.some(item => item.evidence.outcome !== 'passed' || item.evidence.actualResults.passed !== 1) || coverage.some(group => group.collected === 0);
  const receipt = { schema: 1, generatedAt: new Date().toISOString(), platform: process.platform, architecture: process.arch, cwd: root, commit: before.head, sourceBefore: before, sourceAfter: after, sourceChangedDuringChecks,
    tools, cargoPaths: { target: metadata.target_directory, intermediate: metadata.build_directory },
    configuration: { defaultVitestSha256: sha256(readFileSync('vitest.config.ts')), lockfileSha256: sha256(readFileSync('pnpm-lock.yaml')), windowsNativeTestThreads: environment.RUST_TEST_THREADS ?? 'default', cleanupLimitMs: 5000, windowsInventoryLimitMs: 2500 },
    binary: existsSync(binary) ? { path: binary, sha256: sha256(readFileSync(binary)) } : null, commands, assertions, scenarios: scenarios.map(item => ({ path: item.path, sha256: item.sha256 })), timings,
    coverage, deferred: mapping.deferred, scenarioMappingSha256: sha256(readFileSync('docs/evidence/issue-32/scenarios.json')),
    cleanupDiagnostics: cleanupPaths().filter(path => !previousCleanup.has(path)).map(path => ({ path, sha256: sha256(readFileSync(path)), metadata: JSON.parse(readFileSync(path, 'utf8')) })),
    conclusion: failed ? 'failed' : 'passed-current-local-automation', limitations: ['Real authenticated Agent unverified', 'Clean VM and human T02/H4b unverified', 'A platform result applies only to this executing host; configured CI is not executed CI', 'Cooperative protection is not an OS sandbox; ACP code writes disabled', 'p50/p95 are observed action durations with disclosed sample counts, not an SLO or T07 threshold'] };
  writeFileSync(receiptPath, JSON.stringify(receipt, null, 2)); process.stdout.write(`Receipt: ${receiptPath}; ${receipt.conclusion}\n`); process.exitCode = failed ? 1 : 0;
}
