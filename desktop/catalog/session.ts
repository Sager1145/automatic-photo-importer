import type {Catalog,CatalogLibrary} from './types';

export interface CatalogSession {catalog:Catalog;/** Reopens only after failure, and only when explicitly called. */reopen():Promise<void>;}
/** Stable ownership facade: worker failure never starts a replacement by itself. */
export function createCatalogSession(open:(onError:(error:Error)=>void)=>Catalog,options:{onError?:(error:Error)=>void}={}):CatalogSession {
 let generation=0,failure:Error|undefined,closed=false,reopening:Promise<void>|undefined,closing:Promise<void>|undefined;
 const closedError=new Error('Catalog session is closed.'),definitions=new Map<string,CatalogLibrary>();
 const failed=(error:Error)=>{failure=error;options.onError?.(error);};
 const start=()=>{const owner=++generation;return open(error=>{if(!closed&&owner===generation)failed(error);});};
 let current=start();
 async function ready():Promise<Catalog>{
  if(closed)throw closedError;
  if(reopening)await reopening;
  if(closed)throw closedError;
  if(failure)throw failure;
  return current;
 }
 async function invoke<K extends keyof Catalog>(method:K,args:Parameters<Catalog[K]>):Promise<Awaited<ReturnType<Catalog[K]>>>{
  const client=await ready(),call=client[method] as (...params:Parameters<Catalog[K]>)=>ReturnType<Catalog[K]>;
  return await call(...args) as Awaited<ReturnType<Catalog[K]>>;
 }
 async function close():Promise<void>{
  if(closing)return closing;
  closed=true;generation++;
  closing=(async()=>{await reopening?.catch(()=>{});await current.close();})();
  return closing;
 }
 const catalog:Catalog={
  async configure(libraries){for(const library of libraries)definitions.set(library.libraryId,structuredClone(library));await invoke('configure',[libraries]);},
  records:(...args)=>invoke('records',args),file:(...args)=>invoke('file',args),companions:(...args)=>invoke('companions',args),
  beginScan:(...args)=>invoke('beginScan',args),ingest:(...args)=>invoke('ingest',args),endScan:(...args)=>invoke('endScan',args),
  apply:(...args)=>invoke('apply',args),query:(...args)=>invoke('query',args),directories:(...args)=>invoke('directories',args),facets:(...args)=>invoke('facets',args),
  // A failed session fails every call alike, status included: shaping an error status is the
  // coordinator's one job (it owns the binding and the dirty flag), not an RPC layer's.
  status:(...args)=>invoke('status',args),close,
 };
 function reopen():Promise<void>{
  if(closed)return Promise.reject(closedError);
  if(reopening)return reopening;
  if(!failure)return Promise.resolve();
  const previous=current;
  reopening=(async()=>{
   let replacement:Catalog|undefined;
   try{
    await previous.close();if(closed)throw closedError;
    failure=undefined;replacement=start();current=replacement;
    if(failure)throw failure;
    await replacement.configure([...definitions.values()]);
    if(closed)throw closedError;
    if(failure)throw failure;
   }catch(error){
    const reason=error instanceof Error?error:new Error(String(error));
    if(!closed&&failure!==reason)failed(reason);
    await replacement?.close().catch(()=>{});
    throw closed?closedError:failure??reason;
   }
  })().finally(()=>{reopening=undefined;});
  return reopening;
 }
 return {catalog,reopen};
}
