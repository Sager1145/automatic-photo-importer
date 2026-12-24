/** A second mount of a folder, on any system and without administrator rights: everything under `at` is answered from
 * `real`, as when one NAS folder is mounted twice, so deleting a file under `at` deletes the one under `real`. `at` exists
 * nowhere on disk. `see` changes what a stat reports there (a mount's own device number, file numbers it makes up). */
import type test from 'node:test';
import fsPatchable from 'node:fs/promises';
import type {BigIntStats,Stats} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';

export type See=Partial<Record<'dev'|'ino'|'mtimeNs'|'ctimeNs'|'birthtimeNs',(stat:BigIntStats)=>bigint>>;
type Call=(file:unknown,...rest:unknown[])=>Promise<unknown>;

export async function secondMount(t:test.TestContext,at:string,real:string,see:See={}):Promise<void> {
 const inside=(file:unknown):file is string=>typeof file==='string'&&(file===at||file.startsWith(at+path.sep)),mapped=(file:string)=>real+file.slice(at.length);
 const seen=(stat:Stats|BigIntStats)=>{
  if(typeof stat.dev!=='bigint')return stat;
  const found=stat as BigIntStats,changed=Object.assign(Object.create(Object.getPrototypeOf(found)) as BigIntStats,found);
  for(const [key,value] of Object.entries(see))Object.assign(changed,{[key]:value(found)});
  return changed;
 };
 const patchable=fsPatchable as unknown as Record<string,Call>;
 const wrap=(name:string,answer:(result:unknown)=>unknown=result=>result)=>{const plain=patchable[name]!.bind(fsPatchable);t.mock.method(patchable,name,async(file:unknown,...rest:unknown[])=>inside(file)?answer(await plain(mapped(file),...rest)):plain(file,...rest));};
 const opened=new WeakSet<object>();
 for(const name of ['lstat','stat'])wrap(name,result=>seen(result as BigIntStats));
 for(const name of ['readdir','unlink','rmdir','access','readFile'])wrap(name);
 wrap('realpath',result=>at+String(result).slice(real.length));
 wrap('open',result=>{opened.add(result as object);return result;});
 const probe=await fsPatchable.open(real,'r');await probe.close();
 const handle=Object.getPrototypeOf(probe) as {stat:(...args:unknown[])=>Promise<BigIntStats>},stat=handle.stat;
 handle.stat=async function(this:object,...args:unknown[]){const result=await stat.apply(this,args);return opened.has(this)?seen(result) as BigIntStats:result;};
 syncBuiltinESMExports();
 t.after(()=>{handle.stat=stat;t.mock.restoreAll();syncBuiltinESMExports();});
}
