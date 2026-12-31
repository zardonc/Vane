import { chmodSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ReplayDriver } from '@vane/agent-gateway';
import { RunbookService, RunnerRegistry, RuntimeStore, SessionManager, TaskService, parseStructuredVerdict } from '../src/index.js';

const receiptFault=vi.hoisted(()=>({armed:false,interrupted:false}));
vi.mock('node:fs',async importOriginal=>{
  const actual=await importOriginal<typeof import('node:fs')>();
  return {...actual,fsyncSync:(descriptor:number)=>{actual.fsyncSync(descriptor);
    if(receiptFault.armed){receiptFault.armed=false;receiptFault.interrupted=true;throw new Error('CRASH_AFTER_RECEIPT_FSYNC');}
  }};
});

function fixture(verdict: 'pass' | 'revise' | 'invalid' | 'disconnect' = 'pass', concurrency = 3) {
  const root = mkdtempSync(join(tmpdir(), 'vane-runbook-')), source = join(root, 'source'); mkdirSync(source);
  const store = new RuntimeStore(join(root, 'db')); store.putProject({id:'p', name:'P', cwd:source});
  const registry = new RunnerRegistry(store);
  registry.create({id:'r',name:'Replay',driverType:'replay',maxConcurrency:concurrency,contextPolicy:{contextWindowTokens:1000}});
  const prompts: {taskId:string; prompt:string; cwd:string}[] = [];
  const sessions = new SessionManager(store, registry, (_runner, task) => new ReplayDriver([
    ...(verdict==='disconnect'?[{type:'disconnected' as const,writeReceipt:'lost' as const}]:[]),
    {type:'text_delta', text:task.goal.includes('structured_gate') ? verdict === 'invalid' ? 'Looks good' : JSON.stringify({verdict,issues:verdict==='pass'?[]:['Missing evidence']}) : `Proposal from ${task.id}`},
  ]));
  const tasks = new TaskService(store,sessions,'owner',async task => {
    prompts.push({taskId:task.id,prompt:task.goal,cwd:task.cwd}); return {prompt:task.goal,evidence:{}};
  },()=>{});
  const runbooks = new RunbookService(store,tasks,join(root,'runbooks'),()=>{});
  const create = () => runbooks.create({projectId:'p',goal:'Compare proposals',sourceCwd:source,writerRunnerIds:['r','r','r']});
  return {root,source,store,tasks,sessions,runbooks,prompts,create,async close(){await runbooks.close();await tasks.close();await runbooks.settle();store.close();rmSync(root,{recursive:true,force:true});}};
}

test('T12 first-round unanimous pass freezes blind proposals and waits for final human review',async()=>{
  const f=fixture();try{
    const book=f.create();const result=await f.runbooks.execute(book.id);
    expect(result.status).toBe('in_review');expect(result.outcome).toBe('converged');expect(result.rounds).toHaveLength(1);
    expect(result.rounds[0]!.verdicts.map(item=>item.verdict)).toEqual(['pass','pass','pass']);
    const writers=f.prompts.filter(item=>item.prompt.includes('Blind proposal'));
    expect(writers).toHaveLength(3);expect(new Set(writers.map(item=>item.cwd)).size).toBe(3);
    for(const writer of writers){expect(writer.cwd.startsWith(f.source)).toBe(false);expect(writer.prompt).not.toContain('Frozen dependency');}
    expect(new Set(f.store.listSessions().map(item=>item.taskId)).size).toBe(7);
    expect(result.steps.filter(step=>step.kind==='review').every(step=>f.tasks.require(step.taskId).completionMode==='structured_gate')).toBe(true);
    expect(f.store.listRuns().every(run=>!run.holdsSlot)).toBe(true);
    expect(f.store.listRuns().some(run=>run.taskId===book.taskId)).toBe(false);
    expect(f.store.listAttentionItems().filter(item=>item.data.kind==='human_review')).toHaveLength(0);
    expect(f.prompts.filter(item=>item.prompt.includes('Synthesize'))[0]!.prompt).toContain('Frozen dependency');
    const reviewed=f.runbooks.review(book.id,{revision:result.revision,artifactDigest:result.artifactDigest!,decision:'accept',note:'Human accepted'});
    expect(reviewed.status).toBe('done');
  }finally{await f.close();}
});
test('lost child receipts require recovery and never dispatch a review',async()=>{
  const f=fixture('disconnect');try{const book=await f.runbooks.execute(f.create().id);expect(book.status).toBe('recovery');expect(book.rounds).toEqual([]);expect(book.artifacts).toEqual([]);
    expect(()=>f.runbooks.resume(book.id,book.revision)).toThrow('TASK_RECONCILIATION_REQUIRED');expect(f.store.listRuns()).toHaveLength(3);
  }finally{await f.close();}
});
test('restart at a durable Step checkpoint resumes completed children without duplicate execution',async()=>{
  const f=fixture();let interrupted=false;
  const service=new RunbookService(f.store,f.tasks,join(f.root,'runbooks'),()=>{},async()=>{if(!interrupted){interrupted=true;throw new Error('CRASH_AFTER_FROZEN_STEP');}});
  try{const original=f.create(),stopped=await service.execute(original.id);expect(stopped.status).toBe('recovery');
    const receipts=stopped.artifacts.map(item=>item.id),reopened=new RunbookService(f.store,f.tasks,join(f.root,'runbooks'),()=>{});
    const result=await reopened.resume(stopped.id,stopped.revision);expect(result.outcome).toBe('converged');expect(f.store.listRuns()).toHaveLength(7);
    expect(result.artifacts.filter(item=>receipts.includes(item.id))).toHaveLength(receipts.length);await reopened.close();
  }finally{await service.close();await f.close();}
});

test('receipt fsync before artifact registration recovers the same frozen bytes without rerunning the child',async()=>{
  const f=fixture();receiptFault.armed=true;receiptFault.interrupted=false;
  try{
    const stopped=await f.runbooks.execute(f.create().id);receiptFault.armed=false;expect(receiptFault.interrupted).toBe(true);expect(stopped.status).toBe('recovery');
    const step=stopped.steps.find(item=>!stopped.artifacts.some(artifact=>artifact.taskId===item.taskId)&&f.tasks.require(item.taskId).state==='done')!;
    const path=join(f.root,'runbooks',stopped.id,'frozen',step.id,'receipt.md'),bytes=readFileSync(path);
    const intent=stopped.freezeIntents!.find(item=>item.taskId===step.taskId)!;
    const childRuns=f.store.listRuns().filter(run=>run.taskId===step.taskId).map(run=>run.id);
    const reopened=new RunbookService(f.store,f.tasks,join(f.root,'runbooks'),()=>{});
    try{
      const result=await reopened.resume(stopped.id,stopped.revision);expect(result.outcome).toBe('converged');expect(result.status).toBe('in_review');
      const artifact=result.artifacts.find(item=>item.taskId===step.taskId)!;expect(readFileSync(artifact.path)).toEqual(bytes);
      expect(artifact).toEqual(intent);expect(result.freezeIntents).toEqual([]);
      expect(f.store.listRuns().filter(run=>run.taskId===step.taskId).map(run=>run.id)).toEqual(childRuns);expect(f.store.listRuns()).toHaveLength(7);
      expect(artifact.identity).toEqual(f.tasks.require(step.taskId).dispatch!.identity);expect(artifact.digest).toMatch(/^[a-f0-9]{64}$/);
      expect(f.store.listAttentionItems().filter(item=>item.data.kind==='human_review')).toHaveLength(0);
    }finally{await reopened.close();}
  }finally{receiptFault.armed=false;await f.close();}
});

test.each(['bytes','mode','directory','identity','physical-stop'])('receipt recovery rejects conflicting %s without replacing the frozen receipt',async conflict=>{
  const f=fixture();receiptFault.armed=true;receiptFault.interrupted=false;
  try{
    const stopped=await f.runbooks.execute(f.create().id);receiptFault.armed=false;expect(receiptFault.interrupted).toBe(true);
    const step=stopped.steps.find(item=>!stopped.artifacts.some(artifact=>artifact.taskId===item.taskId)&&f.tasks.require(item.taskId).state==='done')!;
    const root=join(f.root,'runbooks',stopped.id,'frozen',step.id),path=join(root,'receipt.md'),original=readFileSync(path);
    if(conflict==='bytes')writeFileSync(path,'foreign receipt');
    if(conflict==='mode')chmodSync(path,0o400);
    if(conflict==='directory'){renameSync(root,`${root}.preserved`);mkdirSync(root);writeFileSync(path,original);}
    if(conflict==='identity'){const task=f.tasks.require(step.taskId);f.store.putTask({...task,requirementRevision:task.requirementRevision+1});}
    const stop=conflict==='physical-stop'?vi.spyOn(f.tasks,'closeForArtifact').mockRejectedValue(new Error('PHYSICAL_STOP_UNCONFIRMED')):undefined;
    const count=f.store.listRuns().length,reopened=new RunbookService(f.store,f.tasks,join(f.root,'runbooks'),()=>{});
    try{const result=await reopened.resume(stopped.id,stopped.revision);expect(result.status).toBe('recovery');
      expect(result.artifacts.some(item=>item.taskId===step.taskId)).toBe(false);expect(readFileSync(path)).toEqual(conflict==='bytes'?Buffer.from('foreign receipt'):original);expect(f.store.listRuns()).toHaveLength(count);
    }finally{stop?.mockRestore();chmodSync(path,0o600);await reopened.close();}
  }finally{receiptFault.armed=false;await f.close();}
});
test.each([['pass',1,'converged',7],['revise',2,'arbitration_required',11]] as const)(
  'restart after durable round %s/%s restores its terminal outcome without another dispatch',async(verdict,round,outcome,runs)=>{
    const f=fixture(verdict);let interrupted=false;
    const service=new RunbookService(f.store,f.tasks,join(f.root,'runbooks'),()=>{
      const saved=service.list()[0];
      if(!interrupted&&saved?.status==='running'&&saved.rounds.length===round&&!saved.outcome){
        interrupted=true;throw new Error('CRASH_AFTER_DURABLE_ROUND');
      }
    });
    try{
      const stopped=await service.execute(f.create().id);
      expect(interrupted).toBe(true);expect(stopped.status).toBe('recovery');expect(stopped.outcome).toBeUndefined();
      expect(stopped.rounds).toHaveLength(round);expect(f.prompts).toHaveLength(runs);
      const reopened=new RunbookService(f.store,f.tasks,join(f.root,'runbooks'),()=>{});
      const result=await reopened.resume(stopped.id,stopped.revision);
      expect(result.status).toBe('in_review');expect(result.outcome).toBe(outcome);expect(result.artifactDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(result.rounds).toHaveLength(round);expect(f.prompts).toHaveLength(runs);
      expect((await reopened.execute(result.id)).artifactDigest).toBe(result.artifactDigest);
      expect(f.store.listAttentionItems().filter(item=>item.data.kind==='human_review')).toHaveLength(0);
      await reopened.close();
    }finally{await service.close();await f.close();}
  });
test('canceling static work stops children and makes no final approval',async()=>{
  const f=fixture('pass',1);try{const original=f.create(),running=f.runbooks.execute(original.id);
    await vi.waitFor(()=>expect(f.store.listRuns().length).toBeGreaterThan(0));await f.runbooks.stop(original.id,original.revision);
    const stopped=await running;expect(stopped.status).toBe('recovery');expect(f.store.listRuns().every(item=>!item.holdsSlot)).toBe(true);
    expect(f.store.listAttentionItems().filter(item=>item.data.kind==='human_review')).toHaveLength(0);
  }finally{await f.close();}
});
test('runbook rejects artifact storage inside source and invalid writer counts',async()=>{
  const f=fixture();try{expect(()=>new RunbookService(f.store,f.tasks,join(f.source,'runbooks'),()=>{}).create({projectId:'p',sourceCwd:f.source,goal:'Bad',writerRunnerIds:['r','r']})).toThrow('RUNBOOK_DIRECTORY_MUST_BE_EXTERNAL');
    expect(()=>f.runbooks.create({projectId:'p',sourceCwd:f.source,goal:'Bad',writerRunnerIds:['r']})).toThrow('INVALID_RUNBOOK');
  }finally{await f.close();}
});
test.each(['revise','invalid'] as const)('T12 two rounds of %s never fabricate convergence',async verdict=>{
  const f=fixture(verdict);try{const result=await f.runbooks.execute(f.create().id);
    expect(result.status).toBe('in_review');expect(result.outcome).toBe('arbitration_required');expect(result.rounds).toHaveLength(2);
    expect(result.disagreements.length).toBeGreaterThan(0);
    expect(f.store.listRuns()).toHaveLength(11);
  }finally{await f.close();}
});
test('static children run serially with one Runner slot and no parent reservation',async()=>{
  const f=fixture('pass',1);try{expect((await f.runbooks.execute(f.create().id)).outcome).toBe('converged');
    expect(f.store.listRuns().every(run=>run.status==='completed'&&!run.holdsSlot)).toBe(true);
  }finally{await f.close();}
});
test('C4 final review rejects frozen artifact tampering and stale revisions',async()=>{
  const f=fixture();try{const result=await f.runbooks.execute(f.create().id),review={revision:result.revision,artifactDigest:result.artifactDigest!,decision:'accept' as const,note:'Accepted'};
    expect(()=>f.runbooks.review(result.id,{...review,revision:result.revision-1})).toThrow('STALE_RUNBOOK');
    const artifact=result.artifacts[0]!;writeFileSync(artifact.path,'tampered');
    expect(()=>f.runbooks.review(result.id,review)).toThrow('ARTIFACT_DIGEST_MISMATCH');
    expect(f.runbooks.require(result.id).status).toBe('in_review');
  }finally{await f.close();}
});
test('restart preserves frozen outputs without rerunning completed children',async()=>{
  const f=fixture();try{const result=await f.runbooks.execute(f.create().id),count=f.store.listRuns().length;
    const reopened=new RunbookService(f.store,f.tasks,join(f.root,'runbooks'),()=>{});
    expect((await reopened.execute(result.id)).artifactDigest).toBe(result.artifactDigest);expect(f.store.listRuns()).toHaveLength(count);
    expect(readFileSync(result.artifacts[0]!.path,'utf8')).toContain('Proposal from');await reopened.close();
  }finally{await f.close();}
});
test.each(['{"verdict":"pass","issues":[]}', '{"verdict":"revise","issues":["Evidence missing"]}'])('structured_gate parses exact structured verdict %s',text=>{
  expect(parseStructuredVerdict(text).verdict).toBe(JSON.parse(text).verdict);
});
test.each(['Approved','{"verdict":true}','{"verdict":"pass","issues":["Still wrong"]}','{"verdict":"unknown","issues":[]}'])('structured_gate never infers a pass from %s',text=>{
  expect(parseStructuredVerdict(text).verdict).toBe('revise');
});
