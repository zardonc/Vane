import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { acquireEntityLock, ReplayDriver, NativeRuntimePlatform, type RuntimePlatformPort } from '@vane/agent-gateway';
import { RuntimeStore, RunnerRegistry, SessionManager, TaskService, WorkspaceService, WorkspaceDispatcher, ResourceCoordinator, DeliveryService, type DeliveryOptions, type WorkspaceOptions } from '../src/index.js';

export const binary=resolve(process.env.VANE_NATIVE_BINARY??'target/debug/vane-mcp.exe');
export async function fixture(options:{checkpoint?:DeliveryOptions['checkpoint'];targetCode?:string;contract?:'branch'|'baseline_patch';runtime?:RuntimePlatformPort;locks?:WorkspaceOptions['locks'];verificationRuntime?:RuntimePlatformPort;configure?:(source:string,git:(cwd:string,...args:string[])=>string)=>void}={}){
  const parent=resolve('target/issue-30/fixtures');mkdirSync(parent,{recursive:true});
  const root=mkdtempSync(join(parent,'case-')),source=join(root,'source');mkdirSync(source);
  const git=(cwd:string,...args:string[])=>execFileSync('git',['-c','core.hooksPath=','-c','gc.auto=0','-c','maintenance.auto=0','-C',cwd,...args],{windowsHide:true}).toString().trim();
  git(source,'init','-b','main');git(source,'config','core.autocrlf','false');git(source,'config','user.name','fixture');git(source,'config','user.email','fixture@example.invalid');
  writeFileSync(join(source,'code'),'base\r\n');writeFileSync(join(source,'old'),'rename me');writeFileSync(join(source,'delete'),'remove me');
  writeFileSync(join(source,'.gitignore'),'.env\nignored/\n.vane*/\n');git(source,'add','.');git(source,'commit','-m','baseline');
  const sha=git(source,'rev-parse','HEAD');if(options.targetCode){writeFileSync(join(source,'code'),options.targetCode);git(source,'add','code');git(source,'commit','-m','selected target');}
  const targetSha=git(source,'rev-parse','HEAD'),store=new RuntimeStore(join(root,'runtime.db'));store.putProject({id:'p',name:'p',cwd:source});
  options.configure?.(source,git);
  const registry=new RunnerRegistry(store);registry.create({id:'r',name:'r',driverType:'codex_app_server',command:[process.execPath,'fixture'],maxConcurrency:1,contextPolicy:{contextWindowTokens:1000}});
  const sessions=new SessionManager(store,registry,()=>new ReplayDriver([])),tasks=new TaskService(store,sessions,'owner',async()=>({prompt:'p',evidence:{}}),()=>{}),resources=new ResourceCoordinator();
  const runtime=options.runtime??new NativeRuntimePlatform(binary),workspaces=new WorkspaceService(store,{locks:options.locks??{acquire:(path,signal)=>acquireEntityLock(binary,path,signal)},runtime});
  const dispatcher=new WorkspaceDispatcher(store,workspaces,resources,async()=>({platform:process.platform,implementationVersion:'native-27dab329',evidenceId:'test',controlledStart:true,ownership:true,physicalStop:true,approvalId:'test',command:process.execPath,args:['fixture']}));
  tasks.create({id:'t',projectId:'p',runnerId:'r',goal:'deliver code',acceptance:['exact bytes'],cwd:source,sourceCwd:source,workspaceMode:'worktree',deliveryContract:options.contract??'branch'});
  const copy=await workspaces.prepare({taskId:'t',workspaceId:'w',operationId:'prepare',sourceCwd:source,selectedCommit:sha,controlRoot:join(root,'.vane-wt')});
  tasks.bindWorkspace('t',copy,{workspaceId:'w',cwd:copy.cwd,baselineSha:sha,writeBoundary:copy.cwd});
  const identity={workspaceId:'w',ownerIncarnation:'owner',runId:'run',runEpoch:2,expectedTurnId:'turn',requirementRevision:1};
  const pending={...tasks.require('t'),dispatch:{phase:'pending' as const,dueAt:0,identity}};store.putTask(pending);
  await dispatcher.begin(pending,new AbortController().signal);
  const sending={...pending,dispatch:{...pending.dispatch,phase:'sending' as const}};store.putTask(sending);store.putRun({id:'run',taskId:'t',runnerId:'r',identity,status:'starting',holdsSlot:true});await dispatcher.finalize(sending);
  const delivery=new DeliveryService(store,workspaces,resources,{runtime:options.verificationRuntime??runtime,authorizeVerification:async request=>request.command===process.execPath,...(options.checkpoint?{checkpoint:options.checkpoint}:{})});
  return {root,source,sha,targetSha,copy,store,tasks,workspaces,dispatcher,delivery,resources,identity,git,sending,
    async stop(){
      const owned=await runtime.start({operationId:identity.runId,ownerIncarnation:identity.ownerIncarnation,workspaceId:identity.workspaceId,executionIdentity:identity,
        recordPath:join(copy.controlRoot,'.meta','runtime','w.json'),command:process.execPath,args:['-e','process.exit(0)'],cwd:copy.cwd,mode:'cooperative',purpose:'engineering',discoveryRoots:[copy.controlRoot]});
      await owned.release();let evidence=await owned.inspect();const end=Date.now()+5000;
      while(evidence.writerStopped!==true&&typeof evidence.exitCode!=='number'){if(Date.now()>=end)throw new Error('fixture_stop_barrier_timeout');await new Promise(done=>setTimeout(done,10));evidence=await owned.inspect();}
      owned.fence();evidence=await owned.stop({graceMs:200,deadlineMs:5000});if(evidence.writerStopped!==true)throw new Error('fixture_stop_unconfirmed');await owned.close();
      await dispatcher.finish(sending,evidence.writerStopped);store.putRun({id:'run',taskId:'t',runnerId:'r',identity,status:'completed',holdsSlot:false});store.putTask({...tasks.require('t'),dispatch:{...sending.dispatch,phase:'sent'},resource:{status:'idle'},stopStatus:'confirmed',inReview:true});
    },
    async close(){await tasks.close();await delivery.close();resources.close();await workspaces.close();store.close();}};
}
