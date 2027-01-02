import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { commitTreeSha, parseBlobs, parseTrees, readBlobs, readTrees } from '../src/workspace/delivery-git.js';
import { DeliveryService } from '../src/workspace/delivery.js';

const objectSha=(bytes:Buffer)=>createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
test.each(['sha1','sha256'])('delivery batch reads binary, empty and duplicate blobs in a %s repository',async format=>{
  const parent=resolve('target/issue-30/object-tests');mkdirSync(parent,{recursive:true});
  const root=mkdtempSync(join(parent,'case-'));
  const git=(args:string[],input?:Buffer)=>execFileSync('git',['-c','core.hooksPath=','-c','core.fsmonitor=false','-C',root,...args],{input,windowsHide:true});
  try{
    git(['init',`--object-format=${format}`]);
    const binary=Buffer.from([0,10,255,13,10,97]),empty=Buffer.alloc(0);
    const first={objectSha:git(['hash-object','-w','--stdin'],binary).toString().trim(),size:binary.length};
    const second={objectSha:git(['hash-object','-w','--stdin'],empty).toString().trim(),size:0};
    const actual:Buffer[]=[];
    await readBlobs(root,[first,second,first],(_file,bytes)=>actual.push(Buffer.from(bytes)));
    expect(actual).toEqual([binary,empty,binary]);
    await expect(readBlobs(root,[{objectSha:'0'.repeat(first.objectSha.length),size:0}],()=>{})).rejects.toThrow('DELIVERY_ARTIFACT_TAMPERED');
    const tree=git(['write-tree']).toString().trim();
    await expect(readBlobs(root,[{objectSha:tree,size:0}],()=>{})).rejects.toThrow('DELIVERY_ARTIFACT_TAMPERED');
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('delivery reuses recursive listing without changing nested file ordering',async()=>{
  const parent=resolve('target/issue-30/object-tests');mkdirSync(parent,{recursive:true});const root=mkdtempSync(join(parent,'case-'));
  const git=(args:string[])=>execFileSync('git',['-c','core.hooksPath=','-c','core.fsmonitor=false','-C',root,...args],{windowsHide:true});
  try{
    git(['init']);mkdirSync(join(root,'a'));mkdirSync(join(root,'a','nested'));
    writeFileSync(join(root,'a','z'),'z');writeFileSync(join(root,'a','nested','é.txt'),'nested');writeFileSync(join(root,'a.txt'),'top');
    git(['add','.']);const tree=git(['write-tree']).toString().trim();
    const delivery=Object.create(DeliveryService.prototype) as {treeObjects(source:string,tree:string):Promise<string>};
    expect(await delivery.treeObjects(root,tree)).toBe(git(['ls-tree','-r','-z',tree]).toString());
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('delivery batch parser rejects mismatched, missing, truncated and trailing object records',()=>{
  const bytes=Buffer.from([0,10,255]),file={objectSha:objectSha(bytes),size:bytes.length};
  const header=Buffer.from(`${file.objectSha} blob ${file.size}\n`),valid=Buffer.concat([header,bytes,Buffer.from('\n')]);
  expect(parseBlobs(valid,[file])).toEqual([bytes]);
  for(const invalid of [
    Buffer.from(`${file.objectSha} missing\n`),
    Buffer.concat([Buffer.from(`${'0'.repeat(40)} blob 3\n`),bytes,Buffer.from('\n')]),
    Buffer.concat([Buffer.from(`${file.objectSha} tree 3\n`),bytes,Buffer.from('\n')]),
    Buffer.concat([Buffer.from(`${file.objectSha} blob 4\n`),bytes,Buffer.from('\n')]),
    valid.subarray(0,valid.length-1),Buffer.concat([valid,Buffer.from('extra')]),
    Buffer.concat([header,Buffer.from([0,10,254]),Buffer.from('\n')]),
  ])expect(()=>parseBlobs(invalid,[file])).toThrow('DELIVERY_ARTIFACT_TAMPERED');
});

test.each(['sha1','sha256'])('delivery tree batch reads nested trees and rejects missing, wrong-type and invalid SHAs in a %s repository',async format=>{
  const parent=resolve('target/issue-30/object-tests');mkdirSync(parent,{recursive:true});
  const root=mkdtempSync(join(parent,'case-'));
  const git=(args:string[],input?:Buffer)=>execFileSync('git',['-c','core.hooksPath=','-c','core.fsmonitor=false','-C',root,...args],{input,windowsHide:true});
  try{
    git(['init',`--object-format=${format}`]);
    mkdirSync(join(root,'sub','deep'),{recursive:true});
    writeFileSync(join(root,'top.txt'),'top');
    writeFileSync(join(root,'sub','deep','nested.txt'),'nested');
    git(['add','.']);
    const rootTree=git(['write-tree']).toString().trim();
    const subTrees=git(['ls-tree','-r','-t','-z',rootTree]).toString('utf8').split('\0').filter(Boolean)
      .map(line=>line.slice(0,line.indexOf('\t')).split(' '))
      .filter(parts=>parts[1]==='tree')
      .map(parts=>parts[2]!);
    const blobSha=git(['hash-object','-w','--stdin'],Buffer.from('top')).toString().trim();
    await readTrees(root,[rootTree,...subTrees]);
    await expect(readTrees(root,['0'.repeat(rootTree.length)])).rejects.toThrow('DELIVERY_ARTIFACT_TAMPERED');
    await expect(readTrees(root,[blobSha])).rejects.toThrow('DELIVERY_ARTIFACT_TAMPERED');
    await expect(readTrees(root,['not-a-sha'])).rejects.toThrow('DELIVERY_ARTIFACT_TAMPERED');
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('delivery tree batch parser and commitTreeSha reject tampered, wrong-type, truncated and malformed records',()=>{
  const emptyTree=Buffer.alloc(0);
  const sha=createHash('sha1').update(`tree ${emptyTree.length}\0`).update(emptyTree).digest('hex');
  const valid=Buffer.from(`${sha} tree 0\n\n`);
  expect(parseTrees(valid,[sha])).toEqual([emptyTree]);
  for(const invalid of [
    Buffer.from(`${sha} missing\n`),
    Buffer.from(`${'0'.repeat(40)} tree 0\n\n`),
    Buffer.from(`${sha} blob 0\n\n`),
    Buffer.from(`${sha} tree 1\na\n`),
    Buffer.from(`${sha} tree 0\n`),
    Buffer.from(`${sha} tree 0\n\nextra`),
  ])expect(()=>parseTrees(invalid,[sha])).toThrow('DELIVERY_ARTIFACT_TAMPERED');

  expect(commitTreeSha(Buffer.from(`tree ${sha.toUpperCase()}\nauthor a\n`))).toBe(sha);
  const sha256='a'.repeat(64);
  expect(commitTreeSha(Buffer.from(`tree ${sha256}\n`))).toBe(sha256);
  for(const bad of [
    Buffer.from(''),
    Buffer.from(`tree ${sha}`),
    Buffer.from(`parent ${sha}\ntree ${sha}\n`),
    Buffer.from('tree xyz\n'),
  ])expect(()=>commitTreeSha(bad)).toThrow('DELIVERY_ARTIFACT_TAMPERED');
});
