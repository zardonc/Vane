import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { discoverProject, directoryAnchorSource, directoryKnowledgeSource, directoryProjectFacts, openKnowledgeIndex,
  parseOkfDocument,type KnowledgeIndex, type KnowledgePackDirectory, type KnowledgeMountConfirmation, type KnowledgeContext } from '@vane/knowledge-factory';
import type { RuntimeStore } from '@vane/orchestrator';
import { writePrivate } from './private-files.js';
import {readBaseline,UNVERSIONED_SOURCE} from './baseline.js';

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
  index(id: string, cwd?:string): KnowledgeIndex {
    const project = this.require(id), actual=realpathSync(cwd??project.cwd), context = this.context(id, actual), binding=JSON.stringify([id,actual]);
    const current = this.indices.get(binding); if (current && current.context === JSON.stringify(context)) return current.index;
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
    const source=directoryKnowledgeSource(packs),shared=new Set(packs.filter(pack=>pack.sourceBinding==='shared').map(pack=>pack.packId));
    return openKnowledgeIndex({cacheDirectory:this.cacheDirectory(JSON.stringify([id,cwd])),sources:{...source,read:()=>{
      const inputs=source.read();for(const input of inputs)if(shared.has(input.packId)){
        const layer=parseOkfDocument(input).console.layer;if(layer&&layer!=='L3')throw new Error('INVALID_SHARED_SOURCE');
      }return inputs;
    }},
      anchorSources:directoryAnchorSource(packs.map(pack=>({packId:pack.packId,directory:pack.sourceBinding==='shared'?pack.anchorDirectory!:cwd}))),
      projectFacts:directoryProjectFacts(id,cwd),evidence:{context,read:()=>({contents:[],mounts:this.confirmations.filter(record=>record.projectId===id).map(record=>record.confirmation)})}});
  }
  private cacheDirectory(id: string): string { return join(this.dataDir, 'cache', createHash('sha256').update(id).digest('hex')); }
}
