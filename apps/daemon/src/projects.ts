import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { discoverProject, directoryAnchorSource, directoryKnowledgeSource, directoryKnowledgeWriter, directoryProjectFacts, openKnowledgeIndex,
  parseOkfDocument,type KnowledgeIndex, type KnowledgePackDirectory, type KnowledgeMountConfirmation, type KnowledgeContext,
  type KnowledgeContentConfirmation, type KnowledgeDependency } from '@vane/knowledge-factory';
import type { RuntimeStore,KnowledgeProposal } from '@vane/orchestrator';
import { writePrivate } from './private-files.js';
import {readBaseline,UNVERSIONED_SOURCE} from './baseline.js';
import {sourceSnapshot} from './execution-evidence.js';

export interface ProjectPack extends KnowledgePackDirectory {
  readonly anchorDirectory?:string|undefined;readonly sourceBinding?:'project'|'shared'|undefined;
}
export interface ProjectMount { readonly projectId: string; readonly packs: readonly ProjectPack[] }
interface MountRecord { readonly projectId: string; readonly confirmation: KnowledgeMountConfirmation }
export class Projects {
  private readonly indices = new Map<string, {projectId:string;index:KnowledgeIndex;context:string}>();
  private mounts: ProjectMount[];
  private confirmations: MountRecord[];
  constructor(readonly store: RuntimeStore, private readonly dataDir: string) {
    const path = join(dataDir, 'project-mounts.json');
    this.mounts = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as ProjectMount[] : [];
    const confirmations = join(dataDir, 'mount-confirmations.json');
    this.confirmations = existsSync(confirmations) ? JSON.parse(readFileSync(confirmations, 'utf8')) as MountRecord[] : [];
  }
  close(): void { for (const value of this.indices.values()) value.index.close(); this.indices.clear(); }
  async open(cwd: string, packs: readonly ProjectPack[] = []) {
    const stat = lstatSync(cwd);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('INVALID_PROJECT');
    const canonical = realpathSync(cwd);
    const existing = this.store.listProjects().find(project => project.cwd === canonical);
    const project = existing ?? { id: randomUUID(), name: basename(canonical), cwd: canonical };
    // Inspect and validate all source/cache boundaries before persisting registration.
    const preflight = await discoverProject(canonical);
    if (new Set(packs.map(pack=>pack.packId)).size !== packs.length) throw new Error('INVALID_PACKS');
    const bound = packs.map(pack=>{
      const sourceBinding=pack.sourceBinding??'project';
      if((sourceBinding==='shared'&&!pack.anchorDirectory)||(sourceBinding==='project'&&pack.anchorDirectory))throw new Error('INVALID_PACK_BINDING');
      return {packId:pack.packId,directory:realpathSync(pack.directory),sourceBinding,
        ...(pack.anchorDirectory ? {anchorDirectory:realpathSync(pack.anchorDirectory)} : {})};
    });
    const context = this.context(project.id, canonical);
    const index = this.createIndex(project.id, canonical, bound, context);
    for(const [binding,value] of this.indices)if(value.projectId===project.id){value.index.close();this.indices.delete(binding);}
    this.indices.set(JSON.stringify([project.id,canonical]),{projectId:project.id,index,context:JSON.stringify(context)});
    this.store.putProject(project);
    this.mounts = [...this.mounts.filter(mount => mount.projectId !== project.id), { projectId: project.id, packs: bound }];
    writePrivate(this.dataDir, 'project-mounts.json', this.mounts);
    return { project, preflight };
  }
  require(id: string) { const project = this.store.getProject(id); if (!project) throw new Error('PROJECT_NOT_FOUND'); return project; }
  writablePack(id:string,packId:string):ProjectPack {
    if(packId==='@instructions'||packId==='@pack-inside')return {packId,directory:this.require(id).cwd,sourceBinding:'project'};
    if(packId==='@pack-outside'){
      this.require(id);const directory=join(this.dataDir,'managed-knowledge',id);mkdirSync(directory,{recursive:true,mode:0o700});
      if(lstatSync(directory).isSymbolicLink())throw new Error('PACK_NOT_WRITABLE');return {packId,directory:realpathSync(directory),sourceBinding:'project'};
    }
    this.require(id);const pack=this.mounts.find(mount=>mount.projectId===id)?.packs.find(pack=>pack.packId===packId);
    if(!pack || pack.sourceBinding==='shared')throw new Error('PACK_NOT_WRITABLE');
    const stat=lstatSync(pack.directory);if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error('PACK_NOT_WRITABLE');return pack;
  }
  hasPendingLegacyWrite(proposal:KnowledgeProposal):boolean {
    if(!proposal.path.endsWith('.md'))return false;
    const index=this.index(proposal.projectId);
    const physicalPath=directoryKnowledgeWriter([{packId:proposal.packId,directory:proposal.root}]).pathKey(proposal.packId,proposal.path);
    return index.hasPendingWrite(proposal.packId,proposal.path,physicalPath);
  }
  async indexInitialization(proposal:KnowledgeProposal):Promise<void> {
    if(proposal.targetKind==='agent_instructions')return;
    const project=this.require(proposal.projectId),packId=proposal.packId==='@pack-inside'?'local':'managed';
    const packs=this.mounts.find(mount=>mount.projectId===project.id)?.packs??[];
    await this.open(project.cwd,[...packs.filter(pack=>pack.packId!==packId),{packId,directory:proposal.root,sourceBinding:'project'}]);
  }
  approveKnowledge(projectId:string,taskId:string,packId:string,path:string,content:string,approvalRef:string,appliesTo:readonly string[]):void {
    const cwd=this.require(projectId).cwd,context=this.context(projectId,cwd),document=parseOkfDocument({packId,relPath:path,source:content});
    if(!document.key)throw new Error('KNOWLEDGE_CONCEPT_REQUIRED');
    const source=directoryAnchorSource([{packId,directory:cwd}]);
    const paths=[...new Set(document.console.anchors.map(anchor=>anchor.path))];
    const dependencies:KnowledgeDependency[]=[{kind:'environment',name:'runtime',sha256:context.environmentDigest}];
    for(const path of paths){const bytes=source.read(packId,path);if(bytes===null)throw new Error('KNOWLEDGE_DEPENDENCY_UNAVAILABLE');dependencies.push({kind:'source',packId,path,sha256:createHash('sha256').update(bytes).digest('hex')});}
    const scopes=[...new Set([...document.console.appliesTo,...appliesTo])];
    for(const scope of scopes){try{const bytes=source.read(packId,scope);if(bytes!==null&&!paths.includes(scope))dependencies.push({kind:'source',packId,path:scope,sha256:createHash('sha256').update(bytes).digest('hex')});}catch{/* Selectors are not necessarily literal filenames. */}}
    if(scopes.length){let sha256='unknown';try{sha256=sourceSnapshot(cwd,['.git']).sha256;}catch{/* Unknown complete coverage remains labelled in the index. */}dependencies.push({kind:'source_snapshot',sha256});}
    if(document.type?.toLowerCase()==='pitfall'&&(!document.console.appliesTo.length||!dependencies.some(dep=>dep.kind==='source'||dep.kind==='source_snapshot')))throw new Error('PITFALL_EVIDENCE_REQUIRED');
    const confirmation:KnowledgeContentConfirmation={approvalRef,key:document.key,context,sha256:document.sha256,dependencies};
    this.store.putAttentionItem({id:`knowledge-confirmation:${projectId}:${packId}:${document.conceptId}`,taskId,data:{kind:'knowledge_confirmation',projectId,confirmation}});
    this.index(projectId).refresh();
  }
  index(id: string, cwd?:string): KnowledgeIndex {
    const project = this.require(id), actual=realpathSync(cwd??project.cwd), context = this.context(id, actual), binding=JSON.stringify([id,actual]);
    const current = this.indices.get(binding); if (current && current.context === JSON.stringify(context)) return current.index;
    // A failed replacement must never leave a closed connection reusable by an
    // earlier context. Release the single writer before opening its replacement.
    this.indices.delete(binding);
    current?.index.close();
    const packs = this.mounts.find(mount => mount.projectId === id)?.packs ?? [];
    const index = this.createIndex(id, actual, packs, context);
    this.indices.set(binding,{projectId:id,index,context:JSON.stringify(context)}); return index;
  }
  previewMounts(id: string) {
    const index = this.index(id);
    return (this.mounts.find(mount=>mount.projectId===id)?.packs ?? []).map(pack=>index.previewMount(pack.packId));
  }
  confirmMount(id: string, packId: string, sha256: string) {
    if (!this.mounts.find(mount=>mount.projectId===id)?.packs.some(pack=>pack.packId===packId)) throw new Error('NOT_FOUND');
    const preview = this.index(id).previewMount(packId);
    if (preview.snapshot.sha256 !== sha256) throw new Error('MOUNT_CHANGED_RETRY');
    const confirmation: KnowledgeMountConfirmation = { approvalRef: randomUUID(), snapshot: preview.snapshot,
      context: this.context(id, this.require(id).cwd), dependencies: [] };
    const records = [...this.confirmations.filter(record=>record.projectId!==id||record.confirmation.snapshot.packId!==packId), {projectId:id,confirmation}];
    writePrivate(this.dataDir, 'mount-confirmations.json', records); this.confirmations = records;
    return this.index(id).previewMount(packId);
  }
  private context(id: string, cwd: string): KnowledgeContext {
    const sourceVersion = readBaseline(cwd) ?? UNVERSIONED_SOURCE;
    return {workspaceId:id,sourceVersion,environmentDigest:createHash('sha256').update(JSON.stringify({node:process.versions.node,platform:process.platform,arch:process.arch})).digest('hex')};
  }
  private createIndex(id: string, cwd: string, packs: readonly ProjectPack[], context: KnowledgeContext) {
    let currentSourceSnapshot:string|null|undefined;
    const source=directoryKnowledgeSource(packs),shared=new Set(packs.filter(pack=>pack.sourceBinding==='shared').map(pack=>pack.packId));
    return openKnowledgeIndex({cacheDirectory:this.cacheDirectory(JSON.stringify([id,cwd])),sources:{...source,read:()=>{
      const inputs=source.read();for(const input of inputs)if(shared.has(input.packId)){
        const layer=parseOkfDocument(input).console.layer;if(layer&&layer!=='L3')throw new Error('INVALID_SHARED_SOURCE');
      }return inputs;
    }},
      anchorSources:directoryAnchorSource(packs.map(pack=>({packId:pack.packId,directory:pack.sourceBinding==='shared'?pack.anchorDirectory!:cwd}))),
      projectFacts:directoryProjectFacts(id,cwd),evidence:{context,environment:name=>name==='runtime'?context.environmentDigest:null,
        sourceSnapshot:()=>{if(currentSourceSnapshot===undefined){try{currentSourceSnapshot=sourceSnapshot(cwd,['.git']).sha256;}catch{currentSourceSnapshot=null;}}return currentSourceSnapshot;},
        read:()=>{currentSourceSnapshot=undefined;return {contents:this.store.listAttentionItems().filter(item=>item.data.kind==='knowledge_confirmation'&&item.data.projectId===id)
          .map(item=>item.data.confirmation as unknown as KnowledgeContentConfirmation),mounts:this.confirmations.filter(record=>record.projectId===id).map(record=>record.confirmation),
          updating:this.store.listAttentionItems().filter(item=>item.data.unresolved===true).flatMap(item=>{
            if(item.data.kind==='knowledge_write')return packs.filter(pack=>pack.directory===item.data.root).map(pack=>[pack.packId,String(item.data.path)] as const);
            if(item.data.kind!=='knowledge_replacement')return [];
            const batch=item.data.batch as {items:readonly {proposalId:string}[]};return batch.items.flatMap(value=>{
              const proposal=this.store.getAttentionItem(`proposal:${value.proposalId}`)?.data.proposal as {root:string;path:string}|undefined;
              return proposal?packs.filter(pack=>pack.directory===proposal.root).map(pack=>[pack.packId,proposal.path] as const):[];
            });
          })};}}});
  }
  private cacheDirectory(id: string): string { return join(this.dataDir, 'cache', createHash('sha256').update(id).digest('hex')); }
}
