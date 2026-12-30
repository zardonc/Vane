import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RpcPeer } from './rpc.js';
import { sanitize } from './recording.js';

type ObjectValue = Record<string, unknown>;
type LiveOptions = { driver: string; command: string; args: readonly string[]; handshakeOnly: boolean; mcpOnly: boolean };
function object(value: unknown): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('unexpected_response');
  return value as ObjectValue;
}

async function configHashes(): Promise<readonly string[]> {
  const paths = [join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'config.toml'),
    join(homedir(), '.gemini', 'settings.json')];
  return Promise.all(paths.map(async (path) => {
    try { return createHash('sha256').update(await readFile(path)).digest('hex'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent'; throw error; }
  }));
}

async function codex(peer: RpcPeer, options: LiveOptions): Promise<unknown> {
  await peer.request('initialize', { clientInfo: { name: 'vane_protocol_probe', version: '0.1.0' },
    capabilities: { experimentalApi: true } });
  peer.send({ method: 'initialized', params: {} });
  if (options.handshakeOnly) return;
  if (options.mcpOnly) return mcpIsolation(peer);
  const started = await peer.request('thread/start', { cwd: process.cwd(), ephemeral: true,
    approvalPolicy: 'never', sandbox: 'read-only' });
  const threadId = object(object(started.result).thread).id;
  if (typeof threadId !== 'string') throw new Error('missing_thread_id');
  await peer.request('turn/start', { threadId, input: [{ type: 'text', text: 'Reply with OK only. Do not use tools, read files, write files, or execute commands.', textElements: [] }] });
  const completed = await peer.waitFor((message) => message.method === 'turn/completed' && object(message.params).threadId === threadId);
  if (object(object(completed.params).turn).status !== 'completed') throw new Error('turn_failed');
}

async function mcpIsolation(peer: RpcPeer): Promise<ObjectValue> {
  const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
  const path = fileURLToPath(new URL(`./mcp-peer${extension}`, import.meta.url));
  const common = { cwd: process.cwd(), ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only' };
  const injected = await peer.request('thread/start', { ...common, config: { mcp_servers: {
    vane_probe: { command: process.execPath, args: ['--import', 'tsx', path], startup_timeout_sec: 10 },
  } } });
  const threadId = object(object(injected.result).thread).id;
  const discovered = await peer.request('mcpServerStatus/list', { threadId, serverName: 'vane_probe' });
  const clean = await peer.request('thread/start', common);
  const cleanId = object(object(clean.result).thread).id;
  const absent = await peer.request('mcpServerStatus/list', { threadId: cleanId, serverName: 'vane_probe' });
  const injectedData = object(discovered.result).data;
  const cleanData = object(absent.result).data;
  const toolFound = JSON.stringify(injectedData).includes('vane_probe_ping');
  const isolated = Array.isArray(cleanData) && cleanData.length === 0;
  if (!toolFound || !isolated) throw new Error('mcp_isolation_not_verified');
  return { sessionScopedConfig: true, controlledToolDiscovered: toolFound, absentInCleanThread: isolated, modelCalls: 0 };
}

async function acp(peer: RpcPeer, handshakeOnly: boolean): Promise<void> {
  await peer.request('initialize', { protocolVersion: 1, clientInfo: { name: 'vane_protocol_probe', version: '0.1.0' },
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  if (handshakeOnly) return;
  const session = await peer.request('session/new', { cwd: process.cwd(), mcpServers: [] });
  const sessionId = object(session.result).sessionId;
  if (typeof sessionId !== 'string') throw new Error('missing_session_id');
  const completed = await peer.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Reply with OK only. Do not use tools, read files, write files, or execute commands.' }] });
  if (object(completed.result).stopReason !== 'end_turn') throw new Error('turn_not_completed');
}

export async function liveProbe(options: LiveOptions): Promise<boolean> {
  const before = await configHashes();
  const peer = new RpcPeer(options.command, options.args, 45_000);
  let error: string | undefined;
  let mcpEvidence: unknown;
  try {
    if (options.driver === 'codex') mcpEvidence = await codex(peer, options);
    else if (options.driver === 'agy') await acp(peer, options.handshakeOnly);
    else throw new Error('unknown_driver');
  } catch (failure) { error = failure instanceof Error ? failure.message : 'probe_failed'; }
  finally { await peer.close(); }
  const after = await configHashes();
  const configUnchanged = before.every((hash, index) => hash === after[index]);
  console.log(JSON.stringify({ source: 'real-installed-cli', driver: options.driver, handshakeOnly: options.handshakeOnly,
    mcpOnly: options.mcpOnly, mcpEvidence, ok: !error && configUnchanged, error, configUnchanged,
    configHashes: { before, after }, messages: sanitize(peer.messages) }));
  return !error && configUnchanged;
}
