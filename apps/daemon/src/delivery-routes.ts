import { z } from 'zod';
import type { DeliveryService } from '@vane/orchestrator';
import type { Credentials } from './auth.js';
import { body, json, type RouteHandler } from './http.js';
import { identitySchema } from './request-schemas.js';

const bound=z.object({identity:identitySchema,manifestSha256:z.string().regex(/^[a-f0-9]{64}$/)});
export function createDeliveryRoutes(delivery:DeliveryService,credentials:Credentials,notify:()=>void):RouteHandler{
  return async({request,response,url,method,principal})=>{
    const match=/^\/api\/workspaces\/([a-zA-Z0-9_-]+)\/(freeze|verify|approve|cleanup|recycle)$/.exec(url.pathname);if(!match)return false;
    credentials.managementOnly(principal);if(method!=='POST')throw new Error('METHOD_NOT_ALLOWED');
    const workspaceId=match[1]!,input=await body(request);let result;
    switch(match[2]){
      case 'freeze':result=await delivery.freeze({...z.object({identity:identitySchema,artifactId:z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),targetRef:z.string(),targetSha:z.string()}).strict().parse(input),workspaceId});break;
      case 'verify':result=await delivery.verify({...bound.extend({command:z.string().min(1).max(4096),args:z.array(z.string().max(16000)).max(128)}).strict().parse(input),workspaceId});break;
      case 'approve':result=await delivery.approve({...bound.extend({approvalRequestId:z.string().min(1).max(128).refine(value=>!!value.trim()),note:z.string().min(1).max(4000)}).strict().parse(input),workspaceId});break;
      case 'cleanup':z.object({}).strict().parse(input);result=await delivery.markCleanup(workspaceId);break;
      case 'recycle':result=await delivery.recycle({...bound.extend({authorization:z.literal('recycle_verified_workspace')}).strict().parse(input),workspaceId});break;
    }
    notify();json(response,200,result);return true;
  };
}
