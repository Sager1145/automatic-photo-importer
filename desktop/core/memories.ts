import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Listing, Metadata } from '../shared';
import type { ListingHint } from '../listing-estimate';
import { readCacheFile, serialized, writeCacheFile } from './user-caches';
import { beneath, unlinkEntry } from './paths';
import { mapPool } from './devices';

/** The app's small persisted memories of destination libraries and scanned cards, kept in the app's data
 * folder over the shared cache base (core/user-caches). One home for the three of them — placement of library
 * files, a card's scan, and listing sizes — since they are the same kind of fact (what was last seen, keyed by
 * identity, trusted only while the identity still matches) and were previously split across platform files
 * that contained no OS-specific code. */

// ---------------------------------------------------------------- placement memory

/** What the last folder check (or an import) knew about a destination library: which files sit where the folder
 * rules put them, each with the size, modification time (ns) and inode it had then. The next check skips reading
 * the metadata of a file whose key is unchanged. ctime is not part of the key: staging unlinks change it.
 * A missing, corrupt or differently scoped memory is empty, which only means a full check. The scope is routing-options.ts
 * rulesScope; the library's folders are in its id. The record's scope is also the one fact "this library was last filled under
 * these rules": a header with no files (an organization, or too many files to keep) still holds it. `rulesClaimed` marks a
 * record written by the guarded paths (a clean import, a check that found nothing misplaced, an organization): an older build wrote the scope
 * without those guards, so such a record's scope is not trusted (its entries still are). */
export interface PlacedFile {relative:string;size:number;mtimeNs:bigint;ino:bigint;}
export type Placement=Map<string,string>;
interface PlacementStored {version:1;scope:string;rulesClaimed?:true;dirs:string[];d:number[];n:string[];s:number[];m:string[];i:string[];}
const PLACEMENT_MAX_ENTRIES=400_000,PLACEMENT_MAX_BYTES=24*1024*1024;
const placementFile=(store:string,id:string)=>path.join(store,'placement-memory',`${id}.json.gz`);
export const placementKey=(size:number,mtimeNs:bigint,ino:bigint)=>`${size}:${mtimeNs.toString(36)}:${ino.toString(36)}`;
const hashOf=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32);
/** One memory per destination volume and library; the scope is stored inside and must match. */
export const placementId=(volumeId:string,root:string,videoRoot?:string)=>hashOf([volumeId,path.resolve(root),videoRoot?path.resolve(videoRoot):'']);

const readPlacement=(store:string,id:string)=>readCacheFile<PlacementStored>(placementFile(store,id),'placement',1,{maxBytes:PLACEMENT_MAX_BYTES,gzip:true});
// The header of each record, so asking which rules a library was filled under does not read and unzip the whole file again.
const headers=new Map<string,{scope?:string;claimed:boolean}>();
/** The folder rules the library of memory `id` was last filled under (the record's header); undefined when none is recorded or the record does not claim them. */
export async function placementScope(store:string,id:string):Promise<string|undefined> {
  const key=placementFile(store,id);let header=headers.get(key);
  if(!header){
    const stored=await readPlacement(store,id);
    header={...(typeof stored?.scope==='string'?{scope:stored.scope}:{}),claimed:stored?.rulesClaimed===true};
    // A write that finished while this read ran has already set the newer header.
    if(stored&&!headers.has(key))headers.set(key,header);else if(headers.has(key))header=headers.get(key)!;
  }
  return header.claimed?header.scope:undefined;
}
export async function loadPlacement(store:string,id:string,scope:string):Promise<Placement|undefined> {
  const stored=await readPlacement(store,id);
  if(!stored||stored.scope!==scope||!Array.isArray(stored.dirs)||![stored.d,stored.n,stored.s,stored.m,stored.i].every(column=>Array.isArray(column)&&column.length===stored.n.length)) return undefined;
  const memory:Placement=new Map();
  for(let index=0;index<stored.n.length;index++) {
    const dir=stored.dirs[stored.d[index]!],name=stored.n[index];
    if(typeof dir!=='string'||typeof name!=='string'||typeof stored.m[index]!=='string'||typeof stored.i[index]!=='string'||!Number.isSafeInteger(stored.s[index])) return undefined;
    memory.set(dir?`${dir}/${name}`:name,`${stored.s[index]}:${stored.m[index]}:${stored.i[index]}`);
  }
  return memory;
}
/** Forgets the library's record altogether (no rules are recorded for it afterwards). */
export const forgetPlacement=(store:string,id:string)=>serialized(placementFile(store,id),async()=>{headers.delete(placementFile(store,id));await unlinkEntry(placementFile(store,id)).catch(()=>{});});
// Writers of one file take turns, so an import and a check never overwrite each other's update.
function mutatePlacement(store:string,id:string,scope:string,change:(current:Placement)=>Placement,fresh=false):Promise<void> {
  const target=placementFile(store,id);
  return serialized(target,async()=>{
    let memory=change(fresh?new Map():await loadPlacement(store,id,scope)??new Map());
    // Too many to keep compact: keep only the header, so the rules stay recorded and the next check reads everything.
    if(memory.size>PLACEMENT_MAX_ENTRIES) memory=new Map();
    const dirs:string[]=[],index=new Map<string,number>(),stored:PlacementStored={version:1,scope,rulesClaimed:true,dirs,d:[],n:[],s:[],m:[],i:[]};
    for(const [relative,key] of memory) {
      const cut=relative.lastIndexOf('/'),dir=cut<0?'':relative.slice(0,cut);
      let at=index.get(dir);if(at===undefined) {at=dirs.length;dirs.push(dir);index.set(dir,at);}
      const [size,mtime,ino]=key.split(':');
      stored.d.push(at);stored.n.push(relative.slice(cut+1));stored.s.push(Number(size));stored.m.push(mtime!);stored.i.push(ino!);
    }
    headers.delete(target);
    await writeCacheFile(target,'placement',stored as unknown as Record<string,unknown>,{gzip:true});
    headers.set(target,{scope,claimed:true});
  });
}
const toPlacedMap=(files:Iterable<PlacedFile>):Placement=>new Map([...files].map(file=>[file.relative.split(path.sep).join('/'),placementKey(file.size,file.mtimeNs,file.ino)]));
/** A completed check: the files found in place are the whole memory. */
export const replacePlacement=(store:string,id:string,scope:string,files:Iterable<PlacedFile>)=>{const next=toPlacedMap(files);return mutatePlacement(store,id,scope,()=>next,true);};
/** An import or organization: its placed files join the memory. */
export const addPlacement=(store:string,id:string,scope:string,files:Iterable<PlacedFile>)=>{const added=toPlacedMap(files);return mutatePlacement(store,id,scope,current=>{for(const [relative,key] of added)current.set(relative,key);return current;});};
/** Whether `relative` is remembered with this exact size, mtime and inode. */
export const placedMatches=(memory:Placement|undefined,relative:string,size:number,mtimeNs:bigint,ino:bigint)=>memory?.get(relative.split(path.sep).join('/'))===placementKey(size,mtimeNs,ino);
/** Where an import's files actually are on destination `slot`, as outcomes report them: a file found where older rules
 * filed it (`routed`) is not where the rules put it, so it is not placed. */
export function placedOutcomes(outcomes:Iterable<readonly {destinationSlot:number;disposition:string;destination:string;size:number}[]>,slot:number):{destination:string;size:number}[] {
  return [...outcomes].flat().filter(item=>item.destinationSlot===slot&&item.disposition!=='routed');
}
/** Adds the entries of an import or organization that now exist as files of their planned size inside `roots`, using their stat after the job
 * published them (library-relative to `source`). Entries that are missing, changed in size or outside the roots are left out. */
export async function rememberEntries(store:string,id:string,scope:string,source:string,roots:string[],entries:{destination:string;size:number}[]):Promise<void> {
  const found:PlacedFile[]=[];
  await mapPool(entries,16,async entry=>{
    const relative=path.relative(source,entry.destination);
    if(!roots.some(root=>beneath(entry.destination,root))) return;
    const stat=await fs.lstat(entry.destination,{bigint:true}).catch(()=>undefined);
    if(stat?.isFile()&&stat.size===BigInt(entry.size)) found.push({relative,size:entry.size,mtimeNs:stat.mtimeNs,ino:stat.ino});
  });
  // Nothing new still records the scope the library was filled under.
  if(found.length||await placementScope(store,id)!==scope) await addPlacement(store,id,scope,found);
}

// ---------------------------------------------------------------- scan memory

/** What a scan learned about one card, kept across app restarts under its volume UUID.
 * Paths are relative to the card and stats omit the device number, which changes on
 * every mount. Nothing here is trusted as-is: folders are reused only when their entry
 * names still match, and EXIF results only when a file's inode, size and times match. */
interface ScanStored {
  /** 5: routing metadata carries the summary card's exposure numbers and shutter count (a number, with a note code). */
  version:5;volume:string;saved:string;backup:boolean;
  folders:[string,string[]][];
  files:[string,number][];
  routing:[string,string,Metadata][];
}
const SCAN_MAX_BYTES=64*1024*1024;
const scanFile=(store:string,volume:string)=>path.join(store,'scan-memory',createHash('sha256').update(volume).digest('hex').slice(0,32)+'.json');
const safeRelative=(relative:unknown):relative is string=>typeof relative==='string' && !path.isAbsolute(relative) && !relative.split(/[\\/]/).includes('..');

/** `routing`: the routing results for files under `mount` (routingEntriesUnder). */
export async function saveScanMemory(store:string,volume:string,mount:string,listing:Listing,routing:[string,Metadata][]):Promise<void> {
  const prefix=mount+path.sep,stored:ScanStored={
    version:5,volume,saved:new Date().toISOString(),backup:listing.backup,
    // A folder's identity holds the mount's device number: after a remount it is checked by its names.
    folders:listing.folders.map(({relative,names})=>[relative,names]),
    files:listing.files.map(file=>[file.relative,file.size]),
    routing:routing.filter(([key])=>key.startsWith(prefix)).flatMap(([key,metadata])=>{
      const [file,stat]=key.split('\0'),parts=stat?.split(':');
      return file&&parts?.length===5?[[path.relative(mount,file),parts.slice(1).join(':'),metadata] as [string,string,Metadata]]:[];
    }),
  };
  await writeCacheFile(scanFile(store,volume),'scan',stored as unknown as Record<string,unknown>);
}

/** The remembered listing (its folders without an identity, so each is checked by its names) and EXIF results rebased
 * onto the card's current mount, or undefined when nothing usable is remembered. */
export async function loadScanMemory(store:string,volume:string,mount:string):Promise<{listing:Listing;routing:[string,Metadata][]}|undefined> {
  try {
    const stored=await readCacheFile<ScanStored>(scanFile(store,volume),'scan',5,{maxBytes:SCAN_MAX_BYTES});
    if(!stored || stored.volume!==volume || !Array.isArray(stored.folders) || !Array.isArray(stored.files) || !Array.isArray(stored.routing)) return undefined;
    const dev=(await fs.lstat(mount,{bigint:true})).dev;
    const listing:Listing={
      backup:!!stored.backup,
      folders:stored.folders.filter(([relative,names])=>safeRelative(relative)&&Array.isArray(names)&&names.every(name=>typeof name==='string')).map(([relative,names])=>({relative,names})),
      files:stored.files.filter(([relative,size])=>safeRelative(relative)&&relative!==''&&Number.isSafeInteger(size)&&size>=0).map(([relative,size])=>({relative,size})),
    };
    const routing=stored.routing.filter(([relative,stat,metadata])=>safeRelative(relative)&&typeof stat==='string'&&/^\d+:\d+:\d+:\d+$/.test(stat)&&metadata&&typeof metadata==='object')
      .map(([relative,stat,metadata])=>[`${path.join(mount,relative)}\0${dev}:${stat}`,metadata] as [string,Metadata]);
    return {listing,routing};
  } catch { return undefined; }
}

/** Checksums of card files this app copied and verified, kept per card (volume UUID) with the
 * inode, size and times they were read under. A later plan uses one only while the card file
 * still has that exact identity, so an unchanged card is recognised without being read. */
const importedFile=(store:string,volume:string)=>scanFile(store,volume).replace(/\.json$/,'.imported.json');
type Imported=Record<string,{stat:string;sha256:string}>;
const withoutDevice=(identity:string)=>identity.split(':').slice(1).join(':');
async function readImported(store:string,volume:string):Promise<Imported> {
  const stored=await readCacheFile<{volume:string;files:Imported}>(importedFile(store,volume),'imported',1,{maxBytes:SCAN_MAX_BYTES});
  if(!stored||stored.volume!==volume||!stored.files||typeof stored.files!=='object') return {};
  return Object.fromEntries(Object.entries(stored.files as Imported).filter(([relative,value])=>safeRelative(relative)&&relative!==''&&typeof value?.stat==='string'&&/^-?\d+:\d+:\d+:\d+$/.test(value.stat)&&/^[a-f0-9]{64}$/.test(value?.sha256??'')));
}
export function rememberImported(store:string,volume:string,mount:string,verified:Record<string,{sha256:string;identity:string}>):Promise<void> {
  const target=importedFile(store,volume),prefix=mount+path.sep;
  return serialized(target,async()=>{
    const files=await readImported(store,volume);
    for(const [file,{sha256,identity}] of Object.entries(verified)) if(file.startsWith(prefix)&&/^[a-f0-9]{64}$/.test(sha256)) files[path.relative(mount,file)]={stat:withoutDevice(identity),sha256};
    await writeCacheFile(target,'imported',{volume,files});
  });
}
export async function loadImported(store:string,volume:string,mount:string):Promise<(file:string,identity:string)=>string|undefined> {
  const files=await readImported(store,volume),prefix=mount+path.sep;
  return (file,identity)=>{
    if(!file.startsWith(prefix)) return undefined;
    const known=files[path.relative(mount,file)];
    return known&&known.stat===withoutDevice(identity)?known.sha256:undefined;
  };
}

// ---------------------------------------------------------------- listing memory

/** The size of the last completed listing of each scope (source root plus selected folders), kept across
 * restarts only to estimate how far the next listing is. A wrong or missing entry just means a rougher estimate. */
interface ListingStored {version:1;scopes:Record<string,{files:number;bytes:number;at:string}>;}
const LISTING_MAX_SCOPES=200,LISTING_MAX_BYTES=1024*1024;
const listingFile=(store:string)=>path.join(store,'listing-memory.json');
export const listingScope=(root:string,folders:string[]|undefined,backup:boolean)=>createHash('sha256').update(JSON.stringify([path.resolve(root),[...(folders??[])].sort(),backup])).digest('hex').slice(0,32);
async function readListingScopes(store:string):Promise<ListingStored['scopes']> {
  const stored=await readCacheFile<ListingStored>(listingFile(store),'listing',1,{maxBytes:LISTING_MAX_BYTES});
  if(!stored||!stored.scopes||typeof stored.scopes!=='object') return {};
  return Object.fromEntries(Object.entries(stored.scopes).filter(([,value])=>Number.isSafeInteger(value?.files)&&value.files>0&&Number.isSafeInteger(value.bytes)&&value.bytes>=0&&typeof value.at==='string'));
}
export async function loadListingHint(store:string,root:string,folders:string[]|undefined,backup:boolean):Promise<ListingHint|undefined> {
  const known=(await readListingScopes(store))[listingScope(root,folders,backup)];
  return known?{files:known.files,bytes:known.bytes}:undefined;
}
export function rememberListing(store:string,root:string,folders:string[]|undefined,backup:boolean,files:number,bytes:number):Promise<void> {
  if(!(files>0)) return Promise.resolve();
  return serialized(listingFile(store),async()=>{
    const scopes=await readListingScopes(store);
    scopes[listingScope(root,folders,backup)]={files,bytes,at:new Date().toISOString()};
    const kept=Object.entries(scopes).sort((a,b)=>b[1].at.localeCompare(a[1].at)).slice(0,LISTING_MAX_SCOPES);
    await writeCacheFile(listingFile(store),'listing',{scopes:Object.fromEntries(kept)});
  });
}
