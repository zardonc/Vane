/** Deterministic ACP peer, never a real model or vendor compatibility receipt. */
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const http=process.argv[2]==='http';let server:Record<string,unknown>;
const send=(value:unknown)=>process.stdout.write(JSON.stringify(value)+'\n');
const reply=(id:unknown,result:unknown)=>send({jsonrpc:'2.0',id,result});
createInterface({input:process.stdin}).on('line',line=>{void(async()=>{
  const {id,method,params}=JSON.parse(line);
  if(method==='initialize')return reply(id,{protocolVersion:1,agentInfo:{name:'synthetic-future-agent',version:'99.0.0'},unknownFutureField:true,agentCapabilities:{mcpCapabilities:{http},sessionCapabilities:{close:{}}}});
  if(method==='session/new'){server=params.mcpServers[0];return reply(id,{sessionId:'synthetic-session'});}
  if(method==='session/close')return reply(id,{});
  if(method!=='session/prompt')return;
  const prompt=JSON.parse(params.prompt[0].text),client=new Client({name:'synthetic-acp-mcp',version:'99'});
  const environment=Object.fromEntries((server.env as {name:string;value:string}[]??[]).map(item=>[item.name,item.value]));
  const headers=Object.fromEntries((server.headers as {name:string;value:string}[]??[]).map(item=>[item.name,item.value]));
  const transport=http?new StreamableHTTPClientTransport(new URL(String(server.url)),{requestInit:{headers}})
    :new StdioClientTransport({command:String(server.command),args:server.args as string[],env:environment});
  try{
    await client.connect(transport);await client.listTools();
    const result=await client.callTool({name:'search_knowledge',arguments:{projectId:prompt.toolCallContext.projectId,query:'safe'}});if(result.isError)throw new Error('Authenticated MCP failed');
    const forged=await client.callTool({name:'search_knowledge',arguments:{projectId:'forged-project',query:'safe'}});if(!forged.isError)throw new Error('Scope bypass');
    if(http){const response=await fetch(String(server.url).replace('/mcp','/api/runbooks'),{headers});if(response.status!==403)throw new Error('Management scope bypass');}
  }finally{await client.close();}
  send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'synthetic-session',update:{sessionUpdate:'future_unknown_event',unknown:true}}});
  const text=prompt.goal.includes('structured_gate')?'{"verdict":"pass","issues":[]}':'---\ntype: Rule\nstatus: stable\nx_vane:\n  layer: L2\n---\nSynthetic ACP proposal\n';
  send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'synthetic-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
  reply(id,{stopReason:'end_turn',unknownFutureField:true});
})().catch(()=>{process.stderr.write('SYNTHETIC_ACP_FAILED\n');process.exit(1);});});
