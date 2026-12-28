import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { KnowledgeIndex, KnowledgeSearchHit, ProjectFactHit, KnowledgeSearchScope } from '@vane/knowledge-factory';
import type { Principal } from './auth.js';
import { previewSchema } from './context-input.js';
import { toolProfile } from './tool-profile.js';
const execute = promisify(execFile);
const lf = (value: string) => value.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export interface PreviewEntry {
  readonly id: string; readonly tier: 1|2; readonly kind: 'knowledge'|'fact'; readonly selected: boolean;
  readonly reasons: readonly string[]; readonly bytes: number; readonly tokens: null; readonly content: string;
  readonly key?: readonly [string,string]; readonly level?: 'declared'; readonly anchors?: KnowledgeSearchHit['freshness']['anchors'];
  readonly layer?: string;
}
export interface ContextPreview {
  readonly entries: readonly PreviewEntry[];
  readonly tiers: readonly { readonly tier: number; readonly text: string; readonly bytes: number; readonly tokens: null; readonly sha256: string; readonly budgetBytes: number|null }[];
  readonly stableSha256: string; readonly vaneSha256: string;
  readonly actual: {readonly cwd:string;readonly baseline:string|null;readonly workspaceId:string|null};
  readonly anchorIndex: readonly {readonly path:string;readonly key:readonly [string,string];readonly lines:readonly [number,number];readonly state:string}[];
  readonly facts: readonly ProjectFactHit[];
  readonly visibility: { readonly driverInput: 'unknown'; readonly providerInput:'unknown';readonly cacheInputTokens:null;readonly cacheReadTokens:null;readonly prefixControlled:false };
  readonly warnings: readonly string[];
  readonly runEvidenceContract: {readonly source:'L0 runs'; readonly required:readonly string[];readonly executionGrading:'pending R06'};
}
function entryId(hit: KnowledgeSearchHit) { return JSON.stringify(hit.document.key); }
function knowledge(hit: KnowledgeSearchHit, tier:1|2): PreviewEntry {
  const content = `Knowledge ${hit.document.key!.join(':')}\n${lf(hit.document.source)}`;
  return {id:entryId(hit),key:hit.document.key!,layer:String(hit.document.console.layer),tier,kind:'knowledge',selected:false,reasons:[...hit.exclusionReasons],
    bytes:Buffer.byteLength(content),tokens:null,content,anchors:hit.freshness.anchors};
}
function factEntry(fact:ProjectFactHit):PreviewEntry {
  const content = `Declared fact ${fact.id}\n${lf(fact.value)}\nSources ${JSON.stringify(fact.sources)}\nDependency digest ${fact.dependencyDigest}`;
  return {id:`fact:${fact.id}`,tier:2,kind:'fact',selected:false,reasons:[...fact.exclusionReasons],bytes:Buffer.byteLength(content),tokens:null,content,level:'declared'};
}
async function baseline(cwd:string):Promise<string|null> {
  try { const result=await execute('git',['--no-optional-locks','-C',cwd,'rev-parse','HEAD'],{windowsHide:true,timeout:2000,maxBuffer:1024,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}});return /^[0-9a-f]{40,64}$/.test(result.stdout.trim())?result.stdout.trim():null; }
  catch{return null;}
}
/** Recheck real source bytes at this call; Pin never overrides safety exclusions. */
export async function previewContext(index:KnowledgeIndex,cwd:string,principal:Principal,value:unknown):Promise<ContextPreview> {
  const input=previewSchema.parse(value), revision=await baseline(cwd);
  index.refresh();
  const budget={mode:'inspect' as const,limit:100,...(input.scope?{scope:input.scope as KnowledgeSearchScope}:{})};
  const inventory=index.inspectKnowledge(input.query,budget);
  const matches=input.query?index.search(input.query,budget).hits:[];
  const pinned=input.pin.length?index.inspectKnowledge(input.query,{...budget,keys:input.pin}).hits:[];
  const merge=(...groups:readonly (readonly KnowledgeSearchHit[])[])=>[...new Map(groups.flat().map(hit=>[entryId(hit),hit])).values()]
    .sort((a,b)=>compare(entryId(a),entryId(b)));
  const candidates=merge(inventory.hits,matches,pinned);
  const matched=new Set(matches.map(entryId)),pin=new Set(input.pin.map(k=>JSON.stringify(k))),mute=new Set(input.mute.map(k=>JSON.stringify(k)));
  const facts=index.lookup_facts('',{mode:'inspect',limit:100});
  const matchedFacts=new Set((input.query?index.lookup_facts(input.query,{mode:'inspect',limit:100}):facts).facts.map(fact=>fact.id));
  const warnings=[...facts.warnings];
  if(inventory.literalScanTruncated||inventory.hits.length===100)warnings.push('Knowledge inventory is bounded; narrow the mounted packs or query.');
  const known=new Set(candidates.map(entryId));
  for(const id of pin)if(!known.has(id))warnings.push(`Pinned concept unavailable in current bounded snapshot: ${id}`);
  const entries:PreviewEntry[]=candidates.map(hit=>{
    const id=entryId(hit),stable=hit.document.console.entryNode||['rule','guideline','spec','constraint'].includes(hit.document.type?.toLowerCase()??'')||pin.has(id);
    const entry=knowledge(hit,stable?1:2),reasons=[...entry.reasons];
    if(mute.has(id))reasons.push('selection:muted');
    if(!stable&&!matched.has(id))reasons.push('selection:not-matched');
    if(hit.document.console.entryNode&&!hit.document.console.defaultInlineEligible)reasons.push('entry:over-inline-budget');
    return {...entry,reasons};
  });
  entries.push(...facts.facts.map(fact=>{
    const entry=factEntry(fact);return matchedFacts.has(fact.id)?entry:{...entry,reasons:[...entry.reasons,'selection:not-matched']};
  }));
  entries.sort((a,b)=>a.tier-b.tier||compare(a.kind==='knowledge'?JSON.stringify([a.layer,...a.key!]):a.id,
    b.kind==='knowledge'?JSON.stringify([b.layer,...b.key!]):b.id));
  let tier1='',tier2='';
  const selected=entries.map(entry=>{
    if(entry.reasons.length)return entry;
    const reason=entry.kind==='fact'?'match:declared-fact':pin.has(entry.id)?'selection:pinned':entry.tier===1?'selection:stable-core':'match:query';
    const current=entry.tier===1?tier1:tier2,next=current?`${current}\n\n${entry.content}`:entry.content;
    if(Buffer.byteLength(next)>(entry.tier===1?input.tier1Bytes:input.tier2Bytes))return {...entry,reasons:['budget:excluded']};
    if(entry.tier===1)tier1=next;else tier2=next;return {...entry,selected:true,reasons:[reason]};
  });
  // A changing source cannot be admitted merely because it was fresh earlier in assembly.
  const checked=merge(index.inspectKnowledge(input.query,budget).hits,input.query?index.search(input.query,budget).hits:[],
    input.pin.length?index.inspectKnowledge(input.query,{...budget,keys:input.pin}).hits:[]);
  const checkedFacts=index.lookup_facts('',{mode:'inspect',limit:100});
  const receipt=(hits:readonly KnowledgeSearchHit[])=>JSON.stringify(hits.map(h=>[h.document.key,h.document.sha256,h.freshness,h.exclusionReasons]));
  if(receipt(checked)!==receipt(candidates)||JSON.stringify(checkedFacts)!==JSON.stringify(facts)||await baseline(cwd)!==revision)throw new Error('CONTEXT_CHANGED_RETRY');
  const workspaceId=principal.kind==='session'?principal.scope.workspaceId:null;
  const dynamic=JSON.stringify({goal:lf(input.goal),actual:{cwd,baseline:revision,workspaceId},constraints:input.constraints.map(lf),
    handoff:input.handoff?{verified:lf(input.handoff.verified),unresolved:lf(input.handoff.unresolved),next:lf(input.handoff.next)}:null,
    excluded:selected.filter(e=>!e.selected).map(e=>({id:e.id,reasons:e.reasons})),receiptFormat:'Return verified evidence, unresolved issues, and next actions.'});
  const texts=[JSON.stringify(toolProfile(principal)),tier1,tier2,dynamic];
  const tiers=texts.map((text,tier)=>({tier,text,bytes:Buffer.byteLength(text),tokens:null,sha256:digest(text),budgetBytes:tier===1?input.tier1Bytes:tier===2?input.tier2Bytes:null}));
  return {entries:selected,tiers,stableSha256:digest(JSON.stringify(texts.slice(0,2))),vaneSha256:digest(JSON.stringify(texts)),actual:{cwd,baseline:revision,workspaceId},
    anchorIndex:candidates.flatMap(hit=>hit.freshness.anchors.map(anchor=>({path:anchor.path,key:hit.document.key!,lines:anchor.lines,state:anchor.state}))),
    facts:facts.facts,visibility:{driverInput:'unknown',providerInput:'unknown',cacheInputTokens:null,cacheReadTokens:null,prefixControlled:false},warnings,
    runEvidenceContract:{source:'L0 runs',required:['runId','taskId','workspaceId','target','cwd','completeArguments','collectedCountOrAssertions','sourceVersion','artifactVersion','dependencyDigests','os','toolchain','environmentDigest','observedAt','exitCode'],executionGrading:'pending R06'}};
}
