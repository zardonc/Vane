import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { NormalizedAgentEvent } from '@vane/agent-gateway';
import type { ManagedTask, RuntimeStore } from '@vane/orchestrator';
import {knowledgeFileSnapshot} from '@vane/knowledge-factory';
import { readBaseline } from './baseline.js';
import { hasClosedNodeTestCalls } from './execution-source.js';

const hash=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const ambientGlobals=new Set(Object.getOwnPropertyNames(globalThis).filter(name=>!['require','module','exports','undefined','NaN','Infinity'].includes(name)));
let executableCache:{identity:string;digest:string}|undefined;
function executableDigest():string {
  const stat=lstatSync(process.execPath,{bigint:true}),identity=JSON.stringify([String(stat.dev),String(stat.ino),String(stat.size),String(stat.mtimeNs)]);
  if(executableCache?.identity!==identity)executableCache={identity,digest:hash(readFileSync(process.execPath))};
  return executableCache.digest;
}
export interface ExecutionBasis {readonly cwd:string;readonly sourceDigest:string;readonly sourceVersion:string|null;readonly environmentDigest:string;readonly toolchain:string;readonly reason?:string}
export interface ExecutionObservation extends Readonly<Record<string,unknown>> {
  readonly kind:'execution_observation';readonly projectId:string;readonly taskId:string;readonly basis:ExecutionBasis;
  readonly command:string;readonly exitCode:number|null;readonly collected:number|null;readonly passed:number|null;
  readonly level:'observed'|'verified';readonly state:'fresh'|'stale'|'unknown';
}
function hasCoveredPackageScope(root:string,directory:string):boolean {
  for(let scope=directory;;scope=dirname(scope)){
    if(existsSync(join(scope,'package.json')))return true;
    if(scope===root)return false;
  }
}
/** Complete bounded execution inputs. Unreadable dependencies make coverage unknown. */
export function sourceSnapshot(cwd:string,excluded:readonly string[]=['.git','.vane']):{cwd:string;sha256:string;unboundDependencies:boolean} {
  const root=realpathSync(cwd);
  const entries:[string,string][]=[];let bytes=0,unboundDependencies=false;
  const walk=(directory:string)=>{
    for(const name of readdirSync(directory).sort()){
      if(excluded.includes(name))continue;
      const path=join(directory,name),stat=lstatSync(path);
      if(stat.isSymbolicLink()||stat.nlink>1&&!stat.isDirectory())throw new Error('OBSERVATION_UNKNOWN_LINK');
      if(stat.isDirectory())walk(path);
      else if(stat.isFile()){
        bytes+=stat.size;if(entries.length>=10000||bytes>64*1024*1024)throw new Error('OBSERVATION_SOURCE_BUDGET');
        const relativePath=relative(root,path).replaceAll('\\','/'),snapshot=knowledgeFileSnapshot(root,relativePath);
        if(snapshot.bytes===null)throw new Error('OBSERVATION_SOURCE_CHANGED');entries.push([relativePath,hash(snapshot.bytes)]);
        if(!unboundDependencies&&/\.[cm]?js$/.test(name)){
          const source=Buffer.from(snapshot.bytes).toString('utf8'),requires=[...source.matchAll(/\brequire\s*\(\s*(['"])([^'"]+)\1\s*\)/g)];
          // Verification covers a deliberately closed source subset. Computed
          // access, escaped names and ambient globals can hide external inputs.
          const ambientAccess=[...source.matchAll(/[A-Za-z_$][\w$]*/g)].some(match=>ambientGlobals.has(match[0]));
          if(name.endsWith('.js')&&!hasCoveredPackageScope(root,directory)
            ||requires.length!==(source.match(/\brequire\b/g)?.length??0)||ambientAccess
            ||/\[|\\[ux]|\bmodule\b(?!\s*\.\s*exports\b)|\b(?:import|this|constructor|arguments)\b/.test(source)
            ||!hasClosedNodeTestCalls(source))unboundDependencies=true;
          for(const match of requires){const specifier=match[2]!;
            if(['node:test','node:assert','node:assert/strict'].includes(specifier))continue;
            const modulePath=resolve(directory,specifier),target=relative(root,modulePath);
            if(!specifier.startsWith('.')||isAbsolute(target)||target==='..'||target.startsWith(`..${sep}`)||target.split(sep).some(part=>['.git','.vane'].includes(part)))unboundDependencies=true;
            else{
              // Only exact inspected modules and JSON data are covered. Directory
              // entry points, implicit extensions and native/TypeScript loaders
              // may select executable inputs this snapshot cannot inspect.
              try{if(!/\.(?:[cm]?js|json)$/.test(modulePath)||!lstatSync(modulePath).isFile())unboundDependencies=true;}
              catch{unboundDependencies=true;}
            }
          }
        }
      }else throw new Error('OBSERVATION_UNKNOWN_SOURCE');
    }
  };
  walk(root);
  return {cwd:root,sha256:hash(JSON.stringify(entries)),unboundDependencies};
}
export function executionBasis(cwd:string,environment:NodeJS.ProcessEnv=process.env):ExecutionBasis {
  const {cwd:root,sha256,unboundDependencies}=sourceSnapshot(cwd);
  return {cwd:root,sourceDigest:sha256,sourceVersion:readBaseline(root),
    environmentDigest:hash(JSON.stringify({node:process.versions.node,platform:process.platform,arch:process.arch,
      executable:executableDigest(),environment:Object.keys(environment).sort().map(key=>[key,environment[key]??null])})),toolchain:`Node ${process.versions.node}`,
    ...(unboundDependencies?{reason:'OBSERVATION_DEPENDENCY_COVERAGE_UNKNOWN'}:{})};
}
export function optionalExecutionBasis(cwd:string,environment:NodeJS.ProcessEnv=process.env):ExecutionBasis {
  try{return executionBasis(cwd,environment);}catch(error){return {cwd,sourceDigest:'unknown',sourceVersion:null,environmentDigest:'unknown',toolchain:'unknown',reason:String(error)};}
}
function count(output:string,name:string):number|null {
  const matches=[...output.matchAll(new RegExp(`^# ${name} (\\d+)\\s*$`,'gm'))];
  return matches.length===1?Number(matches[0]![1]):null;
}
export function recordObservation(store:RuntimeStore,task:ManagedTask,event:Extract<NormalizedAgentEvent,{type:'command_completed'}>,basis:ExecutionBasis,environment:NodeJS.ProcessEnv=process.env):ExecutionObservation {
  let current:ExecutionBasis|undefined;try{current=executionBasis(event.cwd,environment);}catch{/* Unknown source cannot verify execution. */}
  const collected=count(event.output,'tests'),passed=count(event.output,'pass'),failed=count(event.output,'fail');
  const knownBasis=/^[a-f0-9]{64}$/.test(basis.sourceDigest)&&/^[a-f0-9]{64}$/.test(basis.environmentDigest);
  const bound=knownBasis&&!basis.reason&&!current?.reason&&current?.cwd===basis.cwd&&current.sourceDigest===basis.sourceDigest&&current.environmentDigest===basis.environmentDigest;
  const tokens=event.command.match(/"(?:[^"\\]|\\.)*"|[^\s]+/g)?.map(token=>{
    if(!token.startsWith('"'))return token;try{return JSON.parse(token) as string;}catch{return token.slice(1,-1);}
  })??[];
  const files=tokens.slice(2).filter(token=>token!=='--test-reporter=tap');
  const covered=files.length>0&&files.every(file=>{
    if(file.startsWith('-')||/[;&|<>*?[\]{}()]/.test(file)||!/\.[cm]?js$/.test(file))return false;
    try{const resolved=realpathSync(resolve(event.cwd,file));if(!lstatSync(resolved).isFile())return false;
      const path=relative(basis.cwd,resolved);
      return path!==''&&!isAbsolute(path)&&path!=='..'&&!path.startsWith(`..${sep}`)&&!path.split(sep).some(part=>['.git','.vane'].includes(part));
    }catch{return false;}
  })&&!environment.NODE_OPTIONS;
  const nodeCommand=tokens[0]===process.execPath&&tokens[1]==='--test'&&covered;
  const observation:ExecutionObservation={kind:'execution_observation',projectId:task.projectId,taskId:task.id,identity:event.identity,
    basis,command:event.command,exitCode:event.exitCode,collected,passed,failed,
    level:bound&&task.workspace.mode==='read_only'&&nodeCommand&&event.exitCode===0&&collected!==null&&collected>0&&passed!==null&&passed>0&&failed===0?'verified':'observed',
    state:!covered||basis.reason||current?.reason?'unknown':bound?'fresh':knownBasis&&current?'stale':'unknown',commandId:event.commandId,evidenceSource:'native_command_completion',environmentScope:'Node executable, complete daemon environment digest and bounded execution directory'};
  const receipt={...observation,runId:event.identity.runId,workspaceId:event.identity.workspaceId,target:task.goal,cwd:basis.cwd,completeArguments:tokens,
    sourceVersion:basis.sourceVersion,artifactVersion:basis.sourceDigest,dependencyDigests:{sourceSnapshot:basis.sourceDigest},os:process.platform,
    toolchain:basis.toolchain,environmentDigest:basis.environmentDigest,observedAt:new Date().toISOString()};
  store.putAttentionItem({id:`execution-observation:${event.identity.runId}:${event.commandId}`,taskId:task.id,data:receipt});return receipt;
}
export function executionObservations(store:RuntimeStore,projectId:string,cwd:string,query='',environmentForTask:(id:string)=>NodeJS.ProcessEnv=()=>process.env):readonly ExecutionObservation[] {
  const observations=store.listAttentionItems().filter(item=>item.data.kind==='execution_observation'&&item.data.projectId===projectId)
    .map(item=>item.data as ExecutionObservation).filter(item=>!query||item.command.toLowerCase().includes(query.toLowerCase()));
  if(!observations.length)return [];
  const bases=new Map<string,ExecutionBasis|undefined>();
  return observations.map(item=>{if(!bases.has(item.taskId)){try{bases.set(item.taskId,executionBasis(cwd,environmentForTask(item.taskId)));}catch{bases.set(item.taskId,undefined);}}
    const current=bases.get(item.taskId),task=store.getTask(item.taskId) as ManagedTask|undefined,identity=item.identity as {requirementRevision?:number};return {...item,
      state:item.state==='unknown'||!current||current.reason?'unknown':current.cwd===item.basis.cwd&&current.sourceDigest===item.basis.sourceDigest
      &&current.environmentDigest===item.basis.environmentDigest&&(!task?.requirementRevision||task.requirementRevision===identity.requirementRevision)?'fresh':'stale'};});
}
