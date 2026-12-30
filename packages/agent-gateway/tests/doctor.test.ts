import { expect, test } from 'vitest';
import { AgentDoctor, discoverExecutables, type DoctorOperations } from '../src/index.js';

const operations: DoctorOperations = {
  discover: async (command) => command === 'codex' ? ['C:/tools/codex.exe'] : [],
  version: async () => 'codex-cli 0.177.4',
  authenticate: async () => ({ status: 'unknown', guidance: 'Authentication probe not configured' }),
  handshake: async () => ({ status: 'ok', guidance: 'Controlled handshake succeeded' }),
};
const codex = { command: 'codex', identity: 'codex', capabilities: ['native'], versionPolicy: { minInclusive: '0.177.4', maxExclusive: '0.177.5', evidence: 'M0 measured 0.177.4 only' } } as const;

test('Doctor admits a newer installed version using authentication and a real handshake', async () => {
  const doctor = new AgentDoctor({ ...operations, version: async () => 'codex-cli 99.0.0', authenticate: async () => ({ status: 'ok', guidance: 'Existing login works' }) });
  const [report] = await doctor.diagnose([codex]);
  expect(report).toMatchObject({ identity: 'codex', state: 'green', ready: true, entries: [{ path: 'C:/tools/codex.exe', version: '99.0.0', support: 'supported', authentication: { status: 'ok' }, handshake: { status: 'ok' } }] });
});

test('Doctor folds codex-acp with native codex while preserving per-entry diagnostics', async () => {
  const doctor = new AgentDoctor({ ...operations,
    discover: async (command) => command === 'codex' ? ['C:/tools/codex.exe'] : ['C:/tools/codex-acp.exe'],
    version: async (path) => path.includes('codex-acp') ? '1.0.0' : 'codex-cli 0.177.4',
    authenticate: async (path) => ({ status: path.includes('codex-acp') ? 'failed' : 'ok', guidance: 'Check existing CLI login' }),
  });
  const reports = await doctor.diagnose([codex, { command: 'codex-acp', identity: 'wrapper', capabilities: ['acp'], versionPolicy: { minInclusive: '1.0.0', maxExclusive: '1.0.1', evidence: 'Controlled test policy only' } }]);
  expect(reports).toHaveLength(1);
  expect(reports[0]).toMatchObject({ identity: 'codex', state: 'green', ready: true, entries: [
    { authentication: { status: 'ok' }, handshake: { status: 'ok' } },
    { authentication: { status: 'failed' }, handshake: { status: 'ok' } },
  ] });
});

test('Doctor reports failed probes without leaking raw errors or aborting other diagnostics', async () => {
  const doctor = new AgentDoctor({ ...operations,
    authenticate: async () => { throw new Error('secret-token private credentials'); },
    handshake: async () => ({ status: 'failed', guidance: 'Check protocol compatibility' }),
  });
  const reports = await doctor.diagnose([codex]);
  expect(reports[0]).toMatchObject({ state: 'yellow', ready: false, entries: [{ authentication: { status: 'failed' }, handshake: { status: 'failed', guidance: 'Check protocol compatibility' } }] });
  expect(JSON.stringify(reports)).not.toMatch(/secret-token|private credentials/);
});

test('missing executables and unknown support/authentication never imply readiness', async () => {
  const doctor = new AgentDoctor(operations);
  const reports = await doctor.diagnose([codex, { command: 'agy', identity: 'agy', capabilities: ['acp'] }]);
  expect(reports).toMatchObject([
    { ready: false, state: 'yellow', entries: [{ support: 'supported', authentication: { status: 'unknown' }, handshake: { status: 'ok' } }] },
    { identity: 'agy', ready: false, state: 'red', entries: [] },
  ]);
  const unconfigured = await doctor.diagnose([{ command: 'codex', identity: 'codex', capabilities: [] }]);
  expect(unconfigured[0]).toMatchObject({ ready: false, entries: [{ support: 'supported', authentication: { status: 'unknown' }, handshake: { status: 'ok' } }] });
});

test('executable discovery respects Windows PATH/PATHEXT order and skips relative search directories', async () => {
  const paths = await discoverExecutables('codex', {
    platform: 'win32', searchPath: 'C:\\tools;C:\\other;C:\\tools;;relative', pathExt: '.EXE;.CMD;.PS1',
    isExecutable: async (path) => ['C:\\tools\\codex.EXE', 'C:\\other\\codex.CMD'].includes(path),
  });
  expect(paths).toEqual(['C:\\tools\\codex.EXE', 'C:\\other\\codex.CMD']);
  const posix = await discoverExecutables('agy', {
    platform: 'posix', searchPath: '/usr/bin:/usr/local/bin',
    isExecutable: async (path) => path === '/usr/local/bin/agy',
  });
  expect(posix).toEqual(['/usr/local/bin/agy']);
});

test('discovery/version failures remain diagnostic results and later tools are still examined', async () => {
  const doctor = new AgentDoctor({ ...operations,
    discover: async (command) => { if (command === 'broken') throw new Error('private home'); return ['C:/tools/codex.exe']; },
    version: async () => { throw new Error('private config'); },
  });
  const reports = await doctor.diagnose([{ command: 'broken', identity: 'broken', capabilities: [] }, codex]);
  expect(reports).toMatchObject([
    { identity: 'broken', state: 'red', ready: false, guidance: expect.stringContaining('discovery') },
    { identity: 'codex', state: 'yellow', ready: false, entries: [{ support: 'supported', guidance: expect.stringContaining('version') }] },
  ]);
  expect(JSON.stringify(reports)).not.toMatch(/private home|private config/);
});
