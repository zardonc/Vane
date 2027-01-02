import { expect, test } from 'vitest';
import { ResourceCoordinator } from '../src/resources/coordinator.js';

test('W03 FIFO Runner waiting is observable, canceled requests leave the queue and stale release cannot free a successor',async()=>{
  const resources=new ResourceCoordinator();
  const request=(ownerToken:string)=>({kind:'RunnerSlot' as const,key:'runner',ownerToken,deadline:Date.now()+5000});
  const first=await resources.acquire(request('one'));
  const abort=new AbortController();
  const canceled=resources.acquire({...request('two'),abort:abort.signal}).catch(error=>error);
  const third=resources.acquire(request('three'));
  expect(resources.snapshot()[0]?.waiting.map(item=>item.ownerToken)).toEqual(['two','three']);
  abort.abort();expect((await canceled).message).toBe('RESOURCE_CANCELED');
  expect(first.release('other')).toBe(false);expect(first.release('one')).toBe(true);
  const next=await third;expect(first.release('one')).toBe(true);
  expect(resources.snapshot()[0]?.active.map(item=>item.ownerToken)).toEqual(['three']);
  next.release('three');expect(resources.snapshot()).toEqual([]);
});

test('W03 target writers precede later readers; upgrades and nested model or child waits are forbidden',async()=>{
  const resources=new ResourceCoordinator(),base={kind:'TargetRWLock' as const,key:'pack',deadline:Date.now()+5000};
  const reader=await resources.acquire({...base,mode:'read',ownerToken:'reader'});
  await expect(resources.acquire({...base,mode:'write',ownerToken:'reader'})).rejects.toThrow('UPGRADE_FORBIDDEN');
  const order:string[]=[];
  const writer=resources.acquire({...base,mode:'write',ownerToken:'writer'}).then(permit=>{order.push('writer');return permit;});
  const second=resources.acquire({...base,mode:'read',ownerToken:'later'}).then(permit=>{order.push('reader');return permit;});
  expect(()=>resources.assertCanWait('reader','model')).toThrow('NESTED_WAIT');
  reader.release('reader');const write=await writer;expect(order).toEqual(['writer']);write.release('writer');(await second).release('later');
  const slot=await resources.acquire({kind:'RunnerSlot',key:'runner',ownerToken:'parent',deadline:Date.now()+5000});
  expect(()=>resources.assertCanWait('parent','children')).toThrow('NESTED_WAIT');slot.release('parent');
});

test('W03 all four resources expire/cancel without releasing a live holder; Verify may briefly take Git',async()=>{
  const resources=new ResourceCoordinator();
  for(const kind of ['RunnerSlot','GitCommonLock','VerifySemaphore','TargetRWLock'] as const){
    const base={kind,key:kind,deadline:Date.now()+5000};const held=await resources.acquire({...base,ownerToken:'holder'});
    await expect(resources.acquire({...base,ownerToken:'expired',deadline:Date.now()+5})).rejects.toThrow('RESOURCE_DEADLINE');
    expect(resources.snapshot().find(queue=>queue.kind===kind)?.active).toHaveLength(1);held.release('holder');
  }
  const verify=await resources.acquire({kind:'VerifySemaphore',key:'verify',ownerToken:'hook',deadline:Date.now()+5000});
  const git=await resources.acquire({kind:'GitCommonLock',key:'git',ownerToken:'hook',deadline:Date.now()+5000});
  await expect(resources.acquire({kind:'RunnerSlot',key:'runner',ownerToken:'hook',deadline:Date.now()+5000})).rejects.toThrow('NESTED_WAIT');
  git.release('hook');verify.release('hook');expect(resources.snapshot()).toEqual([]);
});
