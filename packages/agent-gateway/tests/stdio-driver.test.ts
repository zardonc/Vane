import { expect, test, vi } from 'vitest';
import { CodexAppServerDriver, StdioTransport } from '../src/index.js';
import { alive, ownedTree } from './owned-processes.js';
import { captureCleanup } from './cleanup-evidence.js';

test.each([
  ['malformed JSON', 'process.stdout.write("secret-invalid\\n")'],
  ['invalid envelope', 'process.stdout.write("[]\\n")'],
  ['oversized line', 'process.stdout.write("x".repeat(262145))'],
  ['notification flood', 'for(let i=0;i<4097;i++) process.stdout.write(JSON.stringify({method:"synthetic",params:{}})+"\\n")'],
])('bounded stdio rejects %s and removes its owned supervisor', async (_, script) => {
  const transport = new StdioTransport({ command: process.execPath, args: ['-e', script] }, process.cwd());
  const failure = await transport.failure;
  expect(failure.message).toMatch(/invalid_message|message_too_large|transport_limit/);
  expect(failure.message).not.toContain('secret');
  await transport.close();
  expect(alive(transport.processId!)).toBe(false);
});
test('startup failure and stalled handshakes have safe errors and bounded cleanup', async () => {
  for (const options of [{ command: 'vane-synthetic-missing-executable' }, { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] }]) {
    let pid = 0;
    const driver = new CodexAppServerDriver({ ...options, timeoutMs: 400, onProcessStarted: (value) => { pid = value; } });
    await expect(driver.startSession({ taskId: 'task', runnerId: 'runner', cwd: process.cwd() })).rejects.toThrow(/transport_failed|request_timeout/);
    expect(alive(pid)).toBe(false);
  }
});
test('successful transport close removes every captured owned process', async () => {
  const transport = new StdioTransport({ command: process.execPath, args: ['-e', 'process.stdout.write(JSON.stringify({method:"ready",params:{}})+"\\n");setInterval(() => {},1000)'] }, process.cwd());
  const reader = transport.stream.readable.getReader();
  expect((await reader.read()).value).toMatchObject({ method: 'ready' });
  const owned = await ownedTree(transport.processId!);
  await transport.close();
  expect(owned.filter(alive)).toEqual([]);
  reader.releaseLock();
});

test.skipIf(process.platform !== 'win32')('close captures and physically stops every generation of the owned stdio tree', async () => {
  const grandchild = 'setInterval(() => {},1000)';
  const provider = `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e',${JSON.stringify(grandchild)}],{stdio:'ignore',windowsHide:true});child.once('spawn',()=>{process.stdout.write(JSON.stringify({method:'ready',params:{provider:process.pid,descendant:child.pid}})+'\\n');});setInterval(()=>{},1000);`;
  const transport = new StdioTransport({ command: process.execPath, args: ['-e', provider] }, process.cwd());
  const reader = transport.stream.readable.getReader();
  try {
    const message = (await reader.read()).value as { params: { provider: number; descendant: number } };
    const owned = [transport.processId!, message.params.provider, message.params.descendant];
    expect(owned.every(alive)).toBe(true);
    await captureCleanup('multigeneration-first-close', () => transport.close());
    expect(owned.filter(alive)).toEqual([]);
  } finally { reader.releaseLock(); await captureCleanup('multigeneration-close', () => transport.close()); }
});

test.skipIf(process.platform!=='win32')('close rechecks an inaccessible exited process instead of failing its stop fence',async()=>{
  const transport=new StdioTransport({command:process.execPath,args:['-e','process.stdout.write(JSON.stringify({method:"ready",params:{}})+"\\n");setInterval(()=>{},1000)']},process.cwd());
  const reader=transport.stream.readable.getReader();let denied=0;
  const kill=process.kill.bind(process);
  try{
    expect((await reader.read()).value).toMatchObject({method:'ready'});
    const owned=await ownedTree(transport.processId!);
    const probe=vi.spyOn(process,'kill').mockImplementation((pid,signal)=>{
      if(signal===0&&owned.includes(pid)){denied++;throw Object.assign(new Error('kill EPERM'),{code:'EPERM'});}
      return kill(pid,signal);
    });
    try{await transport.close();}finally{probe.mockRestore();}
    expect(denied).toBeGreaterThan(0);expect(owned.filter(alive)).toEqual([]);
  }finally{vi.restoreAllMocks();await transport.close().catch(()=>{});reader.releaseLock();}
});

test.skipIf(process.platform!=='win32')('close does not confirm an inaccessible PID still present in the process inventory',async()=>{
  const transport=new StdioTransport({command:process.execPath,args:['-e','process.stdout.write(JSON.stringify({method:"ready",params:{}})+"\\n");setInterval(()=>{},1000)']},process.cwd());
  const reader=transport.stream.readable.getReader(),kill=process.kill.bind(process);
  try{
    expect((await reader.read()).value).toMatchObject({method:'ready'});
    const owned=await ownedTree(transport.processId!);
    vi.spyOn(process,'kill').mockImplementation((pid,signal)=>{
      if(signal===0&&owned.includes(pid))throw Object.assign(new Error('kill EPERM'),{code:'EPERM'});
      return kill(pid,signal);
    });
    const inventory=vi.spyOn(transport as unknown as {windowsProcessIds():Promise<ReadonlySet<number>>},'windowsProcessIds')
      .mockResolvedValue(new Set(owned));
    await expect(transport.close()).rejects.toThrow('cleanup_timeout');
    // The supervisor has exited, but its previously captured cohort must still
    // be verified on retry rather than silently accepted or caching the timeout.
    inventory.mockRejectedValue(new Error('cleanup_inspection_failed'));
    await expect(transport.close()).rejects.toThrow('cleanup_inspection_failed');
  }finally{vi.restoreAllMocks();await transport.close().catch(()=>{});reader.releaseLock();}
});

test('concurrent close callers wait until the captured provider and grandchild tree is gone', async () => {
  for (let sample = 0; sample < 3; sample++) {
    const script = 'require("node:child_process").spawn(process.execPath,["-e","setInterval(() => {},1000)"],{stdio:"ignore"});'
      + 'setTimeout(() => process.stdout.write(JSON.stringify({method:"ready",params:{}})+"\\n"),50);setInterval(() => {},1000)';
    const transport = new StdioTransport({ command: process.execPath, args: ['-e', script] }, process.cwd());
    const reader = transport.stream.readable.getReader();
    try {
      expect((await reader.read()).value).toMatchObject({ method: 'ready' });
      const owned = await ownedTree(transport.processId!);
      if (process.platform === 'win32') expect(owned.length).toBeGreaterThanOrEqual(3);
      await captureCleanup('stdio-concurrent', () => Promise.all([transport.close(), transport.close()]));
      expect(owned.filter(alive)).toEqual([]);
    } finally { await captureCleanup('stdio-concurrent-finally', () => transport.close()); reader.releaseLock(); }
  }
});

test.skipIf(process.platform!=='win32')('close confirms fresh OS absence after a successful stale PID probe',async()=>{
  const transport=new StdioTransport({command:process.execPath,args:['-e','process.stdout.write(JSON.stringify({method:"ready",params:{}})+"\\n");setInterval(()=>{},1000)']},process.cwd());
  const reader=transport.stream.readable.getReader();let successfulProbes=0;
  const kill=process.kill.bind(process);
  try{
    expect((await reader.read()).value).toMatchObject({method:'ready'});
    const owned=await ownedTree(transport.processId!);
    expect(owned.every(alive)).toBe(true);
    // Only the signal-0 liveness result is synthetic. The captured native tree,
    // taskkill, close event and fresh OS inventory retain their real behavior.
    const probe=vi.spyOn(process,'kill').mockImplementation((pid,signal)=>{
      if(signal===0&&owned.includes(pid)){successfulProbes++;return true;}
      return kill(pid,signal);
    });
    let closeError:unknown;
    try{await transport.close();}catch(error){closeError=error;}finally{probe.mockRestore();}
    const physicalAlive=owned.filter(alive);
    expect(successfulProbes).toBeGreaterThan(0);expect(physicalAlive).toEqual([]);expect(closeError).toBeUndefined();
  }finally{vi.restoreAllMocks();await transport.close().catch(()=>{});reader.releaseLock();}
});

test.skipIf(process.platform!=='win32')('close keeps a successful PID probe fenced while fresh inventory still reports it',async()=>{
  const transport=new StdioTransport({command:process.execPath,args:['-e','process.stdout.write(JSON.stringify({method:"ready",params:{}})+"\\n");setInterval(()=>{},1000)']},process.cwd());
  const reader=transport.stream.readable.getReader(),kill=process.kill.bind(process);
  try{
    expect((await reader.read()).value).toMatchObject({method:'ready'});
    const owned=await ownedTree(transport.processId!);
    vi.spyOn(process,'kill').mockImplementation((pid,signal)=>signal===0&&owned.includes(pid)?true:kill(pid,signal));
    // Model a retained cohort still present in OS inventory. A successful PID
    // probe cannot bypass the original deadline, unknown fence or retry checks.
    const inventory=vi.spyOn(transport as unknown as {windowsProcessIds():Promise<ReadonlySet<number>>},'windowsProcessIds')
      .mockResolvedValue(new Set(owned));
    await expect(transport.close()).rejects.toThrow('cleanup_timeout');expect(inventory).toHaveBeenCalled();
    inventory.mockRejectedValue(new Error('cleanup_inspection_failed'));
    await expect(transport.close()).rejects.toThrow('cleanup_inspection_failed');
  }finally{vi.restoreAllMocks();await transport.close().catch(()=>{});reader.releaseLock();}
});
