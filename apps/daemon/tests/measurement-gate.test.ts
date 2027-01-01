import { spawn } from 'node:child_process';
import { expect, test } from 'vitest';

test('H4b gate survives a reset peer and continues accepting workload records', async ({ onTestFinished }) => {
  const moduleUrl = new URL('../../../scripts/phase1a-measured-workflow.ts', import.meta.url).href;
  const script = `
    import { strict as assert } from 'node:assert';
    import { connect } from 'node:net';
    import { once } from 'node:events';
    import { createH4bGate } from ${JSON.stringify(moduleUrl)};
    const peers = [];
    let received;
    const gate = createH4bGate(peer => { peers.push(peer); received(peer); });
    gate.listen(0, '127.0.0.1');
    await once(gate, 'listening');
    async function peer(cwd) {
      const ready = new Promise(done => { received = done; });
      const client = connect(gate.address().port, '127.0.0.1');
      await once(client, 'connect');
      client.write(JSON.stringify({ cwd, pid: process.pid, descendantPid: process.pid, workDurationMs: 1 }) + '\\n');
      return { client, serverPeer: await ready };
    }
    const reset = await peer('reset-workload');
    const resetClosed = new Promise(done => reset.serverPeer.socket.once('close', done));
    reset.client.resetAndDestroy();
    await resetClosed;
    const healthy = await peer('healthy-workload');
    const healthyClosed = new Promise(done => healthy.serverPeer.socket.once('close', done));
    healthy.client.end();
    await healthyClosed;
    assert.deepEqual(peers.map(peer => peer.cwd), ['reset-workload', 'healthy-workload']);
    await new Promise((done, fail) => gate.close(error => error ? fail(error) : done()));
    console.log(JSON.stringify({ resetClosed: true, peers: peers.map(peer => peer.cwd) }));
  `;
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { windowsHide: true });
  onTestFinished(() => { if (child.exitCode === null) child.kill(); });
  const result = await new Promise<{ exit: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    let stdout = '', stderr = '';
    child.stdout.on('data', bytes => { stdout += bytes.toString(); });
    child.stderr.on('data', bytes => { stderr += bytes.toString(); });
    child.on('error', reject);
    child.on('close', exit => resolve({ exit, stdout, stderr }));
  });
  expect(result.exit, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ resetClosed: true, peers: ['reset-workload', 'healthy-workload'] });
});
