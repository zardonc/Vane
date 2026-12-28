import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DockviewReact, DockviewDefaultTab, type IDockviewPanelHeaderProps, type DockviewReadyEvent } from 'dockview-react';
import type { ContextPreview, KnowledgeHit, MountPreview, Project, WorkbenchClient } from './client.js';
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
function KnowledgePanel() {
  const {client,selected,report} = useWorkbench();const [query,setQuery] = useState(''),[hits,setHits] = useState<readonly KnowledgeHit[]>([]);
  const [mounts,setMounts]=useState<readonly MountPreview[]>([]);
  const loadMounts=()=>{if(selected)void client.request<MountPreview[]>(`/api/projects/${selected.id}/mounts`).then(setMounts).catch(report);};
  useEffect(()=>{loadMounts();},[client,selected]);
  useEffect(()=>setHits([]),[selected]);
  return <Panel><h2>Knowledge</h2><form onSubmit={e=>{e.preventDefault();if(selected)void client.request<{hits:KnowledgeHit[]}>(`/api/projects/${selected.id}/search?mode=inspect&query=${encodeURIComponent(query)}`).then(result=>setHits(result.hits)).catch(report);}}>
    <label>Search project knowledge<input value={query} onChange={e=>setQuery(e.target.value)} /></label><button disabled={!selected}>Search</button></form>
    <ul>{hits.map(hit=><li key={JSON.stringify(hit.document.key)}><strong>{hit.document.key.join(':')}</strong> <span>{hit.freshness.state}</span><p>{hit.document.body}</p>
      <small>{hit.exclusionReasons.length?`Excluded: ${hit.exclusionReasons.join(', ')}`:`Selected by ${hit.match} match`}</small></li>)}</ul>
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
  const [tier1Bytes,setTier1Bytes]=useState(32768),[tier2Bytes,setTier2Bytes]=useState(1536),[constraints,setConstraints]=useState('');
  const [verified,setVerified]=useState(''),[unresolved,setUnresolved]=useState(''),[next,setNext]=useState('');
  const generation=useRef(0);
  useEffect(()=>{setPreview(undefined);setPin([]);setMute([]);},[selected]);
  const load=(nextPin=pin,nextMute=mute)=>{const current=++generation.current;if(selected)void client.request<ContextPreview>(`/api/projects/${selected.id}/context`,
    {goal,query,pin:nextPin,mute:nextMute,tier1Bytes,tier2Bytes,constraints:constraints.split('\n').filter(Boolean),handoff:{verified,unresolved,next}})
    .then(value=>{if(current===generation.current)setPreview(value);}).catch(report);};
  const toggle=(list:readonly (readonly [string,string])[],key:readonly [string,string])=>list.some(item=>JSON.stringify(item)===JSON.stringify(key))?list.filter(item=>JSON.stringify(item)!==JSON.stringify(key)):[...list,key];
  return <Panel><h2>Context Pill</h2><form onSubmit={e=>{e.preventDefault();load();}}><label>Task goal<input value={goal} onChange={e=>setGoal(e.target.value)}/></label>
    <label>Module / knowledge query<input value={query} onChange={e=>setQuery(e.target.value)}/></label>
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
