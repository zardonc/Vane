const start='<!-- vane:start -->',end='<!-- vane:end -->';
function region(source:string):{first:number;last:number}|null {
  const starts=source.split(start).length-1,ends=source.split(end).length-1,first=source.indexOf(start),last=source.indexOf(end);
  if(starts>1||ends>1||starts!==ends||(starts===1&&last<first))throw new Error('MANAGED_BLOCK_CONFLICT');
  return starts===1?{first,last}:null;
}
export function managedInstructionsPayload(source:string):string {
  const block=region(source);if(!block)throw new Error('MANAGED_BLOCK_REQUIRED');
  return source.slice(block.first+start.length,block.last).replace(/^\r?\n/,'').replace(/\r?\n$/,'');
}
export function synchronizeManagedInstructions(before:string,instructions:string):string {
  if(instructions.includes('<!-- vane:'))throw new Error('INVALID_MANAGED_INSTRUCTIONS');
  const current=region(before),newline=before.includes('\r\n')?'\r\n':'\n';
  const block=[start,instructions.replaceAll('\r\n','\n').split('\n').join(newline),end].join(newline);
  return current?before.slice(0,current.first)+block+before.slice(current.last+end.length)
    :before+(before&&!before.endsWith('\n')?newline:'')+block+newline;
}
