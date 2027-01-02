import { lstatSync, realpathSync } from 'node:fs';
import { z } from 'zod';
import type { ManagedTask } from '@vane/orchestrator';
import type { Principal } from './auth.js';
import { previewContext } from './context.js';
import type { ExecutionObservation } from './execution-evidence.js';
import type { Projects } from './projects.js';
import { knowledgeScopeSchema } from './request-schemas.js';

/** The authenticated HTTP/MCP handlers and dispatch brief share one knowledge source selection. */
export class KnowledgeQueries {
  constructor(private readonly projects:Projects,
    private readonly observations:(projectId:string,cwd:string,query?:string)=>readonly ExecutionObservation[]){}
  private taskCwd(task:Pick<ManagedTask,'workspace'|'cwd'>){
    if(task.workspace?.mode==='worktree'){
      const confirmation=task.workspace.confirmation;
      if(!confirmation||confirmation.cwd!==task.cwd||confirmation.writeBoundary!==task.cwd)throw new Error('WORKSPACE_CONFIRMATION_REQUIRED');
      const canonical=realpathSync(task.cwd),stat=lstatSync(task.cwd);
      if(canonical!==confirmation.cwd||!stat.isDirectory()||stat.isSymbolicLink())throw new Error('WORKSPACE_MUTABLE_LINK_UNSUPPORTED');
      return canonical;
    }
    return realpathSync(task.workspace?.sourceCwd??task.cwd);
  }
  sourceCwd(principal:Principal,projectId:string):string{
    if(principal.kind==='management')return realpathSync(this.projects.require(projectId).cwd);
    const task=this.projects.store.getTask(principal.scope.taskId);if(!task)throw new Error('FORBIDDEN');
    return this.taskCwd(task as ManagedTask);
  }
  prepare(task:ManagedTask,principal:Principal){
    const cwd=this.taskCwd(task);
    return previewContext(this.projects.index(task.projectId,cwd),cwd,principal,{...task.knowledge,goal:task.goal},
      ()=>this.observations(task.projectId,task.cwd));
  }
  async invoke(principal:Principal,name:string,args:Record<string,unknown>){
    const projectId=z.string().parse(args.projectId),cwd=this.sourceCwd(principal,projectId),index=this.projects.index(projectId,cwd);
    if(name==='preview_context'){
      const {projectId:_project,mode:_mode,...input}=args;void _project;void _mode;
      return previewContext(index,cwd,principal,input,()=>this.observations(projectId,cwd));
    }
    const query=z.string().max(512).parse(args.query??''),mode=z.enum(['default','inspect']).parse(args.mode??'default');
    if(name==='search_knowledge'){
      const scope=knowledgeScopeSchema.optional().parse(args.scope);
      return index.search(query,{mode,...(scope?{scope:{...(scope.paths?{paths:scope.paths}:{}),...(scope.tools?{tools:scope.tools}:{}),
        ...(scope.error===undefined?{}:{error:scope.error})}}:{})});
    }
    if(name==='lookup_facts')return {...index.lookup_facts(query,{mode}),executionObservations:this.observations(projectId,cwd,query).filter(item=>mode==='inspect'||item.state==='fresh')};
    throw new Error('FORBIDDEN');
  }
}
