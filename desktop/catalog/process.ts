import {utilityProcess} from 'electron';
import path from 'node:path';
import type {Catalog,CatalogStatus} from './types';

/** Small utility-process seam permits lifecycle tests without a second SQLite owner. */
export interface CatalogChild {
 postMessage(message:unknown):void;
 on(event:'message',listener:(message:any)=>void):unknown;
 on(event:'exit',listener:(code:number)=>void):unknown;
 on(event:'error',listener:(...details:any[])=>void):unknown;
 kill():boolean;
}
export interface CatalogProcessOptions {onError?:(error:Error)=>void;workerPath?:string;}
interface Response {id:number;ok:boolean;result?:unknown;error?:{message:string;code?:string};}
/** Child exit is terminal. The owner can reopen once through its normal refresh flow. */
export function createCatalogClient(child:CatalogChild,options:Pick<CatalogProcessOptions,'onError'>={}):Catalog {
 let sequence=0;
 let failure:Error|undefined;
 let closing=false;
 let closed=false;
 const pending=new Map<number,{resolve:(result:any)=>void;reject:(error:Error)=>void}>();
 const failed=(error:Error)=>{
  if(failure||closed)return;
  failure=error;
  for(const request of pending.values())request.reject(error);
  pending.clear();
  if(!closing)options.onError?.(error);
 };
 child.on('message',(message:Response)=>{
  if(!message||!Number.isSafeInteger(message.id))return;
  const request=pending.get(message.id);
  if(!request)return;
  pending.delete(message.id);
  if(message.ok)request.resolve(message.result);
  else request.reject(Object.assign(new Error(message.error?.message??'Catalog request failed.'),{code:message.error?.code}));
 });
 child.on('exit',code=>failed(new Error(`The catalog worker exited (${code}). Refresh the library to reopen its cache.`)));
 child.on('error',(...details)=>failed(details[0] instanceof Error?details[0]:new Error(`Catalog worker error: ${details.join(' ')}`)));
 const request=<T>(method:keyof Catalog,args:unknown[]):Promise<T>=>{
  if(failure)return Promise.reject(failure);
  if(closed||closing)return Promise.reject(new Error('Catalog is closed.'));
  const id=++sequence;
  return new Promise((resolve,reject)=>{
   pending.set(id,{resolve,reject});
   try{child.postMessage({id,method,args});}catch(error){failed(error instanceof Error?error:new Error(String(error)));}
  });
 };
 return {
  async configure(definitions){await request<void>('configure',[definitions]);},
  records:(...args)=>request('records',args),file:(...args)=>request('file',args),companions:(...args)=>request('companions',args),
  beginScan:(...args)=>request('beginScan',args),ingest:(...args)=>request('ingest',args),endScan:(...args)=>request('endScan',args),
  apply:(...args)=>request('apply',args),query:(...args)=>request('query',args),directories:(...args)=>request('directories',args),facets:(...args)=>request('facets',args),
  // A dead worker rejects status like every other call; synthesizing a plausible empty library here
  // hid the failure behind plausible counts. The coordinator shapes the one error status.
  status:(...args)=>request<CatalogStatus>('status',args),
  async close(){
   if(closed)return;
   if(failure){closed=true;child.kill();return;}
   const finished=request<void>('close',[]);closing=true;
   try{await finished;}finally{closed=true;child.kill();}
  },
 };
}
/** Database path is local app userData, never a photo-volume path or renderer argument. */
export function startCatalog(databasePath:string,options:CatalogProcessOptions={}):Catalog {
 const child=utilityProcess.fork(options.workerPath??path.join(__dirname,'catalog-worker.cjs'),[databasePath],{serviceName:'Photo Importer library catalog',stdio:'ignore'});
 return createCatalogClient(child,options);
}
