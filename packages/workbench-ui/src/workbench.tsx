import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {KnowledgeDiff} from './knowledge-diff.js';
import { DockviewReact, DockviewDefaultTab, type IDockviewPanelHeaderProps, type DockviewReadyEvent } from 'dockview-react';
import type { ContextPreview, KnowledgeHit, MountPreview, Project, WorkbenchClient, TaskView, KnowledgeProposal, WorkspaceRecord } from './client.js';
import 'dockview-react/dist/styles/dockview.css';
import './workbench.css';

interface State {
  readonly client: WorkbenchClient; readonly projects: readonly Project[]; readonly selected: Project | undefined;
  readonly select: (project: Project) => void; readonly reload: () => Promise<void>;
  readonly report: (error: unknown) => void;
}
const WorkbenchState = createContext<State | null>(null);
function useWorkbench() { const state = useContext(WorkbenchState); if (!state) throw new Error('Workbench context missing'); return state; }
function Panel({ children }: {children: ReactNode}) { return <div className="vane-panel">{children}</div>; }
function useProjectResource<T>(path:string|undefined){
  const {client,selected,projects,report}=useWorkbench(),projectId=selected?.id;
  const scope=useRef({projectId,path,projects,generation:0});
  if(scope.current.projectId!==projectId||scope.current.path!==path||scope.current.projects!==projects)scope.current={projectId,path,projects,generation:scope.current.generation+1};
  const generation=scope.current.generation;
  const [result,setResult]=useState<{generation:number;value:T}>();
  const load=useCallback(async()=>{
    if(!path)return;
    const value=await client.request<T>(path);
    if(scope.current.generation===generation)setResult({generation,value});
  },[client,path,generation]);
  useEffect(()=>{void load().catch(report);},[load,report]);
  return {value:result?.generation===generation?result.value:undefined,load};
}
function ProjectsPanel() {
  const {client,projects,selected,select,reload,report} = useWorkbench();
  const [cwd,setCwd] = useState(''), [pack,setPack] = useState('');
  return <Panel><h2>Projects</h2><form onSubmit={event => {event.preventDefault(); void client.request<{project:Project}>('/api/projects', {cwd,
    packs:pack.trim()?[{packId:'project',directory:pack.trim()}]:[]}).then(async result=>{await reload();select(result.project);}).catch(report);}}>
    <label>Project directory<input required value={cwd} onChange={e=>setCwd(e.target.value)} /></label>
    <label>Knowledge pack directory<input value={pack} onChange={e=>setPack(e.target.value)} /></label><button>Open project</button></form>
    <ul>{projects.map(project=><li key={project.id}><button aria-pressed={selected?.id===project.id} onClick={()=>select(project)}>{project.name}</button><small>{project.cwd}</small></li>)}</ul>
    <p className="vane-muted">Opening a project reads its files and declarations. It does not execute repository scripts.</p></Panel>;
}
function PreflightPanel() {
  const {client,selected,report} = useWorkbench(); const [card,setCard] = useState<unknown>(), [doctor,setDoctor] = useState<unknown>();
  useEffect(()=>{setCard(undefined);setDoctor(undefined);if(selected)void client.request(`/api/projects/${selected.id}/preflight`).then(setCard).catch(report);},[client,selected,report]);
  return <Panel><h2>Environment & preflight</h2>{selected?<><p>{selected.cwd}</p><button onClick={()=>{void client.request(`/api/projects/${selected.id}/doctor`).then(setDoctor).catch(report);}}>Check installed Agent</button>
    <details open><summary>Read-only project inspection</summary><pre>{card?JSON.stringify(card,null,2):'Reading project…'}</pre></details>
    {doctor?<details open><summary>Doctor</summary><pre>{JSON.stringify(doctor,null,2)}</pre></details>:null}</>:<p>Open a project to inspect its environment.</p>}</Panel>;
}
function TaskControls({knowledge}:{knowledge:NonNullable<TaskView['knowledge']>}){
  const {client,selected,projects,report}=useWorkbench();
  const {value:taskList,load}=useProjectResource<readonly TaskView[]>('/api/tasks');
  const tasks=(taskList??[]).filter(task=>task.projectId===selected?.id);
  const {value:workspaceList,load:loadWorkspaces}=useProjectResource<readonly WorkspaceRecord[]>('/api/workspaces');
  const [selectedCommit,setSelectedCommit]=useState('');
  const [codeTask,setCodeTask]=useState(false);
  const [runners,setRunners]=useState<readonly {id:string;name:string}[]>([]);
  const [runnerId,setRunnerId]=useState(''),[goal,setGoal]=useState(''),[acceptance,setAcceptance]=useState(''),[reason,setReason]=useState('');
  const [dispatchMode,setDispatchMode]=useState<'single'|'batch'|'preempt'>('single'),[review,setReview]=useState(false),[librarian,setLibrarian]=useState(false),[recordRejection,setRecordRejection]=useState(false);
  useEffect(()=>{let active=true;
    void client.request<{id:string;name:string}[]>('/api/runners').then(list=>{if(active){setRunners(list);setRunnerId(current=>current||list[0]?.id||'');}}).catch(report);
    return()=>{active=false;};},[client,selected,projects,report]);
  const act=(task:TaskView,action:string,body:unknown={})=>{void client.request(`/api/tasks/${task.id}/${action}`,body).then(load).catch(report);};
  return <details open><summary>Tasks & handoff</summary><form onSubmit={event=>{event.preventDefault();if(selected)void client.request('/api/tasks',{
    projectId:selected.id,runnerId,goal,knowledge,acceptance:acceptance.split('\n').filter(Boolean),dispatch:!codeTask,workspaceMode:codeTask?'worktree':'read_only',dispatchMode,
    kind:librarian?'kb_maintenance':'general',completionPolicy:review?'human_review':'automatic'}).then(load).catch(report);}}>
    <label>Dispatch goal<input required value={goal} onChange={event=>setGoal(event.target.value)}/></label>
    <label>Acceptance conditions<textarea value={acceptance} onChange={event=>setAcceptance(event.target.value)}/></label>
    <label>Runner<select value={runnerId} onChange={event=>setRunnerId(event.target.value)}>{runners.map(runner=><option key={runner.id} value={runner.id}>{runner.name}</option>)}</select></label>
    {!runners.length?<button type="button" onClick={()=>{void client.request('/api/runners',{id:crypto.randomUUID(),name:'Replay',driverType:'replay',contextPolicy:{contextWindowTokens:8192}})
      .then(()=>client.request<{id:string;name:string}[]>('/api/runners')).then(list=>{setRunners(list);setRunnerId(list[0]?.id??'');}).catch(report);}}>Add Replay runner</button>:null}
    <label>Dispatch mode<select aria-label="Dispatch mode" value={dispatchMode} onChange={event=>setDispatchMode(event.target.value as typeof dispatchMode)}>
      <option value="single">Read-only · send immediately</option><option value="batch">Batch · five seconds to cancel</option><option value="preempt">Preempt · five seconds to cancel</option></select></label>
    <label><input type="checkbox" checked={review} onChange={event=>setReview(event.target.checked)}/>Require human review</label>
    <label><input type="checkbox" checked={codeTask} onChange={event=>setCodeTask(event.target.checked)}/>Write code in an independent copy; prepare and confirm it before dispatch</label>
    <label><input type="checkbox" checked={librarian} onChange={event=>setLibrarian(event.target.checked)}/>Fresh Librarian session for a starter-card proposal</label>
    <button disabled={!selected||!runnerId}>{codeTask?'Create code task':'Create read-only task'}</button></form>
    <label>New constraints or reason to continue<textarea value={reason} onChange={event=>setReason(event.target.value)}/></label>
    <label><input type="checkbox" checked={recordRejection} onChange={event=>setRecordRejection(event.target.checked)}/>Record a requested change as an L1 note</label>
    <ul>{tasks.map(task=><li key={task.id}><strong>{task.goal}</strong><span> · {task.state} · {task.primaryAction??'No pending action'}</span>
      <small>{task.turns}/{task.quotas.turns} turns · {task.resource.status} · {task.pauseReason} · stop: {task.stopStatus??'not requested'} · service: {task.occupancy?.service??'unknown'}<br/>
        Waiting reason: {task.resource.reason??'none'}<br/>Same failed basis: {task.repeatMetrics?.sameBasisRepeats??0} · Necessary rechecks: {task.repeatMetrics?.necessaryRechecks??0}</small>
      {task.state==='draft'&&task.resource.status==='idle'&&task.workspace.mode==='worktree'&&task.workspace.confirmation?<button onClick={()=>act(task,'dispatch',{mode:dispatchMode})}>Dispatch confirmed code task</button>:null}
      {task.primaryAction==='pending_dispatch'?<button onClick={()=>act(task,'stop')}>Cancel dispatch</button>:null}
      {task.primaryAction==='resend'?<button onClick={()=>act(task,'dispatch')}>Resend confirmed unsent task</button>:null}
      {task.state==='queued'&&!task.dispatch&&task.resource.status==='idle'?<button onClick={()=>act(task,'dispatch')}>Dispatch revised task</button>:null}
      {task.primaryAction==='waiting_human'?<><p>{task.waitingHuman?.description}</p><button onClick={()=>act(task,'answer',{identity:task.dispatch!.identity,requestId:task.waitingHuman!.requestId,decision:'allow'})}>Allow requested action</button>
        <button onClick={()=>act(task,'answer',{identity:task.dispatch!.identity,requestId:task.waitingHuman!.requestId,decision:'deny'})}>Deny requested action</button></>:null}
      {(task.primaryAction==='in_review'||task.primaryAction==='paused')?<button disabled={!reason.trim()||task.resource.status!=='idle'||!task.dispatch||task.turns>=task.quotas.turns||task.elapsedMs>=task.quotas.wallClockMs} onClick={()=>act(task,'continue',{identity:task.dispatch!.identity,reason})}>Continue with constraints</button>:null}
      {task.primaryAction==='in_review'?<>{task.workspace.mode!=='worktree'?<button disabled={!reason.trim()} onClick={()=>act(task,'review',{identity:task.dispatch!.identity,decision:'accept',note:reason})}>Accept reviewed task</button>:<p>Approve the delivery manifest below.</p>}
        <button disabled={!reason.trim()} onClick={()=>act(task,'review',{identity:task.dispatch!.identity,decision:'revise',note:reason,recordObservation:recordRejection})}>Request changes</button></>:null}
      {task.dispatch&&task.resource.status==='idle'&&!['done','canceled'].includes(task.state)&&task.primaryAction!=='recovery'?<button disabled={!reason.trim()} onClick={()=>act(task,'budget',{
        identity:task.dispatch!.identity,reason,turns:task.quotas.turns+1,wallClockMs:task.quotas.wallClockMs+60000,automaticContinuations:task.quotas.automaticContinuations+1})}>Grant one more round & minute</button>:null}
      {task.primaryAction==='recovery'||task.resource.status==='unknown'?<button onClick={()=>act(task,'reconcile',{identity:task.dispatch!.identity})}>Reconcile execution resources</button>:null}
      {task.dispatch&&task.resource.status==='idle'&&task.primaryAction!=='recovery'&&task.state!=='canceled'?<button disabled={!goal.trim()||!runnerId} onClick={()=>act(task,'revise',{
        identity:task.dispatch!.identity,goal,acceptance:acceptance.split('\n').filter(Boolean),runnerId})}>Revise requirements / switch runner</button>:null}
      {task.resource.status==='active'?<button onClick={()=>act(task,'stop',{identity:task.dispatch!.identity})}>Request stop</button>:null}
      <details><summary>Independent workspaces</summary>
        <label>Selected local commit<input value={selectedCommit} onChange={event=>setSelectedCommit(event.target.value)} placeholder="Full local commit SHA"/></label>
        <button disabled={!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(selectedCommit)} onClick={()=>{void client.request('/api/workspaces',{
          taskId:task.id,workspaceId:crypto.randomUUID(),operationId:crypto.randomUUID(),selectedCommit}).then(loadWorkspaces).catch(report);}}>Prepare independent copy</button>
        <ul>{(workspaceList??[]).filter(workspace=>workspace.taskId===task.id).map(workspace=><li key={workspace.id}>
          <p>cwd: <code>{workspace.cwd}</code></p><p>Baseline: <code>{workspace.baselineSha}</code></p><p>Preparation: {workspace.phase}</p>
          <p>Code writes are confined cooperatively to this copy. Native ownership and physical stop are checked; arbitrary Agent commands are not OS sandboxed.</p>
          {workspace.error?<p>{workspace.error}</p>:null}
          <button disabled={workspace.phase!=='ready'} onClick={()=>{void client.request(`/api/workspaces/${workspace.id}/ide`,{}).catch(report);}}>Open copy in IDE</button>
          <button disabled={workspace.phase!=='ready'||task.resource.status!=='idle'||!!task.dispatch} onClick={()=>{void client.request(`/api/tasks/${task.id}/workspace`,{
            workspaceId:workspace.id,cwd:workspace.cwd,baselineSha:workspace.baselineSha,writeBoundary:workspace.cwd}).then(load).catch(report);}}>Confirm directory, baseline & code write boundary</button>
          <button onClick={()=>{void client.request(`/api/workspaces/${workspace.id}/reconcile`,{}).then(loadWorkspaces).catch(report);}}>Reconcile preparation</button>
          <DeliveryControls workspace={workspace} task={task} reload={()=>{void load();void loadWorkspaces();}}/>
        </li>)}</ul></details>
      <div className="vane-handoff"><details><summary>Substrate evidence & verification levels</summary><pre>{JSON.stringify(task.handoff.verified,null,2)}</pre></details>
        <details><summary>Unverified Agent claims</summary><pre>{task.handoff.claims.join('\n')}</pre></details>
        <details><summary>Unresolved issues & new constraints</summary><pre>{task.handoff.unresolved.join('\n')}</pre></details></div></li>)}</ul></details>;
}
function DeliveryControls({workspace,task,reload}:{workspace:WorkspaceRecord;task:TaskView;reload:()=>void}){
  const {client,report}=useWorkbench(),delivery=workspace.payload.delivery;
  const [targetRef,setTargetRef]=useState('refs/heads/main'),[targetSha,setTargetSha]=useState(workspace.baseHeadSha);
  const [command,setCommand]=useState(''),[args,setArgs]=useState('[]'),[note,setNote]=useState(''),[busy,setBusy]=useState(false);
  const approvalRequest=useRef<{basis:string;id:string}>(undefined);
  const invoke=(action:string,payload:unknown)=>{setBusy(true);void client.request(`/api/workspaces/${workspace.id}/${action}`,payload).then(reload).catch(report).finally(()=>setBusy(false));};
  const identity=task.dispatch?.identity,bound={identity,manifestSha256:delivery?.manifestSha256};
  return <details><summary>Frozen delivery · {delivery?.phase??'not frozen'}</summary>
    {delivery?<><p>Baseline {delivery.manifest?.baselineSha}<br/>Result {delivery.manifest?.resultSha}<br/>Target {delivery.manifest?.targetSha}</p>
      <p>{delivery.branch??'Baseline patch awaits delivery'} · command exit {delivery.candidate?.exitCode??'unverified'}</p><small>Manifest {delivery.manifestSha256}</small>{delivery.error?<p>{delivery.error}</p>:null}
      {delivery.phase==='frozen'?<><label>Verification command<input value={command} onChange={e=>setCommand(e.target.value)}/></label><label>Arguments (JSON array)<input value={args} onChange={e=>setArgs(e.target.value)}/></label>
        <button disabled={busy||!identity||!command} onClick={()=>{try{invoke('verify',{...bound,command,args:JSON.parse(args)});}catch(error){report(error);}}}>Verify actual candidate</button></>:null}
      {['verified','pending'].includes(delivery.phase)?<><label>Delivery approval note<input value={note} onChange={e=>setNote(e.target.value)}/></label>
        <button disabled={busy||!identity||!note.trim()} onClick={()=>{
          const basis=JSON.stringify([workspace.id,bound,note]);
          if(approvalRequest.current?.basis!==basis)approvalRequest.current={basis,id:crypto.randomUUID()};
          invoke('approve',{...bound,note,approvalRequestId:approvalRequest.current.id});
        }}>Approve this manifest</button></>:null}
      <button disabled={busy} onClick={()=>invoke('cleanup',{})}>Check retention</button>
      {delivery.phase==='cleanup_pending'?<button disabled={busy||!identity} onClick={()=>invoke('recycle',{...bound,authorization:'recycle_verified_workspace'})}>Authorize verified Workspace recycle</button>:null}
    </>:<><label>Target ref<input value={targetRef} onChange={e=>setTargetRef(e.target.value)}/></label><label>Exact target commit<input value={targetSha} onChange={e=>setTargetSha(e.target.value)}/></label>
      <button disabled={busy||!identity||task.resource.status!=='idle'||task.stopStatus!=='confirmed'} onClick={()=>invoke('freeze',{identity,artifactId:crypto.randomUUID(),targetRef,targetSha})}>Freeze stopped result</button></>}
  </details>;
}
function InitializationControls({reload}:{reload:()=>Promise<void>}){
  const {client,selected,projects,report}=useWorkbench();const [tasks,setTasks]=useState<readonly TaskView[]>([]),[taskId,setTaskId]=useState('');
  const [pack,setPack]=useState(false),[starter,setStarter]=useState(false),[instructions,setInstructions]=useState(false),[location,setLocation]=useState('pack_outside');
  const [packId,setPackId]=useState('project'),[text,setText]=useState('');
  useEffect(()=>{setTaskId('');setPack(false);setStarter(false);setInstructions(false);},[selected?.id]);
  useEffect(()=>{let active=true;void client.request<TaskView[]>('/api/tasks').then(list=>{if(active)setTasks(list.filter(task=>task.projectId===selected?.id&&task.dispatch&&task.resource.status==='idle'));}).catch(report);return()=>{active=false;};},[client,selected,projects,report]);
  const task=tasks.find(task=>task.id===taskId);
  return <details><summary>Manual initialization (all options start off)</summary><form onSubmit={event=>{event.preventDefault();if(!selected||!task?.dispatch)return;
    void(async()=>{for(const action of [...(pack?[location]:[]),...(starter?['fast_card']:[]),...(instructions?['instructions']:[])])await client.request(`/api/projects/${selected.id}/initialization`,{
      action,taskId,identity:task.dispatch!.identity,packId,...(action==='instructions'?{instructions:text}:{})});await reload();})().catch(report);}}>
    <label>Evidence Run<select required value={taskId} onChange={event=>setTaskId(event.target.value)}><option value="">Choose completed Run</option>{tasks.map(task=><option key={task.id} value={task.id}>{task.goal}</option>)}</select></label>
    <label><input type="checkbox" checked={pack} onChange={event=>setPack(event.target.checked)}/>Knowledge pack initialization</label>
    <label>Pack location<select value={location} onChange={event=>setLocation(event.target.value)}><option value="pack_outside">Managed directory outside the repository</option><option value="pack_inside">Selected project directory</option></select></label>
    <label><input type="checkbox" checked={starter} onChange={event=>setStarter(event.target.checked)}/>Starter-card proposal from a fresh Librarian Run</label>
    <label>Mounted pack ID<input value={packId} onChange={event=>setPackId(event.target.value)}/></label>
    <label><input type="checkbox" checked={instructions} onChange={event=>setInstructions(event.target.checked)}/>Non-destructive AGENTS.md managed block</label>
    <label>Managed instructions<textarea value={text} onChange={event=>setText(event.target.value)}/></label>
    <button disabled={!task||(!pack&&!starter&&!instructions)||(instructions&&!text.trim())}>Generate Diffs for review</button></form></details>;
}
function ProposalControls(){
  const {client,selected,report}=useWorkbench();const [note,setNote]=useState('');
  const {value:proposalList,load}=useProjectResource<readonly KnowledgeProposal[]>(selected?`/api/projects/${selected.id}/proposals`:undefined);
  const proposals=proposalList??[];
  const requests=useRef(new Map<string,string>());
  const [conflicts,setConflicts]=useState<Record<string,{targetDigest:string;content:string|null}>>({});
  const approve=(proposal:KnowledgeProposal)=>{const approvalRequestId=proposal.approvalRequestId??requests.current.get(proposal.id)??crypto.randomUUID();requests.current.set(proposal.id,approvalRequestId);
    void client.request(`/api/proposals/${proposal.id}/approve`,{identity:proposal.identity,artifactDigest:proposal.artifactDigest,targetDigest:proposal.targetDigest,approvalRequestId}).then(load).catch(report);};
  return <details open><summary>Knowledge proposals & Diff</summary><button disabled={!selected} onClick={()=>{void load().catch(report);}}>Refresh proposals</button>
    <InitializationControls reload={load}/>
    <label>Rejection note<textarea value={note} onChange={event=>setNote(event.target.value)}/></label>
    {proposals.map(proposal=><article key={proposal.id}><strong>{proposal.packId}:{proposal.path}</strong><span> · {proposal.status}</span>
      <small>Target: {proposal.targetDigest}<br/>Artifact: {proposal.artifactDigest}<br/>Scope: {proposal.appliesTo.join(', ')}</small>
      <p>{proposal.evidence.join('\n')}</p><KnowledgeDiff before={proposal.diff.before} after={proposal.diff.after}/>
      {proposal.status==='proposed'||proposal.status==='not_effective'||proposal.status==='writing'?<button onClick={()=>approve(proposal)}>{proposal.status==='proposed'?'Approve exact Diff':'Reconcile & rebuild index'}</button>:null}
      {proposal.status==='proposed'?<button disabled={!note.trim()} onClick={()=>{void client.request(`/api/proposals/${proposal.id}/reject`,{identity:proposal.identity,note}).then(load).catch(report);}}>Reject to L1</button>:null}
      {proposal.status==='conflict'?<><p>External changes are preserved. Review them before resolving recovery.</p><button onClick={()=>{void client.request<{targetDigest:string;content:string|null}>(`/api/proposals/${proposal.id}/conflict`)
        .then(value=>setConflicts(current=>({...current,[proposal.id]:value}))).catch(report);}}>Review external edit</button>
        {conflicts[proposal.id]?<><pre>{conflicts[proposal.id]!.content??'(deleted)'}</pre><button onClick={()=>{void client.request(`/api/proposals/${proposal.id}/preserve`,{identity:proposal.identity,targetDigest:conflicts[proposal.id]!.targetDigest}).then(load).catch(report);}}>Keep reviewed external edit</button></>:null}</>:null}
      {proposal.status==='rejected'&&proposal.approvalRequestId?<button onClick={()=>{void client.request(`/api/proposals/${proposal.id}/rebase`,{identity:proposal.identity}).then(load).catch(report);}}>Create rebased Diff</button>:null}</article>)}</details>;
}
function useKnowledgeScope() {
  const [paths,setPaths]=useState(''),[tools,setTools]=useState(''),[error,setError]=useState('');
  const lines=(value:string)=>value.split('\n').map(line=>line.trim()).filter(Boolean);
  const scope={...(paths.trim()?{paths:lines(paths)}:{}),...(tools.trim()?{tools:lines(tools)}:{}),...(error.trim()?{error:error.trim()}:{})};
  return {scope,paths,setPaths,tools,setTools,error,setError};
}
function KnowledgeScopeInputs({label,inputs}:{label:string;inputs:ReturnType<typeof useKnowledgeScope>}) {
  return <>
    <label>{label} paths (one per line)<textarea value={inputs.paths} onChange={e=>inputs.setPaths(e.target.value)}/></label>
    <label>{label} tools (one per line)<textarea value={inputs.tools} onChange={e=>inputs.setTools(e.target.value)}/></label>
    <label>{label} error<input value={inputs.error} onChange={e=>inputs.setError(e.target.value)}/></label>
  </>;
}
function KnowledgePanel() {
  const {client,selected,report} = useWorkbench();const [query,setQuery] = useState(''),[hits,setHits] = useState<readonly KnowledgeHit[]>([]);
  const [mounts,setMounts]=useState<readonly MountPreview[]>([]),[mode,setMode]=useState<'default'|'inspect'>('default');
  const inputs=useKnowledgeScope();
  const loadMounts=()=>{if(selected)void client.request<MountPreview[]>(`/api/projects/${selected.id}/mounts`).then(setMounts).catch(report);};
  useEffect(()=>{loadMounts();},[client,selected]);
  useEffect(()=>setHits([]),[selected]);
  const search=()=>{
    if(!selected)return;
    const parameters=new URLSearchParams({mode,query});
    for(const path of inputs.scope.paths??[])parameters.append('paths',path);
    for(const tool of inputs.scope.tools??[])parameters.append('tools',tool);
    if(inputs.scope.error!==undefined)parameters.set('error',inputs.scope.error);
    void client.request<{hits:KnowledgeHit[]}>(`/api/projects/${selected.id}/search?${parameters}`).then(result=>setHits(result.hits)).catch(report);
  };
  return <Panel><h2>Knowledge</h2><form onSubmit={e=>{e.preventDefault();search();}}>
    <label>Search project knowledge<input value={query} onChange={e=>setQuery(e.target.value)} /></label>
    <label>Knowledge search mode<select aria-label="Knowledge search mode" value={mode} onChange={e=>setMode(e.target.value as typeof mode)}><option value="default">Current approved knowledge</option><option value="inspect">Inspect all entries and exclusions</option></select></label>
    <KnowledgeScopeInputs label="Knowledge" inputs={inputs}/><button disabled={!selected}>Search</button></form>
    <ul>{hits.map(hit=><li key={JSON.stringify(hit.document.key)}><strong>{hit.document.key.join(':')}</strong> <span>{hit.freshness.state}</span><p>{hit.document.body}</p>
      <small>{hit.exclusionReasons.length?`Excluded: ${hit.exclusionReasons.join(', ')}`:`Selected by ${hit.match} match`}</small></li>)}</ul>
    <ProposalControls/>
    <details><summary>Shared pack snapshots</summary><p className="vane-muted">Review changes before confirming a shared pack. Changed L3 content stays excluded until confirmation.</p>
      {mounts.map(mount=><div key={mount.snapshot.packId}><strong>{mount.snapshot.packId}</strong><small>{mount.snapshot.sha256}</small>
        <pre>{JSON.stringify({added:mount.added,changed:mount.changed,removed:mount.removed,notices:mount.dependencyNotices},null,2)}</pre>
        <button disabled={!mount.requiresConfirmation} onClick={()=>{if(selected)void client.request(`/api/projects/${selected.id}/mounts`,
          {packId:mount.snapshot.packId,sha256:mount.snapshot.sha256}).then(loadMounts).catch(report);}}>{mount.requiresConfirmation?'Confirm reviewed snapshot':'Snapshot confirmed'}</button></div>)}
      <button disabled={!selected} onClick={loadMounts}>Refresh pack changes</button></details></Panel>;
}
function ContextPanel() {
  const {client,selected,report}=useWorkbench();const [goal,setGoal]=useState(''),[query,setQuery]=useState(''),[preview,setPreview]=useState<ContextPreview>();
  const [pin,setPin]=useState<readonly (readonly [string,string])[]>([]),[mute,setMute]=useState<readonly (readonly [string,string])[]>([]);
  const inputs=useKnowledgeScope(),{scope}=inputs;
  const [tier1Bytes,setTier1Bytes]=useState(32768),[tier2Bytes,setTier2Bytes]=useState(1536),[constraints,setConstraints]=useState('');
  const [verified,setVerified]=useState(''),[unresolved,setUnresolved]=useState(''),[next,setNext]=useState('');
  const generation=useRef(0);
  useEffect(()=>{setPreview(undefined);setPin([]);setMute([]);},[selected]);
  const load=(nextPin=pin,nextMute=mute)=>{const current=++generation.current;if(selected)void client.request<ContextPreview>(`/api/projects/${selected.id}/context`,
    {goal,query,scope,pin:nextPin,mute:nextMute,tier1Bytes,tier2Bytes,constraints:constraints.split('\n').filter(Boolean),handoff:{verified,unresolved,next}})
    .then(value=>{if(current===generation.current)setPreview(value);}).catch(report);};
  const toggle=(list:readonly (readonly [string,string])[],key:readonly [string,string])=>list.some(item=>JSON.stringify(item)===JSON.stringify(key))?list.filter(item=>JSON.stringify(item)!==JSON.stringify(key)):[...list,key];
  return <Panel><h2>Context Pill</h2><TaskControls knowledge={{query,scope,pin,mute}}/><form onSubmit={e=>{e.preventDefault();load();}}><label>Task goal<input value={goal} onChange={e=>setGoal(e.target.value)}/></label>
    <label>Module / knowledge query<input value={query} onChange={e=>setQuery(e.target.value)}/></label>
    <KnowledgeScopeInputs label="Context" inputs={inputs}/>
    <details><summary>Budgets, constraints & handoff</summary>
      <label>Tier 1 byte budget<input type="number" min={256} max={131072} value={tier1Bytes} onChange={e=>setTier1Bytes(e.target.valueAsNumber)}/></label>
      <label>Tier 2 byte budget<input type="number" min={128} max={32768} value={tier2Bytes} onChange={e=>setTier2Bytes(e.target.valueAsNumber)}/></label>
      <label>Constraints (one per line)<textarea value={constraints} onChange={e=>setConstraints(e.target.value)}/></label>
      <label>Reported evidence (unverified)<textarea value={verified} onChange={e=>setVerified(e.target.value)}/></label>
      <label>Unresolved issues<textarea value={unresolved} onChange={e=>setUnresolved(e.target.value)}/></label>
      <label>Next actions<textarea value={next} onChange={e=>setNext(e.target.value)}/></label></details>
    <button disabled={!selected}>Preview context</button></form>
    {preview?<><p className="vane-muted">{preview.actual.cwd}<br/>Baseline: {preview.actual.baseline??'unknown'}</p>
      <div className="vane-context-tiers">{preview.tiers.map(tier=><details key={tier.tier}><summary>Tier {tier.tier} · {tier.bytes} bytes · tokens unknown{tier.budgetBytes!==null?` / ${tier.budgetBytes} byte budget`:''}</summary><pre>{tier.text||'(empty)'}</pre><small>{tier.sha256}</small></details>)}</div>
      <ul>{preview.entries.map(entry=><li key={entry.id}><strong>{entry.key?.join(':')??entry.id}</strong><span> · Tier {entry.tier} · {entry.selected?'selected':'excluded'}</span>
        <small>{entry.bytes} bytes · tokens unknown{entry.level?` · ${entry.level}`:''}<br/>{entry.reasons.join(', ')}</small>{entry.key?<div className="vane-actions">
          <button aria-pressed={pin.some(k=>JSON.stringify(k)===JSON.stringify(entry.key))} onClick={()=>{const next=toggle(pin,entry.key!);setPin(next);load(next,mute);}}>Pin</button>
          <button aria-pressed={mute.some(k=>JSON.stringify(k)===JSON.stringify(entry.key))} onClick={()=>{const next=toggle(mute,entry.key!);setMute(next);load(pin,next);}}>Mute</button></div>:null}</li>)}</ul>
      <details><summary>Declared project facts</summary><ul>{preview.facts.map(fact=><li key={fact.id}><strong>{fact.id}</strong><p>{fact.value}</p><small>{fact.level} · {fact.state}<br/>{fact.sources.map(source=>source.path).join(', ')}</small></li>)}</ul></details>
      <details><summary>Source anchor reverse index</summary><ul>{preview.anchorIndex.map((anchor,i)=><li key={`${anchor.path}:${i}`}><strong>{anchor.path}:{anchor.lines.join('–')}</strong><small>{anchor.key.join(':')} · {anchor.state}</small></li>)}</ul></details>
      <p className="vane-muted">Driver input: {preview.visibility.driverInput} · Provider input: {preview.visibility.providerInput} · Cache tokens: unknown</p>
      {preview.warnings.map(warning=><p className="vane-muted" key={warning}>{warning}</p>)}<small>Vane input {preview.vaneSha256}<br/>Stable tiers {preview.stableSha256}</small></>:<p className="vane-muted">Preview rechecks current sources. Pin never overrides safety exclusions.</p>}</Panel>;
}
function ProjectPreflight() {const {selected}=useWorkbench();return <PreflightPanel key={selected?.id}/>;}
function ProjectKnowledge() {const {selected}=useWorkbench();return <KnowledgePanel key={selected?.id}/>;}
function ProjectContext() {const {selected}=useWorkbench();return <ContextPanel key={selected?.id}/>;}
const panels = {projects:ProjectsPanel,preflight:ProjectPreflight,knowledge:ProjectKnowledge,context:ProjectContext};
function FixedTab(props: IDockviewPanelHeaderProps) {
  const [focused,setFocused]=useState(false);
  return <div className="vane-tab"><DockviewDefaultTab {...props} hideClose />
    <button aria-label={focused?'Restore four panels':`Focus ${props.api.title}`} onClick={event=>{
      event.stopPropagation(); if(props.api.isMaximized())props.api.exitMaximized();else props.api.maximize();setFocused(props.api.isMaximized());
    }}>{focused?'Restore':'Focus'}</button></div>;
}
function ready({api}:DockviewReadyEvent) {
  api.addPanel({id:'projects',component:'projects',title:'Projects'});
  api.addPanel({id:'preflight',component:'preflight',title:'Environment',position:{referencePanel:'projects',direction:'right'}});
  api.addPanel({id:'knowledge',component:'knowledge',title:'Knowledge',position:{referencePanel:'projects',direction:'below'}});
  api.addPanel({id:'context',component:'context',title:'Context',position:{referencePanel:'preflight',direction:'below'}});
}
/** This is the shared workbench component; the desktop shell reuses it directly. */
export function Workbench({client}:{readonly client:WorkbenchClient}) {
  const [projects,setProjects] = useState<readonly Project[]>([]),[selected,select]=useState<Project>(),[error,setError]=useState(''),[connection,setConnection]=useState('connecting');
  const report = useMemo(()=> (value:unknown)=>setError(value instanceof Error?value.message:'Request failed'),[]);
  const reload = useMemo(()=>async()=>{setProjects(await client.request<Project[]>('/api/projects'));},[client]);
  useEffect(()=>{void reload().catch(report);return client.subscribe(state=>{setConnection(state);if(state==='updated')void reload().catch(report);});},[client,reload,report]);
  return <WorkbenchState value={{client,projects,selected,select,reload,report}}><main className="vane-workbench"><header><strong>Vane</strong><span>{connection}</span>{error?<span role="alert">{error}</span>:null}</header>
    <DockviewReact className="dockview-theme-dark" components={panels} defaultTabComponent={FixedTab} onReady={ready} disableDnd locked disableFloatingGroups /></main></WorkbenchState>;
}
