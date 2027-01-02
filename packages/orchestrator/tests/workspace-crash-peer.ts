import { readFileSync } from 'node:fs';
import { acquireEntityLock } from '@vane/agent-gateway';
import { RuntimeStore } from '../src/store/runtime-store.js';
import { WorkspaceService } from '../src/workspace/service.js';
import type { WorkspacePrepare, WorkspacePhase } from '../src/workspace/types.js';

const input=JSON.parse(readFileSync(process.argv[2]!,'utf8')) as {request:WorkspacePrepare;database:string;binary:string;phase:WorkspacePhase};
const store=new RuntimeStore(input.database);
const service=new WorkspaceService(store,{locks:{acquire:(path,signal)=>acquireEntityLock(input.binary,path,signal)},checkpoint:async record=>{
  if(record.phase===input.phase){process.send?.({type:'checkpoint',record});await new Promise<void>(()=>{});}
}});
process.on('message',()=>{});
try{await service.prepare(input.request);process.send?.({type:'unexpected-completion'});}
catch(error){process.send?.({type:'error',message:error instanceof Error?error.message:'unknown'});}
