import { createHash } from 'node:crypto';
import type { KnowledgeIndex, KnowledgeSearchHit, ProjectFactHit, KnowledgeSearchScope } from '@vane/knowledge-factory';
import type { Principal } from './auth.js';
import { previewSchema } from './context-input.js';
import { toolProfile } from './tool-profile.js';
import {readBaseline} from './baseline.js';
import type {ContextPreview,PreviewEntry} from './protocol.js';
import type {ExecutionObservation} from './execution-evidence.js';
export type {ContextPreview,PreviewEntry} from './protocol.js';
const lf = (value: string) => value.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
function entryId(hit: KnowledgeSearchHit) { return JSON.stringify(hit.document.key); }
function stableCore(hit:KnowledgeSearchHit):boolean {
  const type=hit.document.type?.toLowerCase()??'';
  return type!=='pitfall'&&(hit.document.console.entryNode||['rule','guideline','spec','constraint'].includes(type));
}
function knowledge(hit: KnowledgeSearchHit, tier:1|2): PreviewEntry {
  const content = `Knowledge ${hit.document.key!.join(':')}\n${lf(hit.document.source)}`;
  return {id:entryId(hit),key:hit.document.key!,layer:String(hit.document.console.layer),tier,kind:'knowledge',selected:false,reasons:[...hit.exclusionReasons],
    bytes:Buffer.byteLength(content),tokens:null,content,anchors:hit.freshness.anchors};
}
function factEntry(fact:ProjectFactHit):PreviewEntry {
  const content = `Declared fact ${fact.id}\n${lf(fact.value)}\nSources ${JSON.stringify(fact.sources)}\nDependency digest ${fact.dependencyDigest}`;
  return {id:`fact:${fact.id}`,tier:2,kind:'fact',selected:false,reasons:[...fact.exclusionReasons],bytes:Buffer.byteLength(content),tokens:null,content,level:'declared'};
}
function previewFacts(index:KnowledgeIndex,query:string) {
  const inventory=index.lookup_facts('',{mode:'inspect',limit:100});
  const matches=query?index.lookup_facts(query,{mode:'inspect',limit:100}):inventory;
  const facts=[...new Map([...inventory.facts,...matches.facts].map(fact=>[fact.id,fact])).values()]
    .sort((a,b)=>compare(a.id,b.id));
  const warnings=[...new Set([...inventory.warnings,...matches.warnings])];
  if(inventory.facts.length===100||matches.facts.length===100)warnings.push('Fact inventory and query results are each bounded to 100 entries.');
  return {facts,warnings,matchedIds:matches.facts.map(fact=>fact.id)};
}
/** Recheck real source bytes at this call; Pin never overrides safety exclusions. */
export async function previewContext(index:KnowledgeIndex,cwd:string,principal:Principal,value:unknown,observe?:()=>readonly ExecutionObservation[]):Promise<ContextPreview> {
  const input=previewSchema.parse(value), revision=readBaseline(cwd);
  index.refresh();
  const scope:KnowledgeSearchScope={...input.scope,error:[input.scope?.error,input.goal].filter(Boolean).join('\n')};
  const budget={mode:'inspect' as const,limit:100,scope};
  const inventory=index.inspectKnowledge('',budget);
  const matches=input.query?index.search(input.query,budget).hits:[];
  const pinned=input.pin.length?index.inspectKnowledge(input.query,{...budget,keys:input.pin}).hits:[];
  const merge=(fixed:readonly KnowledgeSearchHit[],...groups:readonly (readonly KnowledgeSearchHit[])[])=>{
    const hits=new Map([fixed,...groups].flat().map(hit=>[entryId(hit),hit]));
    for(const hit of fixed)if(stableCore(hit))hits.set(entryId(hit),hit);
    return [...hits.values()].sort((a,b)=>compare(entryId(a),entryId(b)));
  };
  const candidates=merge(inventory.hits,matches,pinned);
  const stableIds=new Set([...inventory.hits,...pinned].filter(stableCore).map(entryId));
  const matched=new Set(matches.map(entryId)),pin=new Set(input.pin.map(k=>JSON.stringify(k))),mute=new Set(input.mute.map(k=>JSON.stringify(k)));
  const scopeMatched=new Set(candidates.filter(hit=>hit.document.type?.toLowerCase()==='pitfall'&&!hit.exclusionReasons.length).map(entryId));
  const facts=previewFacts(index,input.query);
  const observations=observe?.()??[];
  const matchedFacts=new Set(facts.matchedIds);
  const warnings=[...facts.warnings];
  if(inventory.literalScanTruncated||inventory.hits.length===100)warnings.push('Knowledge inventory is bounded; narrow the mounted packs or query.');
  const known=new Set(candidates.map(entryId));
  for(const id of pin)if(!known.has(id))warnings.push(`Pinned concept unavailable in current bounded snapshot: ${id}`);
  const entries:PreviewEntry[]=candidates.map(hit=>{
    const id=entryId(hit),stable=stableIds.has(id);
    const entry=knowledge(hit,stable?1:2),reasons=[...entry.reasons];
    if(mute.has(id))reasons.push('selection:muted');
    if(!stable&&!matched.has(id)&&!scopeMatched.has(id)&&!pin.has(id))reasons.push('selection:not-matched');
    if(hit.document.console.entryNode&&!hit.document.console.defaultInlineEligible)reasons.push('entry:over-inline-budget');
    return {...entry,reasons};
  });
  entries.push(...facts.facts.map(fact=>{
    const entry=factEntry(fact);return matchedFacts.has(fact.id)?entry:{...entry,reasons:[...entry.reasons,'selection:not-matched']};
  }));
  entries.push(...observations.map(observation=>{
    const content=`Execution fact ${observation.command}\n${JSON.stringify(observation)}`;
    return {id:`execution:${JSON.stringify(observation.identity)}:${String(observation.commandId)}`,tier:2 as const,kind:'fact' as const,
      selected:false,level:observation.level,bytes:Buffer.byteLength(content),tokens:null,content,
      reasons:[...(observation.state==='fresh'?[]:[`freshness:${observation.state}`]),
        ...(input.query&&!observation.command.toLowerCase().includes(input.query.toLowerCase())?['selection:not-matched']:[])]};
  }));
  entries.sort((a,b)=>a.tier-b.tier||(a.tier===2?Number(pin.has(b.id))-Number(pin.has(a.id)):0)
    ||compare(a.layer??'',b.layer??'')||compare(a.key?.[0]??'',b.key?.[0]??'')||compare(a.key?.[1]??'',b.key?.[1]??'')||compare(a.id,b.id));
  let tier1='',tier2='';
  const selected=entries.map(entry=>{
    if(entry.reasons.length)return entry;
    const reason=entry.kind==='fact'?`match:${entry.level}-fact`:pin.has(entry.id)?'selection:pinned':entry.tier===1?'selection:stable-core'
      :scopeMatched.has(entry.id)?'match:scope':'match:query';
    const current=entry.tier===1?tier1:tier2,next=current?`${current}\n\n${entry.content}`:entry.content;
    if(Buffer.byteLength(next)>(entry.tier===1?input.tier1Bytes:input.tier2Bytes))return {...entry,reasons:['budget:excluded']};
    if(entry.tier===1)tier1=next;else tier2=next;return {...entry,selected:true,reasons:[reason]};
  });
  // A changing source cannot be admitted merely because it was fresh earlier in assembly.
  const checked=merge(index.inspectKnowledge('',budget).hits,input.query?index.search(input.query,budget).hits:[],
    input.pin.length?index.inspectKnowledge(input.query,{...budget,keys:input.pin}).hits:[]);
  const checkedFacts=previewFacts(index,input.query);
  const receipt=(hits:readonly KnowledgeSearchHit[])=>JSON.stringify(hits.map(h=>[h.document.key,h.document.sha256,h.freshness,h.exclusionReasons]));
  if(receipt(checked)!==receipt(candidates)||JSON.stringify(checkedFacts)!==JSON.stringify(facts)||JSON.stringify(observe?.()??[])!==JSON.stringify(observations)||readBaseline(cwd)!==revision)throw new Error('CONTEXT_CHANGED_RETRY');
  const workspaceId=principal.kind==='session'?principal.scope.workspaceId:null;
  const dynamic=JSON.stringify({goal:lf(input.goal),actual:{cwd,baseline:revision,workspaceId},constraints:input.constraints.map(lf),
    handoff:input.handoff?{source:'caller_reported',verification:'unverified',reportedVerified:lf(input.handoff.verified),unresolved:lf(input.handoff.unresolved),next:lf(input.handoff.next)}:null,
    excluded:selected.filter(e=>!e.selected).map(e=>({id:e.id,reasons:e.reasons})),receiptFormat:'Return verified evidence, unresolved issues, and next actions.'});
  const texts=[JSON.stringify(toolProfile(principal)),tier1,tier2,dynamic];
  const tiers=texts.map((text,tier)=>({tier,text,bytes:Buffer.byteLength(text),tokens:null,sha256:digest(text),budgetBytes:tier===1?input.tier1Bytes:tier===2?input.tier2Bytes:null}));
  return {entries:selected,tiers,stableSha256:digest(JSON.stringify(texts.slice(0,2))),vaneSha256:digest(JSON.stringify(texts)),actual:{cwd,baseline:revision,workspaceId},
    anchorIndex:candidates.flatMap(hit=>hit.freshness.anchors.map(anchor=>({path:anchor.path,key:hit.document.key!,lines:anchor.lines,state:anchor.state}))),
    facts:facts.facts,visibility:{driverInput:'unknown',providerInput:'unknown',cacheInputTokens:null,cacheReadTokens:null,prefixControlled:false},warnings,
    runEvidenceContract:{source:'L0 runs',required:['runId','taskId','workspaceId','target','cwd','completeArguments','collectedCountOrAssertions','sourceVersion','artifactVersion','dependencyDigests','os','toolchain','environmentDigest','observedAt','exitCode'],executionGrading:'declared_observed_verified'}};
}
