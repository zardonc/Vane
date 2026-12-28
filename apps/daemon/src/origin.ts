/** Browser-safe validation shared by the UI, local CLI and stdio bridge. */
export function parseDaemonOrigin(value:string):string {
  try {
    const address=new URL(value);
    if(address.protocol!=='http:'||address.hostname!=='127.0.0.1'||address.username||address.password
      ||address.pathname!=='/'||address.search||address.hash)throw new Error();
    return address.origin;
  }catch{throw new Error('Loopback daemon required');}
}
