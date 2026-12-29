import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { boundedFile } from './anchors.js';

export interface KnowledgeFileSnapshot {
  readonly bytes: Uint8Array | null;
  readonly mode: number;
  readonly type: 'regular' | 'absent';
  readonly digest: string;
}
export const knowledgeFileDigest=(bytes:Uint8Array|null,mode:number,type:string)=>createHash('sha256').update(JSON.stringify({
  sha256:bytes===null?null:createHash('sha256').update(bytes).digest('hex'),mode,type})).digest('hex');
export function knowledgeDirectoryIdentity(root:string):string {
  const stat=lstatSync(root,{bigint:true});
  if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error('UNSAFE_KNOWLEDGE_DIRECTORY');
  return `${stat.dev}:${stat.ino}`;
}
export function knowledgeFileSnapshot(root:string,path:string):KnowledgeFileSnapshot {
  knowledgeDirectoryIdentity(root);
  const file=boundedFile(root,path,true);
  let descriptor:number;
  try { descriptor=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0)); }
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT'){
    const mode=process.platform==='win32'?0o666:0o644;return {bytes:null,mode,type:'absent',digest:knowledgeFileDigest(null,mode,'absent')};
  }throw error;}
  try {
    const stat=fstatSync(descriptor),leaf=lstatSync(file);
    if(!stat.isFile()||stat.nlink>1||leaf.isSymbolicLink()||leaf.dev!==stat.dev||leaf.ino!==stat.ino)throw new Error('UNSAFE_KNOWLEDGE_TARGET');
    const bytes=readFileSync(descriptor),mode=stat.mode&0o777;
    return {bytes,mode,type:'regular',digest:knowledgeFileDigest(bytes,mode,'regular')};
  }finally{closeSync(descriptor);}
}
/** Caller owns approval, durable intent, backup and native Target lock. */
export function atomicKnowledgeReplace(root:string,path:string,bytes:Uint8Array,expectedDigest:string,expectedDirectoryIdentity:string):KnowledgeFileSnapshot {
  if(knowledgeDirectoryIdentity(root)!==expectedDirectoryIdentity)throw new Error('TARGET_DIRECTORY_CHANGED');
  const before=knowledgeFileSnapshot(root,path);
  if(before.digest!==expectedDigest)throw new Error('TARGET_CHANGED');
  const target=boundedFile(root,path,true),temporary=join(dirname(target),`.vane-${randomUUID()}.tmp`);
  const descriptor=openSync(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL,before.mode);
  let renamed=false;
  try {
    try {writeFileSync(descriptor,bytes);fchmodSync(descriptor,before.mode);fsyncSync(descriptor);}finally{closeSync(descriptor);}
    if(knowledgeFileSnapshot(root,path).digest!==expectedDigest)throw new Error('TARGET_CHANGED');
    if(knowledgeDirectoryIdentity(root)!==expectedDirectoryIdentity)throw new Error('TARGET_DIRECTORY_CHANGED');
    renameSync(temporary,target);renamed=true;
    return knowledgeFileSnapshot(root,path);
  }finally{if(!renamed)unlinkSync(temporary);}
}
