import { expect, test } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openKnowledgeIndex, parseOkfBundle } from '../src/index.js';
const card=(path:string,next?:string)=>({relPath:`${path}.md`,source:`---\ntype: Rule\nstatus: ${next?'deprecated':'stable'}\n${next?`superseded_by: ${next}.md\n`:''}x_vane:\n  layer: L2\n---\nAdvice`});
test('S06 a resolved same-package replacement retains both historical cards',()=>{
  const bundle=parseOkfBundle({packId:'p',documents:[card('old','new'),card('new')]});
  expect(bundle.replacements.old).toEqual({state:'resolved',chain:['old','new'],target:['p','new']});expect(bundle.documents).toHaveLength(2);
});
test('S06 malformed active replacement chains cannot claim fresh from valid anchors',()=>{
  const root=mkdtempSync(join(tmpdir(),'vane-chain-index-')),hash=createHash('sha256').update('safe').digest('hex');
  const documents=[card('a','b'),card('b','a')].map(item=>({...item,source:item.source.replace('status: deprecated','status: stable').replace('  layer: L2',`  layer: L2\n  anchors: [{path: code.txt, lines: [1, 1], exactLfSha256: ${hash}}]`),packId:'p'}));
  const index=openKnowledgeIndex({cacheDirectory:root,sources:{read:()=>documents},anchorSources:{read:()=> 'safe'}});
  try{expect(index.getFreshness(['p','a'])?.state).toBe('unknown');expect(index.getFreshness(['p','a'])?.notices.join(' ')).toContain('Replacement chain unknown');}
  finally{index.close();rmSync(root,{recursive:true,force:true});}
});
test.each([['cycle',[card('a','b'),card('b','a')]],['missing',[card('a','missing')]]] as const)('S06 %s replacement never resolves', (state,documents)=>{
  const bundle=parseOkfBundle({packId:'p',documents});expect(bundle.replacements.a!.state).toBe(state);expect(bundle.replacements.a!.target).toBeNull();
});
test('S06 replacement traversal beyond five hops is bounded unknown',()=>{
  const bundle=parseOkfBundle({packId:'p',documents:Array.from({length:30},(_,index)=>card(`n${index}`,index===29?undefined:`n${index+1}`))});
  expect(bundle.replacements.n0!.state).toBe('unknown');expect(bundle.replacements.n0!.chain).toHaveLength(6);expect(bundle.replacements.n0!.target).toBeNull();
});
