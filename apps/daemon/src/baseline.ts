import {execFileSync} from 'node:child_process';
export const UNVERSIONED_SOURCE = 'unversioned';
/** One bounded read-only Git resolver for context and mount evidence. */
export function readBaseline(cwd:string):string|null {
  try {
    const value=execFileSync('git',['--no-optional-locks','-C',cwd,'rev-parse','HEAD'],
      {windowsHide:true,timeout:2000,maxBuffer:1024,stdio:['ignore','pipe','ignore'],env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}}).toString().trim();
    return /^[a-f0-9]{40,64}$/.test(value)?value:null;
  }catch{return null;}
}
