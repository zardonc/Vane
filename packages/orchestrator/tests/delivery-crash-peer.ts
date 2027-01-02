import { fixture } from './delivery-fixture.js';
const selected=process.argv[2]!;
let root='';
const peer=await fixture({checkpoint:async(phase,delivery)=>{
  if(phase!==selected)return;
  process.send?.({root,delivery});await new Promise<void>(()=>{});
}});root=peer.root;await peer.stop();
await peer.delivery.freeze({workspaceId:'w',artifactId:'interrupted',identity:peer.identity,targetRef:'refs/heads/main',targetSha:peer.sha});
await peer.close();
