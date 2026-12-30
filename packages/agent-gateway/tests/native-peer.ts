/** Synthetic stdio peer. Envelopes follow M0 recordings and installed schemas;
 * text, IDs and subsequent behavior are controlled, never recorded model output. */
import { createInterface } from 'node:readline';
import { spawn, execFileSync } from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
const protocol = process.argv[2];
const mode = process.argv[3] ?? 'text';
const send = (message: unknown) => process.stdout.write(JSON.stringify(message) + '\n');
const reply = (id: unknown, result: unknown) => send({ jsonrpc: '2.0', id, result });
const notify = (method: string, params: unknown) => send({ jsonrpc: '2.0', method, params });
const nativeUsage = { totalTokens: 24559, inputTokens: 24554, outputTokens: 5, cachedInputTokens: 3840, reasoningOutputTokens: 0 };
let promptId: unknown;
let earlyTurnId: unknown;
let configured = false;
let resumed = false;
let sessionCwd = '';
let vaneServer:{url?:string;bearer_token_env_var?:string;command?:string;args?:string[];env?:Record<string,string>}|undefined;
async function proposeOverMcp(prompt:string):Promise<void>{
  const {Client}=await import('@modelcontextprotocol/sdk/client/index.js');
  const {StreamableHTTPClientTransport}=await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const {StdioClientTransport}=await import('@modelcontextprotocol/sdk/client/stdio.js');
  if(!vaneServer)throw new Error('MCP missing');
  const context=JSON.parse(prompt.split('\n\n')[0]!).toolCallContext,client=new Client({name:'recorded-native-proposer',version:'1'});
  const transport=vaneServer.url?new StreamableHTTPClientTransport(new URL(vaneServer.url),{requestInit:{headers:{Authorization:`Bearer ${process.env[vaneServer.bearer_token_env_var??'VANE_SESSION_TOKEN']}`}}}):new StdioClientTransport({command:vaneServer.command??'',...(vaneServer.args?{args:vaneServer.args}:{}),env:{...Object.fromEntries(Object.entries(process.env).filter((entry):entry is [string,string]=>entry[1]!==undefined)),...vaneServer.env}});
  try{await client.connect(transport);const tools=await client.listTools();if(!tools.tools.some(tool=>tool.name==='propose_knowledge_patch'))throw new Error('Tool missing');
    const result=await client.callTool({name:'propose_knowledge_patch',arguments:{...context,packId:'project',path:'native-card.md',content:'---\ntype: Rule\nstatus: stable\nx_vane:\n  layer: L2\n---\nNative MCP proposal\n',appliesTo:[],evidence:['Recorded native public tool call']}});
    if(result.isError)throw new Error('Proposal denied');
    const forged=await client.callTool({name:'propose_knowledge_patch',arguments:{...context,projectId:'other',packId:'project',path:'forged.md',content:'---\ntype: Rule\n---\n',appliesTo:[],evidence:['forged']}});if(!forged.isError)throw new Error('Scope not enforced');
  }finally{await client.close();}
}
const finish = (text = 'Hello') => {
  if (protocol === 'codex') {
    notify('item/agentMessage/delta', { threadId: 'thread-1', turnId: 'native-turn-1', itemId: 'item-1', delta: text });
    notify('turn/completed', { threadId: 'thread-1', turn: { id: 'native-turn-1', status: 'completed', error: null } });
  } else {
    notify('session/update', { sessionId: 'session-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
    reply(promptId, { stopReason: 'end_turn' });
  }
};
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  const { id, method, params } = message;
  if (id === 'future-request' && message.error?.code === -32601) {
    if (earlyTurnId !== undefined) reply(earlyTurnId, { turn: { id: 'native-turn-1', status: 'inProgress' } });
    return finish();
  }
  if (!method && id === 'permission-1') {
    const allowed = protocol === 'codex' ? message.result?.decision === 'accept' : message.result?.outcome?.optionId === 'allow-once';
    return finish(allowed ? 'Approved' : 'Denied');
  }
  if (method === 'initialize') {
    if (mode === 'orphan') spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' });
    return reply(id, protocol === 'codex' ? { userAgent: 'synthetic', ...(mode === 'mcp-http'||mode==='mcp-propose-http' ? { mcpCapabilities: { http: true } } : {}) }
      : { protocolVersion: 1, agentCapabilities: mode === 'no-resume' ? {} : { ...(mode === 'mcp-http' ? { mcpCapabilities: { http: true } } : {}), loadSession: mode !== 'resume-error', sessionCapabilities: { ...(mode === 'load-only' ? {} : { resume: {} }), close: {} } } });
  }
  if (method === 'thread/start' || method === 'thread/resume') {
    sessionCwd = params.cwd;
    if(mode==='capture-context-no-close')writeFileSync(join(sessionCwd,`peer-${process.pid}`),'ready');
    vaneServer=params.config?.mcp_servers?.vane;
    configured = params.config?.mcp_servers?.vane_test?.command === process.execPath;
    if (mode.startsWith('mcp-')) configured = mode === 'mcp-http' ? params.config?.mcp_servers?.vane?.url === 'http://127.0.0.1:1420/mcp' : params.config?.mcp_servers?.vane?.command === process.execPath;
    if (method === 'thread/resume') resumed = true;
    if(mode==='slow-start')return setTimeout(()=>reply(id,{thread:{id:'thread-1'}}),2000);
    return reply(id, { thread: { id: 'thread-1' } });
  }
  if (method === 'session/new') { configured = mode.startsWith('mcp-') ? (mode === 'mcp-http' ? params.mcpServers?.[0]?.type === 'http' : params.mcpServers?.[0]?.command === process.execPath) : params.mcpServers?.[0]?.name === 'vane_test' && params.mcpServers[0].command === process.execPath; return reply(id, { sessionId: 'session-1' }); }
  if (method === 'session/resume' || method === 'session/load') {
    if (mode === 'resume-error') return send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'secret-diagnostic' } });
    resumed = true; return reply(id, {});
  }
  if (method === 'thread/unsubscribe'&&mode==='capture-context-no-close') return;
  if (method === 'session/close' || method === 'thread/unsubscribe') return reply(id, {});
  if (method === 'turn/start') {
    if (mode === 'early-future-request') {
      earlyTurnId = id;
      return send({ id: 'future-request', method: 'future/ping' });
    }
    if (mode === 'early') { finish(); return reply(id, { turn: { id: 'native-turn-1', status: 'completed' } }); }
    reply(id, { turn: { id: 'native-turn-1', status: 'inProgress' } });
    if (mode === 'malformed-approval') return send({id: 'bad-approval', method: 'item/commandExecution/requestApproval'});
    if (mode.startsWith('future-request-')) {
      const value = mode.slice('future-request-'.length);
      return send({id: 'future-request', method: 'future/ping',
        ...(value === 'missing' ? {} : {params: value === 'null' ? null : value === 'array' ? [] : 'opaque'})});
    }
    if(mode==='capture-context'||mode==='capture-context-no-close')return finish(params.input[0].text);
    if(mode.startsWith('mcp-propose-'))return void proposeOverMcp(params.input[0].text).then(()=>finish('Proposal submitted with scoped MCP')).catch(()=>finish('MCP unavailable'));
    if (mode === 'disconnect' || mode === 'orphan') return process.exit(1);
    if (mode === 'permission' || mode === 'stale-permission') return send({ id: 'permission-1', method: 'item/commandExecution/requestApproval', params: { threadId: 'thread-1', turnId: mode === 'stale-permission' ? 'old-turn' : 'native-turn-1', itemId: 'item-1', startedAtMs: 1, command: 'secret-command', cwd: 'secret-path' } });
    if (mode === 'hang') return;
    if (mode === 'observe') {
      for (const [index,args] of [['--test','--test-reporter=tap',process.argv[5]!],['--test','--test-reporter=tap',process.argv[4]!]].entries()) {
        const output=execFileSync(process.execPath,args,{cwd:sessionCwd,windowsHide:true,encoding:'utf8'});
        notify('item/completed',{threadId:'thread-1',turnId:'native-turn-1',item:{id:`command-${index}`,type:'commandExecution',
          command:[JSON.stringify(process.execPath),...args.map(value=>JSON.stringify(value))].join(' '),cwd:sessionCwd,exitCode:0,aggregatedOutput:output}});
      }
    }
    if (mode === 'future') { notify('future/event', { newField: true }); notify('item/agentMessage/delta', { threadId: 'thread-1', turnId: 'old-turn', delta: 'Old feedback' }); }
    if (mode === 'usage') {
      notify('thread/tokenUsage/updated', { threadId: 'thread-1', turnId: 'native-turn-1', tokenUsage: { total: nativeUsage, last: nativeUsage, modelContextWindow: 258400 } });
      notify('item/completed', { threadId: 'thread-1', turnId: 'native-turn-1', item: { id: 'compaction-1', type: 'contextCompaction' } });
    }
    notify('item/agentMessage/delta', { threadId: 'thread-1', turnId: 'native-turn-1', itemId: 'item-1', delta: mode.startsWith('mcp') ? configured ? 'MCP injected' : 'MCP absent' : mode === 'resume' && resumed ? 'Resumed' : 'Hello' });
    notify('turn/completed', { threadId: 'thread-1', turn: { id: 'native-turn-1', status: 'completed', error: null } });
  }
  if (method === 'session/prompt') {
    promptId = id;
    if (mode === 'disconnect' || mode === 'orphan') return process.exit(1);
    if (mode === 'permission' || mode === 'stale-permission') return send({ jsonrpc: '2.0', id: 'permission-1', method: 'session/request_permission', params: { sessionId: mode === 'stale-permission' ? 'old-session' : params.sessionId, toolCall: { toolCallId: 'item-1', title: 'secret-command' }, options: [ { optionId: 'allow-once', name: 'Once', kind: 'allow_once' }, { optionId: 'deny-once', name: 'Deny', kind: 'reject_once' } ] } });
    if (mode === 'hang') return;
    if (mode === 'usage') {
      notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate: 'usage_update', used: 0, size: 1048576 } });
      notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate: 'usage_update', used: 17939, size: 1048576, _meta: { antigravity: { turnUsage: { totalTokens: 17939, inputTokens: 17897, outputTokens: 42, cachedReadTokens: 0, thoughtTokens: 40 } } } } });
      notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate: 'compaction_update', compactionId: 'compaction-1', status: 'completed' } });
    }
    notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: mode.startsWith('mcp') ? configured ? 'MCP injected' : 'MCP absent' : mode === 'resume' && resumed ? 'Resumed' : 'Hello' } } });
    reply(id, { stopReason: 'end_turn', ...(mode === 'usage' ? { usage: { totalTokens: 17939, inputTokens: 17897, outputTokens: 42, cachedReadTokens: 0, thoughtTokens: 40 } } : {}) });
  }
});
