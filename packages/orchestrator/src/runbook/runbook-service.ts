import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { sameExecutionIdentity, type ExecutionIdentity } from '@vane/agent-gateway';
import { knowledgeDirectoryIdentity, knowledgeFileDigest, knowledgeFileSnapshot } from '@vane/knowledge-factory';
import type { RuntimeStore } from '../store/runtime-store.js';
import type { ManagedTask, TaskService } from '../tasks/task-service.js';

export interface StructuredVerdict { readonly verdict:'pass'|'revise'; readonly issues:readonly string[] }
export function parseStructuredVerdict(text:string):StructuredVerdict {
  try{const value=JSON.parse(text.trim()) as StructuredVerdict;
    if(value&&['pass','revise'].includes(value.verdict)&&Array.isArray(value.issues)&&value.issues.every(item=>typeof item==='string')
      &&(value.verdict!=='pass'||value.issues.length===0))return {verdict:value.verdict,issues:value.issues};
  }catch{/* No prose or malformed receipt can establish a pass. */}
  return {verdict:'revise',issues:['Invalid structured_gate verdict']};
}
export interface FrozenStepArtifact {
  readonly id:string; readonly taskId:string; readonly identity:ExecutionIdentity; readonly path:string;
  readonly directoryIdentity:string; readonly digest:string; readonly content:string;
}
export interface RunbookStep { readonly id:string; readonly taskId:string; readonly kind:'proposal'|'synthesis'|'review'; readonly round:number; readonly dependencies:readonly string[] }
export interface ReviewLoopRound { readonly round:number; readonly candidateTaskId:string; readonly verdicts:readonly (StructuredVerdict&{readonly taskId:string})[] }
export interface ManagedRunbook {
  readonly id:string; readonly taskId:string; readonly projectId:string; readonly sourceCwd:string; readonly goal:string; readonly revision:number;
  readonly status:'draft'|'running'|'in_review'|'done'|'recovery'; readonly steps:readonly RunbookStep[]; readonly artifacts:readonly FrozenStepArtifact[];
  readonly freezeIntents?:readonly FrozenStepArtifact[];
  readonly rounds:readonly ReviewLoopRound[]; readonly disagreements:readonly string[]; readonly outcome?:'converged'|'arbitration_required';
  readonly artifactDigest?:string; readonly candidateTaskId?:string; readonly reason?:string;
}
export interface CreateRunbookInput { readonly projectId:string; readonly sourceCwd:string; readonly goal:string; readonly writerRunnerIds:readonly string[]; readonly reviewerRunnerIds?:readonly string[] }
export interface RunbookClock { now():number; schedule(action:()=>void,delayMs:number):()=>void }
const wallClock:RunbookClock={now:()=>Date.now(),schedule:(action,delayMs)=>{const timer=setTimeout(action,delayMs);return ()=>{clearTimeout(timer);};}};
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
export class ReviewLoopStep {
  static evaluate(round:number,verdicts:readonly StructuredVerdict[]):'converged'|'continue'|'arbitration_required'{
    return verdicts.length>=2&&verdicts.every(item=>item.verdict==='pass')?'converged':round>=2?'arbitration_required':'continue';
  }
}
/** Static expansion; every executable Step owns its Task/Session. The parent never dispatches. */
export class RunbookService {
  private readonly executions=new Map<string,Promise<ManagedRunbook>>();
  private readonly runnerQueues=new Map<string,Promise<void>[]>();
  private readonly budgetOwners=new Map<string,string>();
  private readonly budgetTimers=new Map<string,()=>void>();
  private readonly budgetStops=new Map<string,Promise<void>>();
  private closed=false;
  constructor(private readonly store:RuntimeStore,private readonly tasks:TaskService,private readonly directory:string,private readonly changed:()=>void,
    private readonly stepCheckpoint:(artifact:FrozenStepArtifact)=>Promise<void>=async()=>{},private readonly clock:RunbookClock=wallClock){
    mkdirSync(directory,{recursive:true,mode:0o700});
    for(const book of this.list()){
      // An unclosed clock includes restart downtime: old writers may still be physically alive.
      this.settleBudget(book.id);
      if(book.status==='running')this.save({...book,status:'recovery',reason:'restart_requires_reconciliation'});
    }
  }
  list(projectId?:string):readonly ManagedRunbook[]{return this.store.listAttentionItems().filter(item=>item.data.kind==='runbook')
    .map(item=>item.data.runbook as unknown as ManagedRunbook).filter(book=>!projectId||book.projectId===projectId);}
  require(id:string):ManagedRunbook{const record=this.store.getAttentionItem(`runbook:${id}`);if(!record||record.data.kind!=='runbook')throw new Error('RUNBOOK_NOT_FOUND');return record.data.runbook as unknown as ManagedRunbook;}
  private save(book:ManagedRunbook):ManagedRunbook{this.store.putAttentionItem({id:`runbook:${book.id}`,taskId:book.taskId,data:{kind:'runbook',runbook:book,unresolved:book.status==='recovery'}});this.changed();return book;}
  private saveParent(task:ManagedTask):void{this.store.putTask(task);this.changed();}
  private settleBudget(id:string,executionId?:string):void{
    const parent=this.tasks.require(this.require(id).taskId),clock=parent.runbookClock;
    if(!clock||(executionId!==undefined&&clock.executionId!==executionId))return;
    const {runbookClock:_clock,...rest}=parent;void _clock;
    this.saveParent({...rest,elapsedMs:parent.elapsedMs+Math.max(0,this.clock.now()-clock.startedAt)});
  }
  private beginBudget(id:string):void{
    const parent=this.tasks.require(this.require(id).taskId),remaining=parent.quotas.wallClockMs-parent.elapsedMs;
    if(remaining<=0){void this.exhaustBudget(id);throw new Error('RUNBOOK_WALL_CLOCK_QUOTA');}
    const executionId=randomUUID(),startedAt=this.clock.now();this.budgetOwners.set(id,executionId);
    this.saveParent({...parent,runbookClock:{executionId,startedAt,deadlineAt:startedAt+remaining}});
    this.budgetTimers.set(id,this.clock.schedule(()=>{
      if(this.tasks.require(this.require(id).taskId).runbookClock?.executionId===executionId)void this.exhaustBudget(id);
    },remaining));
  }
  private checkBudget(id:string):void{
    const book=this.require(id);if(this.closed||book.status!=='running')throw new Error('RUNBOOK_STOPPED');
    const parent=this.tasks.require(book.taskId),clock=parent.runbookClock;
    if(!clock||clock.executionId!==this.budgetOwners.get(id))throw new Error('RUNBOOK_STOPPED');
    if(this.clock.now()>=clock.deadlineAt||parent.elapsedMs+Math.max(0,this.clock.now()-clock.startedAt)>=parent.quotas.wallClockMs){
      void this.exhaustBudget(id);throw new Error('RUNBOOK_WALL_CLOCK_QUOTA');
    }
  }
  private async stopChildren(book:ManagedRunbook,reason:string):Promise<void>{
    await Promise.allSettled(book.steps.map(async step=>{const task=this.tasks.require(step.taskId);
      if(task.resource.status==='active'||task.dispatch?.phase==='pending')await this.tasks.stop(task.id,task.dispatch?.identity,reason);
    }));
  }
  private exhaustBudget(id:string):Promise<void>{
    const existing=this.budgetStops.get(id);if(existing)return existing;
    const book=this.require(id);if(book.status!=='running')return Promise.resolve();
    // Fence admission before awaiting physical stop; unknown stop/slot ownership remains with TaskService.
    this.save({...book,status:'recovery',reason:'wall_clock_quota'});this.settleBudget(id,this.budgetOwners.get(id));
    const parent=this.tasks.require(book.taskId);this.saveParent({...parent,pauseReason:'wall_clock_quota'});
    const stopping=this.stopChildren(book,'wall_clock_quota');this.budgetStops.set(id,stopping);return stopping;
  }
  create(input:CreateRunbookInput):ManagedRunbook{
    if(![2,3].includes(input.writerRunnerIds.length)||!input.goal.trim())throw new Error('INVALID_RUNBOOK');
    const reviewers=input.reviewerRunnerIds??input.writerRunnerIds;if(![2,3].includes(reviewers.length))throw new Error('INVALID_RUNBOOK');
    for(const id of [...input.writerRunnerIds,...reviewers])if(!this.store.getRunner(id)?.enabled)throw new Error('RUNNER_UNAVAILABLE');
    const path=relative(resolve(input.sourceCwd),resolve(this.directory));if(path===''||(!path.startsWith(`..${sep}`)&&path!=='..'&&!isAbsolute(path)))throw new Error('RUNBOOK_DIRECTORY_MUST_BE_EXTERNAL');
    const id=randomUUID(),root=join(this.directory,id);mkdirSync(root,{mode:0o700});
    const parent=this.tasks.create({projectId:input.projectId,runnerId:input.writerRunnerIds[0]!,goal:input.goal,cwd:root,sourceCwd:input.sourceCwd,workspaceMode:'external_proposal',completionPolicy:'human_review',triggerMeta:{source:'runbook',sourceId:id}});
    const steps:RunbookStep[]=[];
    const add=(kind:RunbookStep['kind'],runnerId:string,round:number,dependencies:readonly string[])=>{
      const stepId=`${kind}-${round}-${steps.length}`,cwd=join(root,stepId);mkdirSync(cwd,{mode:0o700});
      const task=this.tasks.create({projectId:input.projectId,runnerId,goal:input.goal,cwd,sourceCwd:input.sourceCwd,workspaceMode:'external_proposal',
        completionMode:kind==='review'?'structured_gate':'auto_on_receipt',triggerMeta:{source:'runbook',sourceId:id}});
      for(const dependency of dependencies)this.store.addTaskEdge(task.id,dependency);
      const step={id:stepId,taskId:task.id,kind,round,dependencies};steps.push(step);return step;
    };
    const writers=input.writerRunnerIds.map(runner=>add('proposal',runner,0,[]));let previous=writers.map(step=>step.taskId);
    for(let round=1;round<=2;round++){const synthesis=add('synthesis',input.writerRunnerIds[0]!,round,previous);
      previous=reviewers.map(runner=>add('review',runner,round,[synthesis.taskId]).taskId);previous=[synthesis.taskId,...previous];}
    return this.save({id,taskId:parent.id,projectId:input.projectId,sourceCwd:input.sourceCwd,goal:input.goal,revision:1,status:'draft',steps,artifacts:[],rounds:[],disagreements:[]});
  }
  execute(id:string):Promise<ManagedRunbook>{
    const running=this.executions.get(id);if(running)return running;
    const book=this.require(id);if(['in_review','done'].includes(book.status))return Promise.resolve(book);
    if(this.closed||book.status!=='draft')return Promise.reject(new Error('RUNBOOK_RECOVERY_REQUIRED'));
    const promise=this.run(id).finally(()=>this.executions.delete(id));this.executions.set(id,promise);return promise;
  }
  resume(id:string,revision:number):Promise<ManagedRunbook>{
    const book=this.require(id);if(book.revision!==revision)throw new Error('STALE_RUNBOOK');
    if(book.status!=='recovery'||this.closed)throw new Error('RUNBOOK_RECOVERY_REQUIRED');
    for(const artifact of book.artifacts)this.checked(artifact);
    for(const step of book.steps){const task=this.tasks.require(step.taskId);
      if(book.artifacts.some(item=>item.taskId===task.id))continue;
      if(task.state==='done'&&task.resource.status==='idle')continue;
      if(!task.dispatch&&task.state==='draft')continue;
      if(task.dispatch?.phase==='canceled_by_restart'&&task.resource.status==='idle')continue;
      throw new Error('TASK_RECONCILIATION_REQUIRED');
    }
    this.save({...book,status:'draft',revision:book.revision+1});return this.execute(id);
  }
  async stop(id:string,revision:number):Promise<ManagedRunbook>{
    const book=this.require(id);if(book.revision!==revision)throw new Error('STALE_RUNBOOK');
    if(book.status!=='running')throw new Error('RUNBOOK_NOT_RUNNING');
    this.save({...book,status:'recovery',reason:'stop_requested'});
    this.settleBudget(id,this.budgetOwners.get(id));await this.stopChildren(book,'stop_requested');
    await this.executions.get(id);return this.require(id);
  }
  candidate(id:string,input:{revision:number;artifactDigest:string}):FrozenStepArtifact{
    const book=this.require(id);if(book.revision!==input.revision)throw new Error('STALE_RUNBOOK');
    if(!['in_review','done'].includes(book.status)||book.artifactDigest!==input.artifactDigest)throw new Error('RUNBOOK_REVIEW_MISMATCH');
    for(const artifact of book.artifacts)this.checked(artifact);
    const candidate=book.artifacts.find(item=>item.taskId===book.candidateTaskId);if(!candidate)throw new Error('CANDIDATE_NOT_FROZEN');return candidate;
  }
  private checked(artifact:FrozenStepArtifact):string{
    const task=this.tasks.require(artifact.taskId),run=this.store.getRun(artifact.identity.runId),root=dirname(artifact.path);
    if(!task.dispatch||!sameExecutionIdentity(task.dispatch.identity,artifact.identity)||task.requirementRevision!==artifact.identity.requirementRevision
      ||run?.status!=='completed'||run.holdsSlot)throw new Error('STALE_IDENTITY');
    const snapshot=knowledgeFileSnapshot(root,basename(artifact.path));
    if(knowledgeDirectoryIdentity(root)!==artifact.directoryIdentity||snapshot.digest!==artifact.digest||snapshot.bytes===null
      ||sha(Buffer.from(snapshot.bytes).toString('utf8'))!==sha(artifact.content))throw new Error('ARTIFACT_DIGEST_MISMATCH');
    return artifact.content;
  }
  private async slot<T>(runnerId:string,operation:()=>Promise<T>):Promise<T>{
    const queue=this.runnerQueues.get(runnerId)??[],limit=this.store.getRunner(runnerId)!.maxConcurrency;
    while(queue.length>=limit)await Promise.race(queue);
    let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});queue.push(held);this.runnerQueues.set(runnerId,queue);
    try{return await operation();}finally{queue.splice(queue.indexOf(held),1);release();}
  }
  private async step(id:string,step:RunbookStep):Promise<FrozenStepArtifact>{
    const existing=this.require(id).artifacts.find(item=>item.taskId===step.taskId);if(existing){this.checked(existing);return existing;}
    return this.slot(this.tasks.require(step.taskId).runnerId,async()=>{
      this.checkBudget(id);
      const book=this.require(id),dependencies=step.dependencies.map(taskId=>{const artifact=book.artifacts.find(item=>item.taskId===taskId);if(!artifact)throw new Error('DEPENDENCY_NOT_FROZEN');return {taskId,artifactId:artifact.id,content:this.checked(artifact)};});
      const task=this.tasks.require(step.taskId),label=step.kind==='proposal'?'Blind proposal':step.kind==='synthesis'?'Synthesize proposals':'Review candidate using structured_gate';
      const goal=`${label}: ${book.goal}\n${step.kind==='review'?'Return only JSON {"verdict":"pass"|"revise","issues":[string]}; pass requires no issues.':''}\n${dependencies.length?`Frozen dependency outputs: ${JSON.stringify(dependencies)}`:''}\nReturn your artifact text in the receipt. Do not edit the source project or another task directory.`;
      if(task.state!=='done'){const prepared={...task,goal};this.store.putTask(prepared);this.tasks.dispatch(task.id);await this.tasks.waitForSettlement(task.id);}
      this.checkBudget(id);
      const settled=await this.tasks.closeForArtifact(task.id);
      this.checkBudget(id);
      // Recheck inputs after execution too; edited frozen outputs cannot feed a final result.
      for(const dependency of dependencies)this.checked(this.require(id).artifacts.find(item=>item.taskId===dependency.taskId)!);
      const content=settled.handoff.claims.join('');if(!content.trim())throw new Error('ARTIFACT_RECEIPT_MISSING');
      const root=join(this.directory,id,'frozen',step.id);mkdirSync(root,{recursive:true,mode:0o700});
      const path=join(root,'receipt.md'),directoryIdentity=knowledgeDirectoryIdentity(root),identity=settled.dispatch!.identity;
      const digest=knowledgeFileDigest(Buffer.from(content),process.platform==='win32'?0o666:0o600&~process.umask(),'regular');
      const prior=this.require(id).freezeIntents?.find(item=>item.taskId===task.id);
      if(prior&&(prior.path!==path||prior.directoryIdentity!==directoryIdentity||prior.content!==content||prior.digest!==digest
        ||!sameExecutionIdentity(prior.identity,identity)))throw new Error('ARTIFACT_FREEZE_INTENT_MISMATCH');
      const artifact=prior??{id:randomUUID(),taskId:task.id,identity,path,directoryIdentity,digest,content};
      if(!prior){const current=this.require(id);this.save({...current,freezeIntents:[...(current.freezeIntents??[]),artifact]});}
      // Publish intent before bytes. A restart may adopt only this exact, physically closed child's receipt.
      if(knowledgeFileSnapshot(root,'receipt.md').bytes===null){
        const descriptor=openSync(path,'wx',0o600);try{writeFileSync(descriptor,content,'utf8');fsyncSync(descriptor);}finally{closeSync(descriptor);}
      }
      this.checked(artifact);
      if(process.platform!=='win32'){const descriptor=openSync(root,'r');try{fsyncSync(descriptor);}finally{closeSync(descriptor);}}
      const current=this.require(id);this.save({...current,freezeIntents:(current.freezeIntents??[]).filter(item=>item.taskId!==task.id),artifacts:[...current.artifacts,artifact]});await this.stepCheckpoint(artifact);return artifact;
    });
  }
  private async run(id:string):Promise<ManagedRunbook>{
    this.save({...this.require(id),status:'running'});
    try{
      this.beginBudget(id);
      const steps=this.require(id).steps,proposals=await Promise.allSettled(steps.filter(step=>step.kind==='proposal').map(step=>this.step(id,step)));
      if(proposals.some(item=>item.status==='rejected'))throw new Error('PROPOSAL_STEP_FAILED');
      for(let round=1;round<=2;round++){
        const saved=this.require(id).rounds.find(item=>item.round===round);
        if(saved){
          const outcome=ReviewLoopStep.evaluate(round,saved.verdicts);
          if(outcome==='continue')continue;
          return this.publishOutcome(id,saved,outcome);
        }
        const synthesis=steps.find(step=>step.kind==='synthesis'&&step.round===round)!;await this.step(id,synthesis);
        const reviewers=steps.filter(step=>step.kind==='review'&&step.round===round),reviews=await Promise.allSettled(reviewers.map(step=>this.step(id,step)));
        if(reviews.some(item=>item.status==='rejected'))throw new Error('REVIEW_STEP_FAILED');
        const outputs=reviews.map(item=>(item as PromiseFulfilledResult<FrozenStepArtifact>).value);
        const verdicts=outputs.map(item=>({...parseStructuredVerdict(item.content),taskId:item.taskId})),book=this.require(id);
        this.save({...book,rounds:[...book.rounds,{round,candidateTaskId:synthesis.taskId,verdicts}],candidateTaskId:synthesis.taskId,disagreements:verdicts.flatMap(item=>item.issues.map(issue=>`${item.taskId}: ${issue}`))});
        const outcome=ReviewLoopStep.evaluate(round,verdicts);if(outcome!=='continue'){
          return this.publishOutcome(id,{round,candidateTaskId:synthesis.taskId,verdicts},outcome);
        }
      }
      throw new Error('REVIEW_LIMIT');
    }catch{const current=this.require(id);return this.save({...current,status:'recovery',reason:current.reason==='wall_clock_quota'?current.reason:'execution_or_artifact_requires_reconciliation'});}
    finally{
      this.budgetTimers.get(id)?.();this.budgetTimers.delete(id);this.settleBudget(id,this.budgetOwners.get(id));this.budgetOwners.delete(id);
      await this.budgetStops.get(id);this.budgetStops.delete(id);
    }
  }
  private publishOutcome(id:string,round:ReviewLoopRound,outcome:'converged'|'arbitration_required'):ManagedRunbook{
    this.checkBudget(id);
    const current=this.require(id);for(const artifact of current.artifacts)this.checked(artifact);
    return this.save({...current,status:'in_review',outcome,candidateTaskId:round.candidateTaskId,
      disagreements:round.verdicts.flatMap(item=>item.issues.map(issue=>`${item.taskId}: ${issue}`)),
      artifactDigest:sha(JSON.stringify(current.artifacts.map(item=>[item.id,item.identity,item.digest])))});
  }
  review(id:string,input:{revision:number;artifactDigest:string;decision:'accept'|'revise';note:string}):ManagedRunbook{
    const book=this.require(id);if(book.revision!==input.revision)throw new Error('STALE_RUNBOOK');
    if(book.status!=='in_review'||book.artifactDigest!==input.artifactDigest||!input.note.trim())throw new Error('RUNBOOK_REVIEW_MISMATCH');
    for(const artifact of book.artifacts)this.checked(artifact);
    if(sha(JSON.stringify(book.artifacts.map(item=>[item.id,item.identity,item.digest])))!==input.artifactDigest)throw new Error('ARTIFACT_DIGEST_MISMATCH');
    this.store.putAttentionItem({id:`runbook-review:${randomUUID()}`,taskId:book.taskId,data:{kind:'human_review',runbookId:id,...input}});
    return this.save({...book,revision:book.revision+1,status:input.decision==='accept'?'done':'in_review',...(input.decision==='revise'?{reason:'human_requested_revision'}:{})});
  }
  async close():Promise<void>{this.closed=true;for(const cancel of this.budgetTimers.values())cancel();this.budgetTimers.clear();
    for(const book of this.list())if(book.status==='running'){this.settleBudget(book.id,this.budgetOwners.get(book.id));this.save({...book,status:'recovery',reason:'shutdown_requires_reconciliation'});}}
  async settle():Promise<void>{await Promise.allSettled(this.executions.values());}
}
