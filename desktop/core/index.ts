import * as nodeFs from 'node:fs/promises';
import { isListedPath, sourceAware } from '../platform/source-fs';
import path from 'node:path';
import { availableParallelism } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import type { ConflictNaming, DuplicateExif, DuplicateFile, ExecutionIssue, Inventory, InventoryFile, Listing, Metadata, NoMetadataFile, NoMetadataHandling, NoMetadataReason, NoMetadataSummary, PlanEntry, ProblemFile, Progress, TransferPlan, UnknownDefault, UnknownFileRule } from '../shared';
import { UNKNOWN_FILES_FOLDER } from '../shared';
import { BROKEN_FOLDERS, OTHER_FOLDERS, distinctName, nameDate, otherFilesRoot } from './other-files';
import { noMetadataFolderName } from '../no-metadata';
import { listingEstimate, type ListingHint } from '../listing-estimate';
import { inventory, extension, stem, rules, type RuleDefaults } from './inventory';
import { FileIdentity } from './file-identity';
import { destinationIndex, flushIndex, full, provable, type DestinationIndex, type Digests } from './destination-index';
import {applyFileTimestamps} from '../platform/file-timestamps';
import { destinationParts } from './allocation';
export { otherFilesRoot } from './other-files';
import { CONFLICTS_FOLDER, DEFAULT_EDITED_FOLDER, dateFromFolders, datePath, portablePath } from '../folder-template';
import { beneath, within, linkRefused, directCapable, dirtyFolder, flushFolders, checkAbort, code, contained, digest, directory, identity, isAbort, makeParent, maybeLstat, pathKey, readdirIfPresent, regularHandle, rootUnchanged, sameBirth, sameFileIgnoringCtime, sameStat, statKey, syncDirectory, syncParents, syncFile , unlinkEntry } from './paths';
export { inventory } from './inventory';
import { mapPool, streams, CHECK_CONCURRENCY } from './devices';
import { hasher } from './hasher';
import { APP_FOLDERS, confirmCandidates, duplicateMember, type PlanDuplicates } from './duplicates';
import { beginOrganization, importRecoveryAvailable, RECOVERY_FOLDER, LEGACY_RECOVERY_FOLDER, APP_DATA_FOLDER, type OrganizationEntry } from './recovery';
import { AppleDoubleCleaner, type AppleDoubleReport } from './appledouble';
import { ownRecordWrite } from './own-entries';
export type { AppleDoubleReport } from './appledouble';
import {recordPartial,recordCreation,releaseCreations,findPartial,findPublication,publicationNamed,unboundDirect,directReceiptExists,openPartial,clearPartialRecord,stagingFolder,type DirectFields,type OwnedPartial,type RecoveryIndex} from './import-recovery';
import {constants} from 'node:fs';
import {MessageError,toMessage} from '../messages';
import {expectedFolder as folder,evaluateRoutes,isEditedFile,placementExemption,type FolderRules} from './folder-rules';
export {pairLivePhotos} from './folder-rules';
export type {FolderRules} from './folder-rules';
import type {PlacedFile} from './memories';
import { log, logDeletion } from '../logger';
export { placedByEarlierJournals, beginDuplicateRemoval, configureOrganizationRecovery, getOrganizationRecovery, listedOnce, resumeOrganization, finalizeOrganization, undoOrganization, deleteOrganizationRecovery, measureOrganizationRecovery, RECOVERY_FOLDER, setMoveObserver } from './recovery';
import { refuseOldRecords } from './old-records';
// Listed sources (a USB camera) read through the same calls as a card; see source-fs.
const fs=sourceAware(nodeFs);
export { findOldRecords, acknowledgeOldRecords, refuseOldRecords, onOldRecordsFound } from './old-records';
export { driveName } from '../paths';
export type { OrganizationRecovery, ReorganizationResult, OrganizationFinalization, OrganizationProgress, OrganizationUndo } from './recovery';

/** Files examined at once while planning; ExifTool itself caps its processes. */
const PLAN_CONCURRENCY=Math.max(2,Math.min(8,availableParallelism()));
/** Whole files hashed or copied at once by one job; each device's own limit (devices.ts) still
 * applies, so a spinning disk serves them one at a time. */
const STREAM_CONCURRENCY=4;
/** Direct families in flight: more than the device's stream slots (devices.ts), because a family that is reading back, setting dates or flushing holds no slot, so these steps overlap other files' streaming. */
const DIRECT_WORKERS=8;
/** How the source is listed. */
interface ListingOptions {
  sourceFolders?:string[];/** What an earlier listing of this scope found, to estimate how far a listing is. */listingHint?:ListingHint;
  /** Called when the listing ends with the files and bytes it found. */onListed?:(files:number,bytes:number)=>void;
  /** The last whole-source listing, reused while its folders are unchanged. */reuse?:Listing;
  /** A file whose name is taken at its destination by other content (ConflictNaming). Absent: folder. */conflictNaming?:ConflictNaming;
  /** Source files the user chose to skip: left out with their families, whatever skipErrors is. */exclude?:string[];
  /** "Clean up Mac system files" is off: list .DS_Store and "._" files as system files (a drive backup copies them; an organization never lists them). */keepMacFiles?:boolean;
}
/** What a copy (an import) adds: which source files it takes and what it already knows of them. */
interface Copy extends ListingOptions {
  unknownRules:Record<string,UnknownFileRule>;unknownDefault?:UnknownDefault;
  /** SHA-256 remembered for a source whose identity (dev:ino:size:mtimeNs:ctimeNs) is unchanged since it was copied. */sourceDigest?:(file:string,identity:string)=>string|undefined;
  /** A file that cannot be checked, read or allocated is left out of the plan and listed in `failures` instead of failing the whole plan. */skipErrors?:boolean;
  /** Fill-first copy mode across two destinations: given the first one's plan, the sources it keeps (`fillFirst` in allocation.ts). The second is planned only for the rest. */fillFirst?:(first:TransferPlan)=>Set<string>;
}
/** Importing media into one or two libraries, filed by the folder rules. */
export interface ImportRequest extends FolderRules,Copy {
  backup:false;reorganize?:false;
  /** Duplicate detection stage 1: hash the files that share a name or EXIF identity right away and report them in `duplicates`. Nothing is ever removed because of it. */duplicates?:boolean;
  /** Quick match: a file whose planned name already holds a file of its size, with the same capture EXIF (sameCapture) and
   * identical first and last 64 KB (edgesAgree), is planned as already there (`quick`) without reading either in full. A file
   * without a capture time, of 128 KB or less, in a family not wholly matched this way, or picked as a spot check is
   * compared by SHA-256 as before. */quickMatch?:boolean;
  /** Share of quick matches read in full anyway (0 to 1). Default QUICK_SPOT_CHECK. */quickSpotCheck?:number;
  /** Whether the library may hold these files under other folders (the folder rules changed since it was filled). Absent: look. */lookElsewhere?:(roots:string[])=>boolean|Promise<boolean>;
  /** Largest same-size group (files) and bytes the lookup reads; beyond either the group is skipped. Defaults: 2000 files, 20 GB. */elsewhereLimits?:{candidates?:number;bytes?:number};
  /** Files & folders: every file of the source is imported, not only media. Media is filed by the folder rules; every
   * other file (unknown types, camera bookkeeping, Finder aliases) goes to the Unknown files folder of its date, never dropped. */everyFile?:boolean;
}
/** A copy of the source as it is laid out, straight under each destination root: no folder rules, no drive folder.
 * Tests and tools use it to lay out fixtures; the app never imports this way (Files & folders is `everyFile`). */
export interface LayoutRequest extends Copy {backup:true;}
/** Organizing a library in place (or a folder beneath it on the same filesystem) by its folder rules. Every file in it is
 * taken (inventory `everyFileIn`): camera photos and videos and edited exports are filed in the library, everything else
 * moves to the other-files folder beside it (other-files.ts), in a journal of its own. */
export interface OrganizeRequest extends FolderRules,ListingOptions {
  backup:false;reorganize:true;/** Move 0-byte files (and their families) into Broken files in the other-files folder. */collectProblems?:boolean;
}
export type PlanRequest=ImportRequest|LayoutRequest|OrganizeRequest;
/** The read-only check of an organized library (findMisplaced). */
export interface MisplacedRequest extends FolderRules,Pick<ListingOptions,'sourceFolders'|'listingHint'|'onListed'> {
  /** True for a file already known to be in place (same size, mtime and inode as when it was checked). Its metadata is not read and it is not counted, unless a changed file sits beside it. */
  inPlace?:(relative:string,size:number,mtimeNs:bigint,ino:bigint)=>boolean;
}
type Request=PlanRequest|(MisplacedRequest&{backup:false;reorganize:true;misplacedOnly:true});
/** Every request as planOnce reads it, field by field. */
type Options={backup:boolean;reorganize?:boolean;misplacedOnly?:boolean}&Partial<Omit<ImportRequest,'backup'|'reorganize'>&Omit<LayoutRequest,'backup'>&Omit<OrganizeRequest,'backup'|'reorganize'>&MisplacedRequest>;
interface ReviewedSource {captureTimeMs?:number;stat:import('node:fs').BigIntStats;source:string;destination:string;digest?:string;}
/** Resolves an entry's SHA-256: planned, streamed, or hashed on demand. */
type Resolve=(entry:PlanEntry,signal?:AbortSignal)=>Promise<string>;
// Only a plan produced for an explicit library review can authorize relocation.
// A renderer-provided or reconstructed TransferPlan cannot opt into moving files.
const reorganizationReviews=new WeakMap<TransferPlan,Map<string,ReviewedSource>>();
const reorganizationScopes=new WeakMap<TransferPlan,{source:string;sourceIdentity:string;root:string;rootIdentity:string;libraries:string[];/** The chosen source folders, absolute. */folders?:string[]}>();
function groups(entries:PlanEntry[]):PlanEntry[][] {
  return [...Map.groupBy(entries,entry=>entry.family).values()];
}
// Conflicts/<content id> retains original names and camera/media grouping; numbering instead
// names attempt n `<name> (n)` in place. Allocation metadata (the policy too) is serialized with
// the plan so review roundtrips and resumed imports allocate alike if another writer arrives after planning.
function target(entry:PlanEntry,attempt:number,family:PlanEntry[],ids?:Map<string,string>):string {
  const original=entry.allocation??{destination:entry.destination,folder:path.dirname(entry.destination)};
  if(!attempt)return original.destination;
  if(entry.allocation?.conflictNaming==='number')return path.join(path.dirname(original.destination),numbered(entry,attempt,family));
  return path.join(original.folder,CONFLICTS_FOLDER,ids!.get(original.folder)!+(attempt>1?'-'+attempt:''),path.relative(original.folder,original.destination));
}
/** The family's Conflicts folder name: a digest of its (name, SHA-256) pairs in codepoint order, the same on every system language. */
const familyId=(family:PlanEntry[],digests:Map<string,string>,compare:(a:string,b:string)=>number)=>createHash('sha256').update(JSON.stringify(family.map(member=>[path.basename(member.source),digests.get(member.id)!]).sort((a,b)=>compare(a[0]!,b[0]!)||compare(a[1]!,b[1]!)))).digest('hex').slice(0,16);
/** Libraries made before the id was locale-independent hold folders named by the process locale's order: such a folder that exists keeps its name, so nothing is renamed and earlier copies are found. */
async function conflictIds(family:PlanEntry[],digests:Map<string,string>,root:string):Promise<Map<string,string>> {
  const ids=new Map<string,string>(),id=familyId(family,digests,(a,b)=>a<b?-1:a>b?1:0),legacy=familyId(family,digests,(a,b)=>a.localeCompare(b));
  for(const entry of family) {
    const folder=(entry.allocation??{folder:path.dirname(entry.destination)}).folder;
    if(ids.has(folder))continue;
    let chosen=id;
    if(legacy!==id) {
      const old=path.join(folder,CONFLICTS_FOLDER,legacy);
      await contained(old,root);
      try { if((await fs.lstat(old)).isDirectory())chosen=legacy; } catch(error) { if(code(error)!=='ENOENT'&&code(error)!=='ENOTDIR')throw error; }
    }
    ids.set(folder,chosen);
  }
  return ids;
}
const NAME_BYTES=255;
const originalName=(entry:PlanEntry)=>path.basename(entry.allocation?.destination??entry.destination);
/** ` (n)` after the stem the family shares (its shortest name without the extension), or after a
 * member's own stem when it is not named after it: DSC_0001 (1).NEF.xmp, C0004 (1)M01.XML. The
 * members pair again when the library is read later (inventory's name patterns accept the ` (n)`),
 * except pattern-named ones whose stem had to be shortened: every member's stem is shortened alike
 * when a name would pass 255 bytes, and a shortened stem no longer fits those camera patterns. */
function numbered(entry:PlanEntry,n:number,family:PlanEntry[]):string {
  const suffix=` (${n})`,stemOf=(name:string)=>name.slice(0,name.length-path.extname(name).length);
  const shared=family.map(member=>stemOf(originalName(member))).sort((a,b)=>a.length-b.length||(a<b?-1:a>b?1:0))[0]!;
  const split=(name:string)=>{const at=name.toLowerCase().startsWith(shared.toLowerCase())?shared.length:stemOf(name).length;return [name.slice(0,at),name.slice(at)] as const;};
  const over=Math.max(0,...family.map(member=>Buffer.byteLength(originalName(member))+Buffer.byteLength(suffix)-NAME_BYTES));
  const [stem,rest]=split(originalName(entry)),characters=Array.from(stem);
  let cut=0;while(cut<over&&characters.length)cut+=Buffer.byteLength(characters.pop()!);
  return characters.join('')+suffix+rest;
}
/** The first 64 KB of a photo hold its header (capture time, camera, dimensions); a video's, its first frames or atoms. */
const HEAD_BYTES=64*1024;
/** SHA-256 of a file's first 64 KB: only a filter in front of the full SHA-256, which stays the proof. Undefined for a file
 * no larger than that (its full read costs the same) and for a USB camera's file (read only to copy or to prove). */
async function headDigest(file:string,size:number,signal?:AbortSignal):Promise<string|undefined> {
  if(size<=HEAD_BYTES||isListedPath(file))return undefined;
  checkAbort(signal);
  const handle=await regularHandle(file);
  try {
    const buffer=Buffer.alloc(HEAD_BYTES);let read=0;
    while(read<buffer.length) {const {bytesRead}=await handle.read(buffer,read,buffer.length-read,read);if(!bytesRead)break;read+=bytesRead;}
    return createHash('sha256').update(buffer.subarray(0,read)).digest('hex');
  } finally { await handle.close(); }
}
/** Whether a same-named, same-size pair can still be the same file by what is cheap to read: their first 64 KB. False only
 * when both were read and differ; the pair is then different without either being read in full. */
async function headsAgree(source:string,file:string,size:number,signal?:AbortSignal):Promise<boolean> {
  const [mine,theirs]=await Promise.all([headDigest(source,size,signal),headDigest(file,size,signal)]);
  return mine===undefined||theirs===undefined||mine===theirs;
}
/** The copy's check of a file planned without a checksum (no same-size file was there, or planning found its first 64 KB
 * different): a file now at its name is told apart by its first 64 KB before either is read in full. */
const headsDiffer=(signal?:AbortSignal)=>async(entry:PlanEntry,destination:string)=>!entry.digest&&!await headsAgree(entry.source,destination,entry.size,signal);
/** Quick match also reads a file's last 64 KB: a copy cut short or damaged at its end is told apart there. */
const TAIL_BYTES=64*1024;
/** Share of quick matches read in full anyway and compared by SHA-256 (ImportRequest.quickSpotCheck). One that turns out
 * different ends quick matching for the rest of that plan: every file it had quick-matched is then read in full. */
export const QUICK_SPOT_CHECK=1/50;
async function readAt(handle:Awaited<ReturnType<typeof regularHandle>>,length:number,position:number,signal?:AbortSignal):Promise<Buffer> {
  const buffer=Buffer.alloc(length);let read=0;
  while(read<length){checkAbort(signal);const {bytesRead}=await handle.read(buffer,read,length-read,position+read);if(!bytesRead)break;read+=bytesRead;}
  return buffer.subarray(0,read);
}
/** Quick match's byte check: whether two files of `size` bytes have identical first and last 64 KB. Undefined when it
 * cannot decide: a file no larger than both ends (its full read costs about the same) or a USB camera's file (read only
 * to copy or to prove). False also when either file no longer has `size` bytes. */
export async function edgesAgree(source:string,file:string,size:number,signal?:AbortSignal):Promise<boolean|undefined> {
  if(size<=HEAD_BYTES+TAIL_BYTES||isListedPath(source)||isListedPath(file))return undefined;
  const ends=async(name:string)=>{
    const handle=await regularHandle(name);
    try {
      if((await handle.stat({bigint:true})).size!==BigInt(size))return undefined;
      return Buffer.concat([await readAt(handle,HEAD_BYTES,0,signal),await readAt(handle,TAIL_BYTES,size-TAIL_BYTES,signal)]);
    } finally { await handle.close(); }
  };
  const [mine,theirs]=await Promise.all([ends(source),ends(file)]);
  return !!mine&&!!theirs&&mine.length===HEAD_BYTES+TAIL_BYTES&&mine.equals(theirs);
}
/** Quick match's EXIF check: both files carry a capture time, and every identity field either one has (capture time, camera,
 * serial, shutter count or image number, size in pixels, lens, exposure) is the same in the other. */
export function sameCapture(mine?:DuplicateExif,theirs?:DuplicateExif):boolean {
  if(!mine?.date||!theirs?.date)return false;
  for(const key of new Set([...Object.keys(mine),...Object.keys(theirs)]) as Set<keyof DuplicateExif>)if(mine[key]!==theirs[key])return false;
  return true;
}
const PAIR_CHUNK=1024*1024;
/** A same-named, same-size pair neither of whose checksums is known: each file is opened once, the first 64 KB of both are
 * compared, and only if they agree are both read on to the end, the bytes already read hashed first. A different pair is
 * then never read in full, and an identical one is read exactly once each, as a plain comparison would. Undefined: different. */
async function readPairOnce(source:string,file:string,signal?:AbortSignal,onSourceBytes?:(bytes:number)=>void):Promise<{source:string;destination:string;sourceStat:import('node:fs').BigIntStats;before:import('node:fs').BigIntStats;after:import('node:fs').BigIntStats}|undefined> {
  const input=await regularHandle(source);
  try {
    const output=await regularHandle(file);
    try {
      const before=await output.stat({bigint:true});
      const head=async(handle:Awaited<ReturnType<typeof regularHandle>>)=>{const buffer=Buffer.alloc(HEAD_BYTES);let read=0;while(read<buffer.length){checkAbort(signal);const {bytesRead}=await handle.read(buffer,read,buffer.length-read,read);if(!bytesRead)break;read+=bytesRead;}return buffer.subarray(0,read);};
      const [mine,theirs]=await Promise.all([head(input),head(output)]);
      onSourceBytes?.(mine.length);
      if(!mine.equals(theirs))return undefined;
      const rest=async(handle:Awaited<ReturnType<typeof regularHandle>>,first:Buffer,count?:(bytes:number)=>void)=>{
        const hash=hasher(),buffer=Buffer.allocUnsafe(PAIR_CHUNK);let position=first.length;
        try {
          await hash.update(first);
          for(;;){checkAbort(signal);const {bytesRead}=await handle.read(buffer,0,buffer.length,position);if(!bytesRead)break;await hash.update(buffer.subarray(0,bytesRead));position+=bytesRead;count?.(bytesRead);}
          return await hash.digest();
        } finally { hash.drop(); }
      };
      const [sourceDigest,destinationDigest]=await Promise.all([rest(input,mine,onSourceBytes),rest(output,theirs)]);
      return {source:sourceDigest,destination:destinationDigest,sourceStat:await input.stat({bigint:true}),before,after:await output.stat({bigint:true})};
    } finally { await output.close(); }
  } finally { await input.close(); }
}
/** null: nothing there. A different size is a different file without reading anything; so is one `differs` tells apart (its
 * first 64 KB). Otherwise SHA-256 values are compared (the destination via its index). */
async function existingMatches(file:string,size:number,expected:()=>Promise<string>,root:string,index:Digests,signal?:AbortSignal,differs?:()=>Promise<boolean>,quick?:()=>boolean):Promise<boolean|null> {
  await contained(file,root);
  let stat;
  try { stat=await fs.lstat(file,{bigint:true}); } catch(error) { if(code(error)==='ENOENT') return null; throw error; }
  if(!stat.isFile() || stat.size!==BigInt(size)) return false;
  if(quick?.()) {log('detailed','plan','destination-check',{destination:file,decision:'same',reason:'quick match: same name, size and capture EXIF, identical first and last 64 KB; not read in full'});return true;}
  if(differs&&await differs()) {log('detailed','plan','destination-check',{destination:file,decision:'different',reason:'same name and size, different first 64 KB: not read in full'});return false;}
  return await index.digestOf(file,signal)===await expected();
}
/** Where Keep both puts a file whose planned name already holds the same bytes (`existing`): the first name the plan's
 * conflict rule gives (Conflicts/<content id>/… or `<name> (n)`) that is not `existing` itself, as a family of its own. The
 * copy allocates on from there if that name is taken by other content. */
export async function keepBothDestination(entry:PlanEntry,sha256:string,root:string,existing:string):Promise<string> {
  const family=[entry],ids=entry.allocation?.conflictNaming==='number'?undefined:await conflictIds(family,new Map([[entry.id,sha256]]),root);
  for(let attempt=1;;attempt++){const destination=target(entry,attempt,family,ids);if(pathKey(destination)!==pathKey(existing))return destination;}
}
/** Per library root: whether its file system tells names apart by case alone (Linux ext4, ntfs3, case-sensitive APFS). */
const caseSensitiveRoots=new Map<string,boolean>();
/** Asked with an existing folder below the root (on the library's own volume), whose name is looked up with its case
 * swapped: nothing is listed. A folder without letters cannot answer, so the root is asked again later. */
async function caseSensitive(root:string,folder:string):Promise<boolean> {
  const known=caseSensitiveRoots.get(root);if(known!==undefined)return known;
  const name=path.basename(folder),swapped=[...name].map(letter=>letter===letter.toLowerCase()?letter.toUpperCase():letter.toLowerCase()).join('');
  if(!beneath(folder,root)||swapped===name)return false;
  const answer=await fs.lstat(path.join(path.dirname(folder),swapped)).then(()=>false,error=>{if(code(error)==='ENOENT')return true;throw error;});
  caseSensitiveRoots.set(root,answer);return answer;
}
/** On a case-sensitive file system, the file already in `file`'s folder whose name differs from it by case alone: macOS
 * and Windows read the two as one name, so a library that is to move between systems holds only one of them. */
async function caseVariant(file:string,root:string):Promise<string|undefined> {
  // A folder that is not there holds nothing to collide with.
  const folder=path.dirname(file);
  if(!await fs.lstat(folder).then(stat=>stat.isDirectory(),()=>false)||!await caseSensitive(root,folder))return undefined;
  const key=pathKey(path.basename(file)),name=(await readdirIfPresent(folder)).find(other=>other!==path.basename(file)&&pathKey(other)===key);
  return name===undefined?undefined:path.join(path.dirname(file),name);
}
/** `planned`: the copy of a reviewed plan, whose first choice is the destination planning gave each member. Files of one name from
 * several folders publish side by side; starting again from the name before conflicts, whichever family came first would take it. */
async function allocate(family:PlanEntry[],root:string,reservations:Map<string,PlanEntry>,recovery:RecoveryIndex,resolve:Resolve,index:Digests,signal?:AbortSignal,planned=false,differs?:(entry:PlanEntry,destination:string)=>Promise<boolean>,quick?:(entry:PlanEntry,destination:string)=>boolean):Promise<{entry:PlanEntry;destination:string;skip:boolean}[]> {
  for(let attempt=0;;attempt++) {
    checkAbort(signal);
    // Conflict folders are named by content, so only then is the whole family hashed.
    const digests=attempt&&family[0]!.allocation?.conflictNaming!=='number'?new Map<string,string>():undefined;
    if(digests) for(const member of family) digests.set(member.id,await resolve(member));
    const ids=digests&&await conflictIds(family,digests,root);
    const proposed=new Map<string,PlanEntry>(), allocation=[];
    let conflict=false;
    for(const entry of family) {
      const destination=planned&&!attempt?entry.destination:target(entry,attempt,family,ids), key=pathKey(destination), reserved=proposed.get(key)??reservations.get(key);
      const same=reserved===undefined?undefined:reserved.size===entry.size && await resolve(reserved)===await resolve(entry);
      if(same===false) {log('detailed','plan','destination-check',{source:entry.source,destination,decision:'conflict',reason:`another file in this plan is filed at ${destination} with different content`,attempt});conflict=true;break;}
      // A same-named file is the same one only if its size, then its first 64 KB, then its SHA-256 agree.
      let exists=await existingMatches(destination,entry.size,()=>resolve(entry),root,index,signal,differs&&(()=>differs(entry,destination)),quick&&(()=>quick(entry,destination)));
      // A name taken by case alone is that file's name: the same content is already there, other content is a conflict.
      const variant=exists===null?await caseVariant(destination,root):undefined;
      if(variant!==undefined)exists=await existingMatches(variant,entry.size,()=>resolve(entry),root,index,signal,differs&&(()=>differs(entry,variant)))===true?true:false;
      const resumable=exists===false&&await publicationNamed({source:entry.source,destination},root,recovery)&&await findPartial('publication',{...entry,destination,digest:await resolve(entry)},root,recovery,signal);
      log('detailed','plan','destination-check',()=>({source:entry.source,destination,attempt,decision:exists===true||same===true?'skip':exists===false&&!resumable?'conflict':'copy',reason:same===true?`same SHA-256 as another file of this plan filed at ${destination}`:exists===true?`skip: same SHA at path ${destination}`:exists===false?(resumable?'copy: an interrupted copy of this file there is resumed':`conflict: ${destination} holds a different file of the same size or an unrelated one`):'copy: no match at the destination',size:entry.size,sha256:entry.digest}));
      if(exists===false&&!resumable) {conflict=true;break;}
      if(!reserved) proposed.set(key,entry);
      allocation.push({entry,destination:exists===true&&variant!==undefined?variant:destination,skip:exists===true || same===true});
    }
    if(!conflict) { for(const [key,value] of proposed) reservations.set(key,value); return allocation; }
  }
}
/** What an import found already in the backup outside the folders the rules now choose: files (skipped there), and families copied whole because only some members were found. */
export interface Elsewhere {files:number;partialFamilies:number;/** Same-size groups not searched because they held too many candidates to read. */skipped:{size:number;candidates:number}[];}
/** A source file left out of a plan because of `error`; nothing was written for it. */
export interface PlanFailure {path:string;error:Error;}
/** `listing`: the record a later listing of this source reuses; only for a whole source (no sourceFolders). */
export async function plan(source:string,roots:string[],options:PlanRequest,metadata:(file:string)=>Promise<Metadata>,signal?:AbortSignal,onProgress?:PlanProgress):Promise<{inventory:Inventory;listing?:Listing;plans:TransferPlan[];failures:PlanFailure[];problems:ProblemFile[];duplicates?:PlanDuplicates;elsewhere?:Elsewhere;noMetadata?:NoMetadataSummary}> {
  return planOnce(source,roots,options,metadata,signal,onProgress);
}
/** Read-only check of an organized library: the files in `source` (relative to it) that are not
 * where the folder rules put them under `root` (and the video root of the video-root layout).
 * `source` is the library itself or a folder holding it. Nothing is read beyond names, sizes and metadata. */
export async function findMisplaced(source:string,root:string,options:MisplacedRequest,metadata:(file:string)=>Promise<Metadata>,signal?:AbortSignal,onProgress?:PlanProgress):Promise<{count:number;bytes:number;files:string[];placed:PlacedFile[];failures:number}> {
  const {plans:[found],placed=[],failures}=await planOnce(source,[root],{...options,backup:false,reorganize:true,misplacedOnly:true},metadata,signal,onProgress);
  const entries=found?destinationParts(found).flatMap(part=>part.entries):[];
  return {count:entries.length,bytes:entries.reduce((sum,entry)=>sum+entry.size,0),files:entries.map(entry=>path.relative(found!.source,entry.source)),placed,failures:failures.length};
}
/** Planning progress: `count` files of `detail.total` done. Every plan first checks each file
 * (metadata and identity, without reading contents); library organization then reads the files
 * that will move to checksum them. */
/** step 'listing': files found so far (total and share are estimates, see listing-estimate.ts); 'checking': metadata of every file; 'reading': files organization moves;
 * 'comparing': planned files compared with what each destination already holds (bytes: source data read to compare, of totalBytes: the size of the files with a same-size file at a destination; matched, matchedBytes: files found identical there, which are not copied);
 * 'locating': files to copy looked for elsewhere in the backup, by content (an import after the folder rules changed). */
export type PlanProgress=(count:number,file:string,detail?:{step:'listing'|'checking'|'reading'|'comparing'|'candidates'|'preparing'|'mirroring'|'index'|'locating';total:number;bytes:number;totalBytes:number;share?:number;matched?:number;matchedBytes?:number})=>void;
async function planOnce(source:string,roots:string[],request:Request,metadata:(file:string)=>Promise<Metadata>,signal?:AbortSignal,onProgress?:PlanProgress):Promise<{inventory:Inventory;listing?:Listing;plans:TransferPlan[];failures:PlanFailure[];problems:ProblemFile[];duplicates?:PlanDuplicates;placed?:PlacedFile[];elsewhere?:Elsewhere;noMetadata?:NoMetadataSummary}> {
  checkAbort(signal);
  // A layout copy keeps the source's own layout; every other plan files by the folder rules.
  const options:Options=request,folderRules=request.backup?undefined:request;
  if(!roots.length)throw new Error('Choose at least one destination.');
  if(options.reorganize&&roots.length!==1)throw new Error('Review one organization destination at a time.');
  const sourceRoot=await directory(source),sourceFolders=options.sourceFolders,custom=rules(options.reorganize?{}:options.unknownRules);
  // Library organization never adopts unknown files, whatever the import defaults are.
  const defaults:RuleDefaults=options.reorganize?{fallback:'skip',builtins:false}:{fallback:options.unknownDefault??'skip',builtins:true};
  const videoRoots=!options.backup&&options.layout==='video-root'?options.videoRoots:undefined;
  if(!options.backup&&options.layout==='video-root'&&videoRoots?.length!==roots.length)throw new MessageError('error.videoFolderMissing');
  const sourceIdentity=await identity(sourceRoot),excludedRoots:string[]=[],sameFiles=new FileIdentity();
  /** One folder reached by two paths: a path comparison does not see it. */
  const sameFolder=async(first:string,second:string)=>{
    const [a,b]=await Promise.all([maybeLstat(first),maybeLstat(second)]);
    return !!a&&!!b&&sameFiles.sameFolder({path:first,stat:a},{path:second,stat:b});
  };
  type Root={root:string;identity:string};
  const destinations:(Root&{videos?:Root})[]=[];
  // Each backup folder (and the video one beside it) is checked against the source alike.
  async function backupRoot(root:string):Promise<Root> {
    const destinationRoot=await directory(root);
    if(options.reorganize) {
      if((sourceRoot!==destinationRoot && !beneath(destinationRoot,sourceRoot)) || (await fs.lstat(sourceRoot,{bigint:true})).dev!==(await fs.lstat(destinationRoot,{bigint:true})).dev) throw new Error('Reorganization requires the same library or a base folder beneath it on the same filesystem.');
    } else if(sourceRoot===destinationRoot || beneath(sourceRoot,destinationRoot) || await sameFolder(sourceRoot,destinationRoot)) throw new MessageError('error.alreadyInBackup',{source:sourceRoot,root:destinationRoot});
    // A backup folder inside the chosen source, by whatever path, is left out of it, so the backup is never copied into itself.
    else excludedRoots.push(destinationRoot);
    return {root:destinationRoot,identity:await identity(destinationRoot)};
  }
  for(const [position,root] of roots.entries()){
    const photos=await backupRoot(root),videos=videoRoots?await backupRoot(videoRoots[position]!):undefined;
    if(videos&&(videos.root===photos.root||beneath(videos.root,photos.root)||beneath(photos.root,videos.root)))throw new MessageError('error.videoFolderNested');
    destinations.push({...photos,...(videos?{videos}:{})});
  }
  const allRoots=destinations.flatMap(item=>[item,...(item.videos?[item.videos]:[])]);
  // Each destination's other-files folder (other-files.ts): beside its photo folder, or inside it at the top of a drive.
  // It is made only when a file goes there, and never listed as part of the library or of a source holding it.
  const otherPaths=folderRules?await Promise.all(destinations.map(destination=>otherFilesRoot(destination.root))):[];
  for(const other of otherPaths) if(!options.reorganize||beneath(other,sourceRoot)) excludedRoots.push(other);
  const unknownMode:NoMetadataHandling=options.backup?'fileDate':options.noMetadata??'fileDate',unknownFolder=unknownMode==='folder'?noMetadataFolderName(options.noMetadataFolder,[options.editedFolder??DEFAULT_EDITED_FOLDER]):options.noMetadataFolder??UNKNOWN_FILES_FOLDER;
  if(folderRules) {folder({fields:{}},new Date(0),undefined,folderRules);folder({fields:{}},new Date(0),{video:true,format:'MOV'},folderRules);}
  // Everything in a library that is not a camera photo or video belongs in its other-files folder, so an organization takes
  // every file: non-media, camera bookkeeping and Finder aliases, and what earlier versions kept in the library (Problem files,
  // Unknown files, a Drive backups folder). Companions still travel with their originals.
  const everyFileIn=options.reorganize?allRoots.map(({root})=>root):options.everyFile?[sourceRoot]:undefined;
  const organizationOwned=(file:string)=>options.reorganize===true&&placementExemption(file,allRoots)!==undefined;
  // With skipErrors a failing file is left out and reported; otherwise it fails the plan.
  // An organization always skips: leaving a file where it is is safe, and one bad file must not stop the rest.
  const skipping=options.reorganize===true||options.skipErrors===true;
  // Otherwise the error names its file, so the user can skip that file by hand.
  const failures=new Map<string,Error>(),unreadable=new Set<string>(),skip=(file:string,error:unknown)=>{if(isAbort(error))throw error;if(['EACCES','EPERM','EIO'].includes(code(error)??''))unreadable.add(file);if(!skipping)throw error instanceof MessageError&&typeof error.params?.path==='string'?error:new MessageError('error.fileFailed',{path:file,error:toMessage(error)});failures.set(file,toError(error));};
  for(const file of options.exclude??[])failures.set(file,new MessageError('error.userSkipped'));
  // A file is copied or moved with its whole family (RAW, JPG, sidecars), so a failure leaves the family out.
  const skipFamilies=<T>(items:T[],file:(item:T)=>string,family:(item:T)=>string|undefined)=>{
    const failed=new Map<string,Error>();for(const item of items){const error=failures.get(file(item)),key=family(item);if(error&&key!==undefined&&!failed.has(key))failed.set(key,error);}
    for(const item of items){const key=family(item);if(key!==undefined&&failed.has(key)&&!failures.has(file(item)))failures.set(file(item),failed.get(key)!);}
  };
  const listingStart=performance.now();
  const {listing,...scan}=await inventory(sourceRoot,{...(skipping?{onError:skip}:{}),backup:options.backup,unknownRules:custom,unknownDefault:defaults.fallback,builtinRules:defaults.builtins,...(everyFileIn?{everyFileIn}:{}),folders:sourceFolders,reuse:options.reuse,keepMacFiles:!!options.keepMacFiles&&options.reorganize!==true,exclude:excludedRoots,onProgress:(found,bytes,top,latest)=>onProgress?.(found,latest??'',{step:'listing',bytes,...listingEstimate(options.listingHint,{files:found,bytes},top)})},signal);
  options.onListed?.(scan.files.length,scan.files.reduce((sum,file)=>sum+file.size,0));
  log('detailed','plan','inventory',()=>{const skipped:Record<string,number>={};for(const item of scan.skipped??[])skipped[item.reason]=(skipped[item.reason]??0)+1;return {source:sourceRoot,folders:listing?.folders.length,files:scan.files.length,media:scan.media,companions:scan.companions,unknown:scan.unknown,systemJunkSkipped:scan.system??0,emptyFiles:scan.empty??0,skipped,bytes:scan.bytes,reusedListing:!!options.reuse,elapsedMs:Math.round(performance.now()-listingStart),scanElapsedMs:scan.elapsedMs,sourceFolders,reorganize:!!options.reorganize,backup:!!options.backup};});
  let files=scan.files.filter(f=>f.included&&!organizationOwned(f.path));
  // 0-byte files and their families are never imported. An organization may collect them (below); every one is reported.
  const problems:ProblemFile[]=[],scanned=new Map(scan.files.map(file=>[file.path,file]));
  for(const item of scan.skipped??[]) if((item.reason==='empty'||item.reason==='emptyPrimary')&&!organizationOwned(item.path)) problems.push({path:item.path,relative:path.relative(sourceRoot,item.path),reason:item.reason,group:'empty',collected:false});
  // A camera over USB (a listed source, see source-fs) costs a request per file looked at, so the files the library may
  // already hold are settled first, from the listing alone: one is a possible duplicate when every destination holds a
  // file of its name and size. It is confirmed by content: its bytes streamed from the camera through the hasher (read
  // only, written nowhere), or a checksum remembered from an earlier import (main.ts), against the library file's. A
  // family (same folder and stem, with its companions) whose every member is confirmed everywhere is planned as already
  // there, at the library files found, and its metadata is never read. Every other file is planned as from a card; the
  // checksums taken here are reused, never read again.
  const knownHashes=new Map<string,string>(),alreadyThere:{entry:Omit<PlanEntry,'destination'|'allocation'>;at:string[]}[]=[];
  if(isListedPath(sourceRoot)&&!options.backup&&!options.reorganize&&files.length) {
    const began=performance.now(),byPath=new Map(files.map(file=>[file.path,file]));
    const familyOf=(file:InventoryFile)=>{let root=file;for(let hops=0;root.companionOf&&hops<16;hops++){const next=byPath.get(root.companionOf);if(!next)break;root=next;}return stem(root.path);};
    let listedLibrary=0;
    const libraries=await mapPool(destinations,1,destination=>sizesOf(destination,(count,file)=>onProgress?.(listedLibrary+count,file,{step:'locating',total:0,bytes:0,totalBytes:0})).then(sizes=>{for(const list of sizes.values())listedLibrary+=list.length;return sizes;}),signal);
    const named=(file:InventoryFile,index:number)=>(libraries[index]!.get(file.size)??[]).filter(found=>path.basename(found).toLowerCase()===path.basename(file.path).toLowerCase());
    const families=Map.groupBy(files,familyOf),possible=[...families.values()].filter(members=>members.every(file=>file.size>0&&destinations.every((_,index)=>named(file,index).length>0)));
    const members=possible.flat(),totalBytes=members.reduce((sum,file)=>sum+file.size,0),confirmed=new Map<string,string[]>(),identities=new Map<string,string>();
    const parts=destinations.flatMap(destination=>[destination,...(destination.videos?[destination.videos]:[])]),indexes=new Map<string,Promise<DestinationIndex>>();
    const libraryDigest=(file:string)=>{const part=parts.find(item=>beneath(file,item.root));if(!part)return Promise.resolve(undefined);let index=indexes.get(part.root);if(!index){index=destinationIndex(part.root,part.identity);indexes.set(part.root,index);}return index.then(found=>found.hinted.digestOf(file,signal));};
    let done=0,bytes=0;
    onProgress?.(0,'',{step:'locating',total:members.length,bytes:0,totalBytes});
    await mapPool(members,STREAM_CONCURRENCY,async file=>{
      try {
        await contained(file.path,sourceRoot);
        const stat=await fs.lstat(file.path,{bigint:true});
        if(!stat.isFile()||stat.size!==BigInt(file.size)) return;
        // The library side first (its checksums are usually indexed): a destination none of whose files can be read
        // cannot confirm anything, and the camera file is then not read here.
        const candidates=destinations.map((_,index)=>named(file,index)),library=await Promise.all(candidates.map(list=>Promise.all(list.map(found=>libraryDigest(found).catch(error=>{if(isAbort(error))throw error;return undefined;})))));
        if(library.some(list=>list.every(value=>value===undefined))) return;
        // A checksum this app verified for the file unchanged since (same camera, path, size and date) is not read again.
        const sha=options.sourceDigest?.(file.path,statKey(stat))??await digest(file.path,signal,count=>{bytes+=count;onProgress?.(done,file.relative,{step:'locating',total:members.length,bytes,totalBytes});});
        if(!sameStat(stat,await fs.lstat(file.path,{bigint:true}))) return;
        knownHashes.set(file.path,sha);identities.set(file.path,statKey(stat));
        const at=candidates.map((list,index)=>list.find((_,position)=>library[index]![position]===sha));
        if(at.every(found=>found!==undefined)) confirmed.set(file.path,at as string[]);
      } catch(error) { if(isAbort(error)) throw error; /* Planned as from a card, where a failure is reported as always. */ }
      finally { onProgress?.(++done,file.relative,{step:'locating',total:members.length,bytes,totalBytes}); }
    },signal);
    const settled=new Set<string>();
    for(const family of possible) {
      if(!family.every(file=>confirmed.has(file.path))) continue;
      for(const file of family) {
        settled.add(file.path);
        alreadyThere.push({at:confirmed.get(file.path)!,entry:{id:file.path,source:file.path,size:file.size,kind:file.kind,sourceIdentity:identities.get(file.path)!,skip:true,family:'listed:'+familyOf(file),digest:knownHashes.get(file.path)!}});
      }
    }
    files=files.filter(file=>!settled.has(file.path));
    log('detailed','plan','listed-known',{source:sourceRoot,files:byPath.size,possible:members.length,possibleBytes:totalBytes,readBytes:bytes,alreadyThere:settled.size,toPlan:files.length,elapsedMs:Math.round(performance.now()-began)});
  }
  let listedBytes=files.reduce((sum,file)=>sum+file.size,0),checkedBytes=0;
  const unreadableMeta=new Set<string>(), infos=new Map<string,Metadata>(), hashes=new Map<string,string>(), mtimes=new Map<string,Date>(), sourceStats=new Map<string,import('node:fs').BigIntStats>();
  // Copies hash the bytes they stream, so planning reads file contents only for
  // files library organization will move or when a same-size file already occupies a destination.
  // Metadata reads overlap (ExifTool runs several processes); issues keep file order.
  const issues:{path:string;message:string}[][]=files.map(()=>[]);let done=0;
  // A library check skips files remembered as in place. A changed file is checked with its family (same stem), so
  // the files that pair with it still see each other's metadata.
  const trusted=new Set<string>();let trustedFiles:InventoryFile[]=[];
  if(options.misplacedOnly&&options.inPlace) {
    await mapPool(files,CHECK_CONCURRENCY,async file=>{
          try {const stat=await fs.lstat(file.path,{bigint:true});if(stat.isFile()&&!stat.isSymbolicLink()&&stat.size===BigInt(file.size)&&options.inPlace!(file.relative,file.size,stat.mtimeNs,stat.ino))trusted.add(file.path);}
      catch(error) {if(isAbort(error))throw error;}
    },signal);
    // Only the changed file's family is read again with it: members sharing a folder and stem (RAW, JPG) and the sidecars that
    // belong to one of them wherever they live (NKSC_PARAM, CaptureOne/Settings), by the same companion links planning uses.
    const listed=new Map(files.map(file=>[file.path,file]));
    const familyOf=(file:InventoryFile)=>{let root=file;for(let hops=0;root.companionOf&&hops<16;hops++){const next=listed.get(root.companionOf);if(!next)break;root=next;}return stem(root.path);};
    const hot=new Set<string>();
    for(const file of files) if(!trusted.has(file.path)) hot.add(familyOf(file));
    for(const file of files) if(trusted.has(file.path)&&hot.has(familyOf(file))) trusted.delete(file.path);
  }
  // A file rewritten in place leaves its folder's identity and names unchanged, so a reused listing can hold a stale size.
  // A folder that came from the record is read again then (once): its files take their current sizes, and this plan goes on.
  // A file that became empty, or stopped being empty, keeps its old size: whether it is imported was decided by it, so it fails as changed.
  const reusedFolders=new Set(options.reuse?.folders.map(folder=>folder.relative)),reread=new Map<string,Promise<void>>();
  // Built at the first re-read: the listed files by folder, those this plan checks, and the record's entries.
  let byFolder:Map<string,InventoryFile[]>|undefined,checks:Set<InventoryFile>|undefined,kept:Map<string,Listing['files'][number]>|undefined;
  const readAgain=(folder:string)=>{
    let reading=reread.get(folder);
    if(!reading){
      reading=(async()=>{
        if(!byFolder){byFolder=Map.groupBy(scan.files,file=>path.dirname(file.path));checks=new Set(files);kept=new Map(listing?.files.map(file=>[file.relative,file]));}
        const names=new Set(await fs.readdir(folder));
        for(const file of byFolder.get(folder)??[]){
          // A file that cannot be looked at fails at its own turn.
          const stat=names.has(path.basename(file.path))?await fs.lstat(file.path).catch(()=>undefined):undefined;
          if(!stat?.isFile()||stat.size===file.size||(stat.size>0)!==(file.size>0))continue;
          if(file.included){scan.bytes+=stat.size-file.size;if(checks!.has(file))listedBytes+=stat.size-file.size;}
          file.size=stat.size;const record=kept?.get(file.relative);if(record)record.size=stat.size;
        }
      })();
      reread.set(folder,reading);
    }
    return reading;
  };
  async function examine(file:InventoryFile,position:number):Promise<void> {
    await contained(file.path,sourceRoot);
    const originalStat=await fs.lstat(file.path,{bigint:true});
    if(originalStat.isFile() && !originalStat.isSymbolicLink() && originalStat.size!==BigInt(file.size) && reusedFolders.has(path.dirname(file.relative)==='.'?'':path.dirname(file.relative))) await readAgain(path.dirname(file.path));
    if(!originalStat.isFile() || originalStat.isSymbolicLink() || originalStat.size!==BigInt(file.size)) throw new MessageError('error.sourceChanged',{path:file.path});
    mtimes.set(file.path,originalStat.mtime);
    if(!options.backup && file.kind!=='Other' && !trusted.has(file.path)) {
      try {const info=await metadata(file.path);let complained=false;for(const message of new Set(Object.entries(info.fields).filter(([key,value])=>key.split(':').at(-1)==='Error'&&typeof value==='string'&&value.trim()).map(([,value])=>value as string))){issues[position]!.push({path:file.path,message});complained=true;}
      // A complaint alone is not unreadable (many files carry a harmless one); with no date, camera or origin as well, nothing could be read.
      if(complained&&!info.date&&!info.camera?.trim()&&!info.origin)unreadableMeta.add(file.path);infos.set(file.path,{camera:info.camera,origin:info.origin,date:info.date,edited:info.edited,contentId:info.contentId,make:info.make,fingerprint:info.fingerprint,fields:{}});} catch(error) {if(isAbort(error)) throw error;unreadableMeta.add(file.path);issues[position]!.push({path:file.path,message:error instanceof Error?error.message:String(error)});infos.set(file.path,{fields:{}});}
    }
    if(!sameStat(originalStat,await fs.lstat(file.path,{bigint:true}))) throw new MessageError('error.sourceChanged',{path:file.path});
    sourceStats.set(file.path,originalStat);
    checkedBytes+=file.size;onProgress?.(++done,file.relative,{step:'checking',total:files.length,bytes:checkedBytes,totalBytes:listedBytes});
  }
  await mapPool(files,CHECK_CONCURRENCY,async(file,position)=>{
    try { if(!failures.has(file.path)) await examine(file,position); } catch(error) { skip(file.path,error); }
  },signal);
  for(const found of issues) if(found.length) (scan.issues??=[]).push(...found);
  if(trusted.size) {trustedFiles=files.filter(file=>trusted.has(file.path));files=files.filter(file=>!trusted.has(file.path));}
  const routes=evaluateRoutes({sourceRoot,files,scanned:scan.files,metadata:infos,mtimes,unreadableMetadata:unreadableMeta,failed:new Set(failures.keys()),roots:allRoots.map(part=>({root:part.root,role:destinations.some(destination=>destination.videos===part)?'videos' as const:'photos' as const})),options,signal});
  const familyFor=new Map(routes.map(route=>[route.file.path,route.family]));
  skipFamilies(files,file=>file.path,file=>familyFor.get(file.path));
  for(const route of routes) {
    const original=scanned.get(route.file.path);
    if(original)original.companionOf=route.file.companionOf;
    if(route.reason==='emptyPrimary') {
      if(original){original.included=false;original.companionOf=undefined;}
      (scan.skipped??=[]).push({path:route.file.path,reason:'emptyPrimary'});
      problems.push({path:route.file.path,relative:route.file.relative,reason:'emptyPrimary',group:'empty',collected:false});
    }
  }
  scan.companions=scan.files.filter(file=>!!file.companionOf).length;
  files=routes.filter(route=>route.reason==='route'||route.reason==='keep').map(route=>route.file);
  // Duplicate detection, stage 1: files with the same name or EXIF identity are hashed now to confirm or
  // reject them. The hashes are reused below, so the plan never reads those files twice. Only recorded.
  const early=new Map<string,string>(knownHashes);let duplicates:PlanDuplicates|undefined;
  // Edited as routing classifies it (isEditedFile), so a record always matches how its file is filed.
  // Only an import's request asks for it; a request spread from import settings into an organization still does not run it.
  if(options.duplicates&&!options.backup&&!options.reorganize) {
    const items:DuplicateFile[]=files.filter(file=>duplicateMember(file)&&sourceStats.has(file.path)).map(file=>{
      const stat=sourceStats.get(file.path)!,info=infos.get(file.path),exif=info?.fingerprint;
      return {path:file.path,size:file.size,kind:file.kind,edited:file.kind!=='RAW'&&isEditedFile(file,info,options),...(exif&&Object.keys(exif).length?{exif}:{}),birth:Number(stat.birthtimeNs)/1e6,ctime:Number(stat.ctimeNs)/1e6};
    });
    try {
      await confirmCandidates(items,async item=>{
        // A hash remembered for this exact file (identity unchanged) is reused; planning reuses the result below.
        const stat=sourceStats.get(item.path)!,known=knownHashes.get(item.path)??options.sourceDigest?.(item.path,statKey(stat));
        if(known) return known;
        const sha=await digest(item.path,signal);
        if(!sameStat(sourceStats.get(item.path)!,await fs.lstat(item.path,{bigint:true}))) throw new MessageError('error.sourceChanged',{path:item.path});
        return sha;
      },{signal,onProgress:progress=>onProgress?.(progress.completed,progress.file,{step:'candidates',total:progress.total,bytes:0,totalBytes:0})});
    } catch(error) { if(isAbort(error)) throw error; }
    for(const item of items) if(item.sha256) early.set(item.path,item.sha256);
    duplicates={files:items};
  }
  const unknownFiles:NoMetadataFile[]=[],unknownCounts:Record<NoMetadataReason,number>={noDate:0,noCamera:0,unreadable:0};
  const prepared:{entry:Omit<PlanEntry,'destination'>;relative:string;root:'photos'|'videos'|'other';camera?:string}[]=[];
  for(const route of routes) {
    const {file}=route;
    if(route.noMetadataReason){unknownFiles.push({path:file.path,relative:file.relative,reason:route.noMetadataReason});unknownCounts[route.noMetadataReason]++;}
    if(route.reason!=='route'||route.relative===undefined)continue;
    prepared.push({relative:route.relative,root:route.root,camera:route.camera,entry:{captureTimeMs:route.captureTimeMs,id:file.path,source:file.path,size:file.size,kind:file.kind,sourceIdentity:statKey(sourceStats.get(file.path)!),skip:false,family:route.family}});
  }
  const collecting=options.reorganize===true&&options.collectProblems===true&&!options.misplacedOnly;
  /** Where a broken file goes in the other-files folder: Broken files/<why>/, then the date folders when its name or the dated
   * folders it sits in tell a day (its family's original decides), never the folders it came from. */
  const brokenRelative=(file:InventoryFile,primary:InventoryFile,group:keyof typeof BROKEN_FOLDERS)=>{
    const owner=allRoots.find(part=>beneath(primary.path,part.root)),parts=path.relative(owner?.root??sourceRoot,path.dirname(primary.path)).split(path.sep).filter(part=>part&&part!=='.');
    const date=folderRules?nameDate(path.basename(primary.path))??dateFromFolders(folderRules.template,parts):undefined;
    return portablePath(path.join(OTHER_FOLDERS.broken,BROKEN_FOLDERS[group],...(date&&folderRules?datePath(folderRules.template,date).split('/').filter(Boolean):[]),path.basename(file.path)),path.sep);
  };
  if(collecting) for(const item of problems) {
    const file=scanned.get(item.path)!;
    try {
      await contained(file.path,sourceRoot);
      const stat=await fs.lstat(file.path,{bigint:true});
      if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==BigInt(file.size)) throw new MessageError('error.sourceChanged',{path:file.path});
      sourceStats.set(file.path,stat);
      let primary=file;for(let original=primary.companionOf&&scanned.get(primary.companionOf);original&&original!==primary;original=primary.companionOf&&scanned.get(primary.companionOf))primary=original;
      prepared.push({relative:brokenRelative(file,primary,item.group),root:'other',entry:{id:file.path,source:file.path,size:file.size,kind:file.kind,sourceIdentity:statKey(stat),skip:false,family:'problem:'+primary.path}});
      item.collected=true;
    } catch(error) { skip(file.path,error); }
  }
  // Broken files filed flat (no date known) under one name: each but the first takes a name that says where it came from.
  const flatNames=new Map<string,string>();
  for(const item of prepared) if(item.entry.family.startsWith('problem:')) {
    const folder=path.dirname(item.relative);
    if(path.dirname(folder)!==OTHER_FOLDERS.broken) continue;
    const key=pathKey(item.relative),first=flatNames.get(key);
    if(first===undefined) flatNames.set(key,item.entry.source);
    else if(first!==item.entry.source) item.relative=path.join(folder,distinctName(path.basename(item.relative),path.relative(sourceRoot,item.entry.source)));
  }
  // The other-files folders: made once a file goes there (an organization's check only names them).
  // An organization moves files there by rename, journaled like every move. A journal's source holds both the files it moves
  // and its root, so the other-files folder's journal reads from the folder holding the library and it, limited to what this
  // organization reads (`folders`): nothing outside the library is moved or tidied.
  const otherRoots:(Root|undefined)[]=[];let otherSource:Root&{folders:string[]}|undefined;
  if(otherPaths.length&&prepared.some(item=>item.root==='other')) for(const other of otherPaths) {
    if(options.misplacedOnly) {otherRoots.push({root:other,identity:''});continue;}
    if(options.reorganize&&!within(other,sourceRoot)) {
      const base=await directory(path.dirname(other));
      if(!within(sourceRoot,base)||(await fs.lstat(base,{bigint:true})).dev!==(await fs.lstat(sourceRoot,{bigint:true})).dev) throw new Error('Reorganization requires the other-files folder on the same filesystem as the library.');
      otherSource={root:base,identity:await identity(base),folders:sourceFolders?.length?sourceFolders.map(folder=>path.join(sourceRoot,folder)):[sourceRoot]};
    }
    await fs.mkdir(other,{recursive:true});await syncParents(other,path.dirname(other));
    const root=await directory(other);
    if(options.reorganize) {
      if((await fs.lstat(root,{bigint:true})).dev!==(await fs.lstat(sourceRoot,{bigint:true})).dev) throw new Error('Reorganization requires the other-files folder on the same filesystem as the library.');
      otherRoots.push({root,identity:await identity(root)});
    }
    else otherRoots.push(await backupRoot(other));
  }
  if(options.reorganize) {
    // Files already where the rules put them need nothing: they are neither read nor planned.
    const library=destinations[0]!,rootOf=(item:{root:'photos'|'videos'|'other'})=>item.root==='videos'?library.videos!:item.root==='other'?otherRoots[0]!:library;
    for(let index=prepared.length-1;index>=0;index--) if(pathKey(path.join(rootOf(prepared[index]!).root,prepared[index]!.relative))===pathKey(prepared[index]!.entry.source)) prepared.splice(index,1);
    if(options.misplacedOnly) {
      const listed=(part:Root,kind:'photos'|'videos'|'other'):TransferPlan=>({source:sourceRoot,root:part.root,rootIdentity:part.identity,entries:prepared.filter(item=>item.root===kind).map(({entry,relative})=>({...entry,destination:path.join(part.root,relative)}))});
      const moving=new Set(prepared.map(item=>item.entry.source));
      const placed=[...trustedFiles,...files].flatMap(file=>{const stat=sourceStats.get(file.path);return stat&&!failures.has(file.path)&&!moving.has(file.path)?[{relative:file.relative,size:file.size,mtimeNs:stat.mtimeNs,ino:stat.ino}]:[];});
      return {inventory:scan,plans:[{...listed(library,'photos'),...(library.videos?{videos:listed(library.videos,'videos')}:{}),...(otherRoots[0]?{other:listed(otherRoots[0],'other')}:{})}],failures:[...failures].map(([path,error])=>({path,error})),problems:[],placed};
    }
    let hashed=0,hashedBytes=0;const movingBytes=prepared.reduce((sum,{entry})=>sum+entry.size,0);
    await mapPool(prepared,PLAN_CONCURRENCY,async({entry})=>{
      // Bytes count as they are read, so a long video moves the bar; the file count rises when it is done.
      const name=path.relative(sourceRoot,entry.source);
      try {
        hashes.set(entry.source,early.get(entry.source)??await digest(entry.source,signal,bytes=>{hashedBytes+=bytes;onProgress?.(hashed,name,{step:'reading',total:prepared.length,bytes:hashedBytes,totalBytes:movingBytes});}));
        if(!sameStat(sourceStats.get(entry.source)!,await fs.lstat(entry.source,{bigint:true}))) throw new MessageError('error.sourceChanged',{path:entry.source});
      } catch(error) { hashes.delete(entry.source); skip(entry.source,error); }
      onProgress?.(++hashed,name,{step:'reading',total:prepared.length,bytes:hashedBytes,totalBytes:movingBytes});
    },signal);
    // A file that could not be read is not moved: it stays where it is, outside the reviewed batch.
    skipFamilies(prepared,item=>item.entry.source,item=>item.entry.family);
    for(let index=prepared.length-1;index>=0;index--) if(failures.has(prepared[index]!.entry.source)) prepared.splice(index,1);
    for(const {entry} of prepared) entry.digest=hashes.get(entry.source)!;
  }
  const resolved=new Map<string,string>();let readToCompare=0,readToLocate=0;
  // Sources with a same-size file at some destination, counted once however many destinations hold one; each counts as read
  // in full once its digest is known, whether it was streamed or already hashed.
  const sizedSources=new Set<string>(),credited=new Set<string>();
  const credit=(entry:{source:string;size:number})=>{if(!lookingUp&&sizedSources.has(entry.source)&&!credited.has(entry.source)){credited.add(entry.source);readToCompare+=entry.size;}};
  const resolve:Resolve=async (entry,readSignal=signal)=>{
    if(entry.digest){credit(entry);return entry.digest;}
    let value=resolved.get(entry.source)??early.get(entry.source)??options.sourceDigest?.(entry.source,statKey(sourceStats.get(entry.source)!));
    if(value!==undefined){resolved.set(entry.source,value);credit(entry);}
    else {
      if(!lookingUp) credited.add(entry.source);
      // A same-size file at the destination: the source is read to compare; the bytes count as they stream.
      await contained(entry.source,sourceRoot);value=await digest(entry.source,readSignal,bytes=>{if(lookingUp)readToLocate+=bytes;else readToCompare+=bytes;comparing(path.relative(sourceRoot,entry.source));});
      if(!sameStat(sourceStats.get(entry.source)!,await fs.lstat(entry.source,{bigint:true}))) throw new MessageError('error.sourceChanged',{path:entry.source});
      resolved.set(entry.source,value);
    }
    return value;
  };
  // One plan per backup folder: the files routed to it, checked against what it already holds.
  // Each file is compared once per destination; the count runs across all of them.
  // bytes: source data read to compare with same-size files already there (how much is not known ahead).
  let comparingTotal=prepared.length*destinations.length;
  let compared=0,compareBytes=0,matched=0,matchedBytes=0;
  /** Pairs (source, destination) whose first 64 KB differ: allocation knows them different without a read. */
  const differentHeads=new Set<string>();
  // Quick match (ImportRequest.quickMatch): pairs taken as the same file without a full read, with their sizes; the spot
  // checks among them, read in full anyway; and whether one of those turned out different, which ends quick matching.
  const quickOn=options.quickMatch===true&&!options.backup&&!options.reorganize,spotShare=Math.min(1,Math.max(0,options.quickSpotCheck??QUICK_SPOT_CHECK));
  const quickSame=new Map<string,number>(),spotChecks=new Set<string>(),quickSources=new Set<string>();let quickBroken=false;
  const pairKey=(source:string,destination:string)=>`${source}\0${destination}`;
  const unquick=(key:string)=>{const size=quickSame.get(key);if(size!==undefined){quickSame.delete(key);matched--;matchedBytes-=size;}};
  /** The cheap evidence that a same-named, same-size pair is one file: the card file's capture EXIF, the same in the backup
   * file, and identical first and last 64 KB. False sends the pair to the SHA-256 comparison. */
  const quickMatches=async(entry:PlanEntry):Promise<boolean>=>{
    const mine=infos.get(entry.source)?.fingerprint;
    if(!mine?.date||await edgesAgree(entry.source,entry.destination,entry.size,signal)!==true)return false;
    const theirs=await metadata(entry.destination).catch(error=>{if(isAbort(error))throw error;return undefined;});
    if(!sameCapture(mine,theirs?.fingerprint))return false;
    if(!sameStat(sourceStats.get(entry.source)!,await fs.lstat(entry.source,{bigint:true}))) throw new MessageError('error.sourceChanged',{path:entry.source});
    return true;
  };
  let lastCompared=files.at(-1)?.relative??'';
  // While files are looked for elsewhere, the reads that settle them count under that step instead.
  let lookingUp=false;
  const comparing=(file:string)=>{if(lookingUp)return;if(file)lastCompared=file;onProgress?.(compared,file||lastCompared,{step:'comparing',total:comparingTotal,bytes:Math.min(readToCompare,compareBytes||readToCompare),totalBytes:compareBytes,matched,matchedBytes});}
  /** `elsewhere`: sources another destination took (fill-first), left out of this one's plan and its names. */
  async function rootPlan({root:destinationRoot,identity:rootIdentity}:Root,kind:'photos'|'videos'|'other',elsewhere?:Set<string>):Promise<TransferPlan> {
    const pending:PlanEntry[]=[],recovery:RecoveryIndex=new Map(),index=await destinationIndex(destinationRoot,rootIdentity,(read,total)=>onProgress?.(read,path.basename(destinationRoot),{step:'index',total,bytes:read,totalBytes:total}));
    const mine=prepared.reduce((count,item)=>count+(item.root===kind&&!elsewhere?.has(item.entry.source)?1:0),0);let made=0;
    onProgress?.(0,path.basename(destinationRoot),{step:'preparing',total:mine,bytes:0,totalBytes:0});
    for(const {entry,relative,root,camera} of prepared){
      if(root!==kind) continue;
      if(elsewhere?.has(entry.source)) {comparingTotal--;continue;}
      checkAbort(signal);
      const destination=path.join(destinationRoot,relative);
      await contained(destination,destinationRoot);
      pending.push({...entry,destination,allocation:{destination,folder:camera===undefined?path.dirname(destination):path.join(destinationRoot,camera),...(options.conflictNaming==='number'?{conflictNaming:'number' as const}:{})}});
      onProgress?.(++made,path.relative(sourceRoot,entry.source),{step:'preparing',total:mine,bytes:0,totalBytes:0});
    }
    // A same-size file at a destination is compared by content. Both sides are hashed here, several
    // files at once and outside the publication lock (so other jobs keep publishing meanwhile);
    // allocation below then reuses those digests unless a file changed in between.
    // This is where the comparison spends its time, so each file counts as compared here.
    // Which files have a same-size neighbour (and so are read) is known up front, so the step has a size to measure against.
    const looked=new Map<PlanEntry,import('node:fs').BigIntStats|undefined>();
    await mapPool(pending,STREAM_CONCURRENCY,async entry=>{
      checkAbort(signal);
      const existing=await fs.lstat(entry.destination,{bigint:true}).catch(()=>undefined);
      looked.set(entry,existing);
      if(existing?.isFile()&&existing.size===BigInt(entry.size)&&!sizedSources.has(entry.source)){sizedSources.add(entry.source);compareBytes+=entry.size;}
    });
    comparing('');
    await mapPool(pending,STREAM_CONCURRENCY,async entry=>{
      checkAbort(signal);
      try {
        // The first pass has looked at every pending destination already.
        const existing=looked.has(entry)?looked.get(entry):await fs.lstat(entry.destination,{bigint:true}).catch(()=>undefined);
        if(!existing?.isFile() || existing.size!==BigInt(entry.size)) return;
        // Same name and size, neither checksum known (the index, this session's reads, a checksum remembered for the card file):
        // both are opened once and read in full only if their first 64 KB agree. Only where that can save a read: a numbered
        // conflict copy needs no checksum, while a Conflicts folder is named by content, so a different file is read in full
        // anyway (and a file of 64 KB or less is its own first 64 KB). Known checksums are compared below without a read.
        const sourceKnown=entry.digest??resolved.get(entry.source)??early.get(entry.source)??options.sourceDigest?.(entry.source,statKey(sourceStats.get(entry.source)!));
        // Quick match first, where no checksum is known on either side: a match is done here unless picked as a spot check.
        const key=pairKey(entry.source,entry.destination);
        if(quickOn&&!quickBroken&&sourceKnown===undefined&&index.known(entry.destination,existing)===undefined&&await quickMatches(entry)) {
          if(Math.random()>=spotShare&&!quickBroken) {
            quickSame.set(key,entry.size);matched++;matchedBytes+=entry.size;
            if(sizedSources.has(entry.source)&&!quickSources.has(entry.source)){quickSources.add(entry.source);compareBytes-=entry.size;}
            return;
          }
          spotChecks.add(key);
        }
        if(entry.allocation?.conflictNaming==='number'&&entry.size>HEAD_BYTES&&sourceKnown===undefined&&!credited.has(entry.source)&&index.known(entry.destination,existing)===undefined&&!isListedPath(entry.source)) {
          await contained(entry.source,sourceRoot);credited.add(entry.source);
          let read=0;
          const pair=await readPairOnce(entry.source,entry.destination,signal,bytes=>{read+=bytes;readToCompare+=bytes;comparing(path.relative(sourceRoot,entry.source));});
          // Different: only the first 64 KB were read, so only those count; the bytes announced shrink to match.
          if(!pair){if(spotChecks.has(key))quickBroken=true;differentHeads.add(`${entry.source}\0${entry.destination}`);if(sizedSources.has(entry.source))compareBytes-=entry.size-read;comparing(path.relative(sourceRoot,entry.source));return;}
          if(!sameStat(sourceStats.get(entry.source)!,pair.sourceStat)||!sameStat(sourceStats.get(entry.source)!,await fs.lstat(entry.source,{bigint:true}))) throw new MessageError('error.sourceChanged',{path:entry.source});
          resolved.set(entry.source,pair.source);index.observe(entry.destination,pair.destination,pair.before,pair.after);
        }
        // If one side fails, stop the other read and wait for it, so nothing reads a card file after this settles.
        const local=new AbortController(),stopLocal=()=>local.abort();let first:{error:unknown}|undefined;
        if(signal?.aborted) local.abort(); else signal?.addEventListener('abort',stopLocal,{once:true});
        const fail=(error:unknown)=>{first??={error};local.abort();throw error;};
        try {
          await Promise.allSettled([resolve(entry,local.signal).catch(fail),index.hinted.digestOf(entry.destination,local.signal).catch(fail)]);
          if(first) throw first.error;
          if(await resolve(entry,local.signal)===await index.hinted.digestOf(entry.destination,local.signal)){matched++;matchedBytes+=entry.size;}
          else if(spotChecks.has(key)){quickBroken=true;log('normal','plan','quick-match-spot-check',{source:entry.source,destination:entry.destination,decision:'different',reason:'same name, size, capture EXIF and first and last 64 KB, but a different SHA-256: quick matching stops and every quick match for this backup folder is read in full'});}
        } finally { signal?.removeEventListener('abort',stopLocal); }
      }
      catch(error) { if(isAbort(error)) throw error; /* Allocation checks it again and reports it where it always has. */ }
      finally { if(!signal?.aborted) {compared++;comparing(path.relative(sourceRoot,entry.source));} }
    });
    // A failed spot check: no quick match of this plan is trusted, and allocation reads each in full. A family is skipped by
    // quick match only whole; a member found another way (or still to copy) has its quick-matched members read in full too.
    if(quickBroken)for(const key of [...quickSame.keys()])unquick(key);
    for(const family of groups(pending))if(family.some(entry=>quickSame.has(pairKey(entry.source,entry.destination)))&&!family.every(entry=>quickSame.has(pairKey(entry.source,entry.destination))))for(const entry of family)unquick(pairKey(entry.source,entry.destination));
    const quick=(entry:PlanEntry,destination:string)=>quickSame.has(pairKey(entry.source,destination));
    const reservations=new Map<string,PlanEntry>(),entries:PlanEntry[]=[],differs=async(entry:PlanEntry,destination:string)=>differentHeads.has(`${entry.source}\0${destination}`);
    for(const family of groups(pending)) {
      if(family.some(entry=>failures.has(entry.source))) continue;
      let allocation;
      // A family is planned whole or not at all; nothing has been written for it yet.
      try { allocation=await exclusive(()=>allocate(family,destinationRoot,reservations,recovery,resolve,index.hinted,signal,false,differs,quick),familyFolders(family),signal); }
      catch(error) { for(const entry of family) skip(entry.source,error); continue; }
      for(const allocated of allocation){const digest=allocated.entry.digest??resolved.get(allocated.entry.source),quickly=allocated.skip&&!digest&&quick(allocated.entry,allocated.destination);entries.push({...allocated.entry,destination:allocated.destination,skip:allocated.skip,...(digest?{digest}:{}),...(quickly?{quick:true as const}:{})});}
      comparing(path.relative(sourceRoot,family[0]!.source));
    }
    await flushIndex(index);
    await rootUnchanged(destinationRoot,rootIdentity);
    const journal=kind==='other'&&otherSource?otherSource:{root:sourceRoot,identity:sourceIdentity,folders:sourceFolders?.length?sourceFolders.map(folder=>path.join(sourceRoot,folder)):undefined};
    const transfer:TransferPlan={source:journal.root,root:destinationRoot,rootIdentity,entries};
    if(options.reorganize){
      await rootUnchanged(journal.root,journal.identity);
      reorganizationReviews.set(transfer,new Map(entries.map(entry=>[entry.id,{captureTimeMs:entry.captureTimeMs,stat:sourceStats.get(entry.source)!,source:entry.source,destination:entry.destination,digest:entry.digest}])));
      reorganizationScopes.set(transfer,{source:journal.root,sourceIdentity:journal.identity,root:destinationRoot,rootIdentity,libraries:[...allRoots.map(({root})=>root),...otherRoots.filter(Boolean).map(other=>other!.root)].filter(root=>root!==destinationRoot&&within(root,journal.root)),...(journal.folders?{folders:journal.folders}:{})});
    }
    return transfer;
  }
  // Identical bytes may already sit elsewhere in the library (folders of older rules, the other root).
  // Only imports look: never a backup or drive copy, an organization or its read-only check.
  const lookup=!options.backup&&!options.reorganize;
  /** The library's files by size (this session's listing is reused). `listed` counts files found while listing. */
  async function sizesOf(destination:Root&{videos?:Root},listed:(found:number,file:string)=>void):Promise<Map<number,string[]>> {
    const sizes=new Map<number,string[]>();let before=0;
    for(const part of [destination,...(destination.videos?[destination.videos]:[])]) {
      const index=await destinationIndex(part.root,part.identity),offset=before;
      index.listing??=(async()=>{
        const found=await inventory(part.root,{backup:true,excludeNames:APP_FOLDERS,onProgress:(count,_bytes,_top,latest)=>listed(offset+count,latest??'')},signal);
        // Conflict copies are never proof that a file is filed: they hold what the folder rules could not place.
        return found.files.filter(file=>{const name=path.basename(file.path);return file.size>0&&!name.startsWith('._')&&!name.startsWith('photo-importer-')&&!name.startsWith('.photo-importer-')&&!file.relative.split(path.sep).includes(CONFLICTS_FOLDER)&&file.relative.split(path.sep)[0]?.toLowerCase()!==unknownFolder.toLowerCase();}).map(file=>({path:file.path,size:file.size}));
      })();
      index.listing.catch(()=>{index.listing=undefined;});
      const files=await index.listing;before+=files.length;
      for(const file of files) {const bucket=sizes.get(file.size);if(bucket)bucket.push(file.path);else sizes.set(file.size,[file.path]);}
    }
    return sizes;
  }
  const PREFIX_BYTES=64*1024;
  /** SHA-256 of a file's first 64 KB: only a filter in front of the full SHA-256, which stays the proof. */
  async function prefixDigest(file:string,size:number):Promise<string> {
    const handle=await regularHandle(file);
    try {
      const buffer=Buffer.alloc(Math.min(size,PREFIX_BYTES));let read=0;
      while(read<buffer.length) {const {bytesRead}=await handle.read(buffer,read,buffer.length-read,read);if(!bytesRead)break;read+=bytesRead;}
      return createHash('sha256').update(buffer.subarray(0,read)).digest('hex');
    } finally { await handle.close(); }
  }
  /** Files to copy whose SHA-256 matches a file elsewhere in this destination move into the plan holding it, skipped there. A family moves only when every member is already there.
   * Per size, each candidate is read at most once: its first 64 KB, then in full only if that matches a file to copy. */
  async function findElsewhere(destination:Root&{videos?:Root},transfer:TransferPlan):Promise<number> {
    // Files for the other-files folder are looked for in the library too: an earlier version may have filed them there.
    const parts=destinationParts(transfer);
    const pending=parts.flatMap(part=>part.entries.filter(entry=>!entry.skip&&entry.size>0));
    if(!pending.length) return 0;
    if(options.lookElsewhere&&!await options.lookElsewhere(parts.map(part=>part.root))) {log('detailed','plan','locating',{destination:destination.root,decision:'skip',reason:'the lookup is not allowed for this destination (not a fresh, unchanged backup)',toCopy:pending.length});return 0;}
    const limits={candidates:options.elsewhereLimits?.candidates??2000,bytes:options.elsewhereLimits?.bytes??20e9};
    let looked=0;lookingUp=true;readToLocate=0;
    const locating=(file:string,count=looked,total=pending.length)=>onProgress?.(count,file,{step:'locating',total,bytes:readToLocate,totalBytes:0});
    const found=new Map<string,{path:string;part:TransferPlan;digest:string}>();
    try {
      locating('',0,0);
      const sizes=await sizesOf(destination,(count,file)=>locating(file,count,0)),indexes=new Map<TransferPlan,DestinationIndex>();
      for(const part of parts) indexes.set(part,await destinationIndex(part.root,part.rootIdentity));
      locating('');
      const prefixes=new Map<string,Promise<string|undefined>>(),fulls=new Map<string,Promise<string|undefined>>();
      const quiet=async<T>(work:()=>Promise<T>):Promise<T|undefined>=>{try { return await work(); } catch(error) { if(isAbort(error)) throw error; return undefined; }};
      // Each candidate's prefix and full digest are computed once and shared by every file of that size.
      const prefixOf=(file:string,size:number)=>{let value=prefixes.get(file);if(!value){value=quiet(()=>prefixDigest(file,size));prefixes.set(file,value);}return value;};
      const fullOf=(file:string,part:TransferPlan)=>{let value=fulls.get(file);if(!value){value=quiet(()=>indexes.get(part)!.hinted.digestOf(file,signal));fulls.set(file,value);}return value;};
      const buckets=Map.groupBy(pending,entry=>entry.size);
      for(const [size,entries] of buckets) {
        checkAbort(signal);
        const candidates=sizes.get(size)?.filter(file=>!entries.some(entry=>pathKey(file)===pathKey(entry.source)))??[];
        const done=(count:number)=>{if(!signal?.aborted){looked+=count;locating(path.relative(sourceRoot,entries[0]!.source));}};
        if(!candidates.length) {done(entries.length);continue;}
        if(candidates.length>limits.candidates||candidates.length*size>limits.bytes) {elsewhereSkipped.push({size,candidates:candidates.length});log('detailed','plan','locating',{destination:destination.root,decision:'skip-size',size,candidates:candidates.length,files:entries.length,reason:'too many same-size files to read'});done(entries.length);continue;}
        try {
          const partOf=(file:string)=>parts.find(item=>beneath(file,item.root));
          const candidatePrefix=new Map<string,string>();
          await mapPool(candidates,STREAM_CONCURRENCY,async file=>{const value=await prefixOf(file,size);if(value!==undefined)candidatePrefix.set(file,value);});
          const entryPrefix=new Map<string,string>();
          await mapPool(entries,STREAM_CONCURRENCY,async entry=>{
            await quiet(async()=>{await contained(entry.source,sourceRoot);entryPrefix.set(entry.id,await prefixDigest(entry.source,size));});
          });
          const wanted=new Set(entryPrefix.values()),matching=[...candidatePrefix].filter(([,value])=>wanted.has(value)).map(([file])=>file);
          // Full digests of only those candidates whose first 64 KB matches a file to copy: digest -> paths.
          const byDigest=new Map<string,string[]>();
          await mapPool(matching,STREAM_CONCURRENCY,async file=>{
            const part=partOf(file);if(!part)return;
            const value=await fullOf(file,part);if(value===undefined)return;
            const bucket=byDigest.get(value);if(bucket)bucket.push(file);else byDigest.set(value,[file]);
          });
          await mapPool(entries,STREAM_CONCURRENCY,async entry=>{
            checkAbort(signal);
            try {
              const mine=entryPrefix.get(entry.id);
              if(mine===undefined||!matching.some(file=>candidatePrefix.get(file)===mine)) return;
              const sha256=await resolve(entry),name=path.basename(entry.destination).toLowerCase();
              const paths=[...(byDigest.get(sha256)??[])].sort((x,y)=>Number(path.basename(y).toLowerCase()===name)-Number(path.basename(x).toLowerCase()===name));
              for(const candidate of paths) {
                try {
                  const part=partOf(candidate);
                  if(!part) continue;
                  await contained(candidate,part.root);
                  const stat=await fs.lstat(candidate,{bigint:true});
                  if(!stat.isFile()||stat.size!==BigInt(entry.size)) continue;
                  found.set(entry.id,{path:candidate,part,digest:sha256});log('detailed','plan','locating',{destination:destination.root,decision:'found',source:entry.source,wanted:entry.destination,at:candidate,sha256});break;
                } catch(error) { if(isAbort(error)) throw error; }
              }
            } catch(error) { if(isAbort(error)) throw error; /* The copy checks this file again and reports it where it always has. */ }
          });
        } finally { done(entries.length); }
      }
    } finally { lookingUp=false; }
    const families=Map.groupBy(parts.flatMap(part=>part.entries.map(entry=>({entry,part}))),({entry})=>entry.family);
    const moved=new Set<string>(),arrived=new Map<TransferPlan,PlanEntry[]>();let partial=0;
    for(const members of families.values()) {
      if(!members.some(({entry})=>found.has(entry.id))) continue;
      if(members.some(({entry})=>!entry.skip&&!found.has(entry.id))) {partial++;continue;}
      for(const {entry} of members) {
        const hit=found.get(entry.id);
        if(!hit) continue;
        moved.add(entry.id);
        const list=arrived.get(hit.part)??[];
        list.push({...entry,skip:true,destination:hit.path,allocation:{...entry.allocation,destination:hit.path,folder:path.dirname(hit.path)},digest:hit.digest,routed:entry.destination});
        arrived.set(hit.part,list);
      }
    }
    for(const part of parts) part.entries=[...part.entries.filter(entry=>!moved.has(entry.id)),...(arrived.get(part)??[])];
    // A file that stays keeps the checksum this lookup computed, so the plan never reads it twice.
    for(const part of parts) for(const entry of part.entries) if(!entry.digest) {const known=resolved.get(entry.source);if(known)entry.digest=known;}
    elsewhereFiles+=moved.size;
    log('detailed','plan','locating',{destination:destination.root,decision:'done',looked:pending.length,found:found.size,movedAsAlreadyThere:moved.size,partialFamilies:partial,readBytes:readToLocate});
    return partial;
  }
  let elsewhereFiles=0,partialFamilies=0,elsewhereSkipped:{size:number;candidates:number}[]=[];
  let plans:TransferPlan[]=[];comparing('');
  // A family that fails on a later destination was already reserved on earlier ones, where it could
  // send another family to a conflict folder; those destinations are planned again without it.
  for(let known=-1;known!==failures.size;) {
    known=failures.size;plans=[];elsewhereFiles=0;partialFamilies=0;elsewhereSkipped=[];comparingTotal=prepared.length*destinations.length;
    // Fill-first: the sources the first destination took.
    let first:Set<string>|undefined;
    for(const destination of destinations){
      const transfer=await rootPlan(destination,'photos',first);
      if(destination.videos) transfer.videos=await rootPlan(destination.videos,'videos',first);
      const other=otherRoots[destinations.indexOf(destination)];
      if(other) transfer.other=await rootPlan(other,'other',first);
      if(lookup) partialFamilies+=await findElsewhere(destination,transfer);
      // Camera files confirmed above, at the library files that hold them.
      for(const {entry,at} of alreadyThere) {const hit=at[destinations.indexOf(destination)]!,part=destination.videos&&transfer.videos&&beneath(hit,destination.videos.root)?transfer.videos:transfer;part.entries.push({...entry,destination:hit,allocation:{destination:hit,folder:path.dirname(hit)}});}
      if(options.fillFirst&&!first&&destinations.length===2) {
        const kept=options.fillFirst(transfer);first=kept;
        for(const part of destinationParts(transfer)) part.entries=part.entries.filter(entry=>kept.has(entry.source));
      }
      plans.push(transfer);
    }
    if(destinations.length<2) break;
  }
  // A source folder that is a folder of the backup, reached by another path, holds the backup's own files, not other copies of them.
  if(!options.reorganize&&!isListedPath(sourceRoot)) {
    const pairs=new Map<string,{from:string;to:string;root:string}>();
    for(const part of plans.flatMap(destinationParts)) for(const entry of part.entries) if(entry.skip) {const from=path.dirname(entry.source),to=path.dirname(entry.destination);pairs.set(`${from}\0${to}`,{from,to,root:part.root});}
    for(const {from,to,root} of pairs.values()) {checkAbort(signal);if(await sameFolder(from,to)) throw new MessageError('error.alreadyInBackup',{source:from,root});}
  }
  // A file that failed for one destination is left out of every destination, so each holds the same files.
  if(failures.size&&!options.reorganize)for(const transfer of plans.flatMap(destinationParts))transfer.entries=transfer.entries.filter(entry=>!failures.has(entry.source));
  for(const file of unreadable) if(!organizationOwned(file)&&!problems.some(item=>item.path===file)) problems.push({path:file,relative:path.relative(sourceRoot,file),reason:'unreadable',group:'unreadable',collected:false});
  // Problem files collected only if their move is in the plan; a family dropped by a failure stays in place.
  const planned=new Set(plans.flatMap(destinationParts).flatMap(item=>item.entries.map(entry=>entry.source)));
  for(const item of problems) item.collected=item.collected&&planned.has(item.path);
  log('detailed','plan','plan-done',()=>({source:sourceRoot,destinations:plans.length,files:plans.reduce((sum,item)=>sum+item.entries.length,0),toCopy:plans.reduce((sum,item)=>sum+item.entries.filter(entry=>!entry.skip).length,0),alreadyThere:plans.reduce((sum,item)=>sum+item.entries.filter(entry=>entry.skip).length,0),failedFiles:failures.size,problemFiles:problems.length,reorganize:!!options.reorganize}));
  const noMetadata:NoMetadataSummary|undefined=unknownFiles.length&&(unknownMode==='keep'||unknownMode==='folder')?{handling:unknownMode,folder:unknownFolder,count:unknownFiles.length,counts:unknownCounts,files:unknownFiles}:undefined;
  return {inventory:scan,...(listing?{listing}:{}),plans,failures:[...failures].map(([path,error])=>({path,error})),problems,...(noMetadata?{noMetadata}:{}),...(duplicates?{duplicates}:{}),...(lookup?{elsewhere:{files:elsewhereFiles,partialFamilies,skipped:elsewhereSkipped}}:{})};
}

// Destination checks, publication and staging-link cleanup share this lock:
// linking/unlinking a staging file changes the destination inode's ctime.
// Staging remains independent so jobs can read/copy concurrently.
// A hold names the paths it decides about (files, or folders for everything beneath them) and
// waits only for earlier holds that overlap them; a hold without paths (an organization)
// overlaps everything. Waiting only on earlier holds cannot deadlock.
// No overwrite ever depends on it: publication creates names with link or O_EXCL.
const holds=new Set<{keys?:string[];done:Promise<void>}>();
const overlaps=(a?:string[],b?:string[])=>!a||!b||a.some(left=>b.some(right=>left===right||left.startsWith(right+path.sep)||right.startsWith(left+path.sep)));
/** With `signal`, Stop ends the wait for the lock at once. */
async function exclusive<T>(work:()=>Promise<T>,paths?:string[],signal?:AbortSignal):Promise<T> {
  const keys=paths?.map(pathKey),earlier=[...holds].filter(hold=>overlaps(hold.keys,keys));
  const {promise:done,resolve:release}=Promise.withResolvers<void>();
  const hold={keys,done};holds.add(hold);
  try { await abortable(Promise.all(earlier.map(item=>item.done)),signal); return await work(); } finally { holds.delete(hold);release(); }
}
/** The paths a family's allocation can touch: its destinations, or, when one is already taken
 * and a conflict folder may be needed, the whole folder it is filed in. */
const familyFolders=(family:PlanEntry[])=>family.map(entry=>entry.allocation?.folder??path.dirname(entry.destination));
async function familyPaths(family:PlanEntry[]):Promise<string[]|undefined> {
  const taken=await Promise.all(family.map(entry=>fs.lstat(entry.destination).then(()=>true,()=>false)));
  return taken.includes(true)||new Set(family.map(entry=>pathKey(entry.destination))).size<family.length?undefined:family.map(entry=>entry.destination);
}
/** Thrown inside a hold on exact paths when allocation needs a conflict folder after all. */
const WIDEN=Symbol('widen');
interface Staged {streamDigest?:string;sourceStat?:import('node:fs').BigIntStats;verifiedStat?:import('node:fs').BigIntStats;file:string;dev:bigint;ino:bigint;birthtime:bigint;record?:OwnedPartial;recovery:RecoveryIndex;/** The records folder the staged copy is inside (it is removed only while still there), and the folder it is published into. */scope:string;target:string;}
const claimedStages=new Set<string>();
interface KeptStage {staged:Staged;/** The staged file as it was kept: it is taken again only while every stat field is unchanged. */stat:import('node:fs').BigIntStats;root:string;destination:string;}
/** What a paused import keeps for Continue in the same app session (ExecutionOptions.paused). `stages`: staged copies not yet
 * verified, by destination root and entry; a resumed run takes one only while it and its source are exactly as they were, and
 * reads it back and compares it before publishing it, as an uninterrupted run would. `checked`: files this job verified at their
 * destination (published or found there) with their whole stat then (birth time included); while it is unchanged they are not
 * read again. Kept staged copies stay claimed: no other copy resumes into them. Stop discards it all (discardPausedCopies). */
export class PausedCopies {
  readonly stages=new Map<string,KeptStage>();
  readonly checked=new Map<string,Checked>();
}
/** A file this job verified at its destination: its SHA-256, its whole stat then, and the source file it is a copy of with that file's identity. */
interface Checked {sha256:string;stat:string;source:string;sourceIdentity?:string;}
const keptKey=(root:string,entry:Pick<PlanEntry,'id'>)=>`${pathKey(root)}\0${entry.id}`;
/** Remove the staged copies a paused job kept (it was stopped, cleaned up or planned again) and forget what it had checked. */
export async function discardPausedCopies(paused:PausedCopies):Promise<void> {
  const items=[...paused.stages.values()];paused.stages.clear();paused.checked.clear();
  await removeKept(items);
}
/** Forget a paused job's kept copies without removing them, for Clean up to remove as the leftovers it measured. */
export function releasePausedCopies(paused:PausedCopies):void {
  for(const item of paused.stages.values())claimedStages.delete(item.staged.file);
  paused.stages.clear();paused.checked.clear();
}
async function removeKept(items:KeptStage[]):Promise<void> {
  if(!items.length) return;
  await exclusive(async()=>{
    await mapPool(items,16,item=>cleanStage(item.staged,item.root,false,line=>log('normal','exec','paused-stage-left',{line})));
    for(const folder of new Set(items.map(item=>path.dirname(item.staged.file))))await syncDirectory(folder).catch(()=>{});
  },[...new Set(items.flatMap(item=>[path.dirname(item.staged.file),item.staged.target]))]);
}
/** A file this job verified before it was paused, every stat field unchanged since: its digest without reading it again. */
const trusting=(digests:Digests,checked:Map<string,Checked>|undefined):Digests=>!checked?.size?digests:{digestOf:async(file,signal)=>{
  const known=checked.get(pathKey(file)),now=known&&await fs.lstat(file,{bigint:true}).catch(()=>undefined);
  return known&&now?.isFile()&&full(now)===known.stat?known.sha256:digests.digestOf(file,signal);
}};
/** A staged copy a paused run kept for this entry, still exactly the file it was and its source unchanged; otherwise it is removed. */
async function keptStage(carried:Map<string,KeptStage>,transfer:TransferPlan,entry:PlanEntry,note:(text:string,issue?:ExecutionIssue)=>void):Promise<Staged|undefined> {
  const key=keptKey(transfer.root,entry),item=carried.get(key);
  if(!item) return undefined;
  carried.delete(key);
  try {
    await contained(item.staged.file,item.staged.scope);await contained(entry.source,transfer.source);
    const now=await fs.lstat(item.staged.file,{bigint:true}),source=await fs.lstat(entry.source,{bigint:true});
    const same=pathKey(item.destination)===pathKey(entry.destination)&&now.isFile()&&now.size===BigInt(entry.size)&&sameStat(now,item.stat)&&now.birthtimeNs===item.stat.birthtimeNs
      &&!!item.staged.sourceStat&&sameStat(source,item.staged.sourceStat)&&(entry.sourceIdentity===undefined||statKey(source)===entry.sourceIdentity)&&(entry.digest===undefined||entry.digest===item.staged.streamDigest);
    log('detailed','exec','paused-stage',{source:entry.source,stage:item.staged.file,decision:same?'reuse':'remove',reason:same?'kept at Pause; it and its source are unchanged, verified before publishing':'it or its source changed since Pause'});
    if(same) return item.staged;
  } catch(error) { if(isAbort(error)) {carried.set(key,item);throw error;} log('detailed','exec','paused-stage',{source:entry.source,stage:item.staged.file,decision:'remove',error}); }
  await exclusive(()=>cleanStage(item.staged,transfer.root,true,note),[path.dirname(item.staged.file),item.staged.target]);
  return undefined;
}
interface StageTarget {entry:PlanEntry;transfer:TransferPlan;recovery:RecoveryIndex;onBytes:(bytes:number)=>void;}
interface OpenStage {target:StageTarget;staged:Staged;output:Awaited<ReturnType<typeof fs.open>>;initialSize:number;error?:unknown;}
/** Wait for `work`, or stop waiting (without stopping it) as soon as `signal` aborts. */
function abortable<T>(work:Promise<T>,signal?:AbortSignal):Promise<T> {
  checkAbort(signal);
  // Callers may pass any object with `aborted` (all checkAbort needs); only a real signal can be listened to.
  if(typeof signal?.addEventListener!=='function') return work;
  let stop!:()=>void;
  const stopped=new Promise<never>((_resolve,reject)=>{stop=()=>reject(new DOMException('Import stopped','AbortError'));signal.addEventListener('abort',stop,{once:true});});
  return Promise.race([work,stopped]).finally(()=>signal.removeEventListener('abort',stop));
}
const sourceChanged=(entry:PlanEntry)=>new MessageError('error.sourceChanged',{path:entry.source});
async function openStage(target:StageTarget,signal:AbortSignal|undefined):Promise<OpenStage> {
  const {entry,transfer,recovery}=target;
  checkAbort(signal); await rootUnchanged(transfer.root,transfer.rootIdentity); await contained(entry.source,transfer.source); await makeParent(entry.destination,transfer.root,transfer.rootIdentity);
  const candidate=await findPartial('stage',entry,transfer.root,recovery,signal);
  const recovered=candidate&&!claimedStages.has(candidate.file)?candidate:undefined;
  if(recovered)claimedStages.add(recovered.file);
  // Staged copies wait in the records folder's staging folder, on the destination's volume, then are linked or copied into place.
  const staging=await stagingFolder(transfer.root,path.dirname(entry.destination)).catch(error=>{if(recovered)claimedStages.delete(recovered.file);throw error;});
  const file=recovered?.file??path.join(staging.folder,`${randomUUID()}.partial`);
  let output:Awaited<ReturnType<typeof fs.open>>;
  try{output=recovered?await openPartial(recovered,transfer.root):await fs.open(file,'wx',0o600);ownRecordWrite(file);}catch(error){claimedStages.delete(file);throw error;}
  claimedStages.add(file);
  let outputStat;
  try{outputStat=await output.stat({bigint:true});}catch(error){await output.close().catch(()=>{});claimedStages.delete(file);if(!recovered){await unlinkEntry(file).then(()=>logDeletion('staging',file,'staging file whose identity could not be read','created by this call with exclusive open (wx) a moment ago, nothing was written',{error}),()=>{});}throw error;}
  log('detailed','exec','stage-open',{source:entry.source,stage:file,resumedBytes:Number(outputStat.size),recovered:!!recovered,destination:entry.destination});
  return {target,output,initialSize:Number(outputStat.size),staged:{file,dev:outputStat.dev,ino:outputStat.ino,birthtime:outputStat.birthtimeNs,record:recovered,recovery,scope:recovered?.store.path??staging.store.path,target:path.dirname(entry.destination)}};
}
/** exFAT gives an empty file a temporary inode and assigns the real one (its first cluster)
 * when data is written, so the staging identity is re-read through the open descriptor,
 * which can only name this staging file. */
async function settle(output:Awaited<ReturnType<typeof fs.open>>):Promise<{stat:import('node:fs').BigIntStats;synced:boolean}> {
  const stat=await output.stat({bigint:true});
  // On larger exFAT volumes the real inode only arrives when the data is flushed.
  if(stat.size===0n||(stat.ino>=0n&&stat.ino<2n**63n)) return {stat,synced:false};
  await output.sync();return {stat:await output.stat({bigint:true}),synced:true};
}
const settled=async(output:Awaited<ReturnType<typeof fs.open>>)=>(await settle(output)).stat;
async function rebindStage(open:OpenStage):Promise<void> {
  const stat=await settled(open.output);
  open.staged.dev=stat.dev;open.staged.ino=stat.ino;open.staged.birthtime=stat.birthtimeNs;
}
/** A receipt names its file by inode. The temporary inode exFAT gives an empty file (see above)
 * is gone after the first write, and APFS may lower birthtime when an older date is applied, so
 * the receipt is rewritten for the file as it now is: a later run can then resume or release it. */
async function rebound(owned:OwnedPartial,output:Awaited<ReturnType<typeof fs.open>>,entry:PlanEntry,transfer:TransferPlan,recovery:RecoveryIndex,direct?:DirectFields):Promise<OwnedPartial> {
  const {stat:now,synced}=await settle(output);
  if(now.dev===owned.stat.dev&&now.ino===owned.stat.ino&&now.birthtimeNs===owned.stat.birthtimeNs) return owned;
  // Settling already synced when it read the real inode; sync only when it did not.
  if(!synced) await output.sync();
  const next=await recordPartial(owned.record.kind,owned.file,synced?now:await output.stat({bigint:true}),entry,transfer,recovery,direct);
  await clearPartialRecord(owned,transfer.root,recovery,'lazy');
  return next;
}
async function abandonStage(open:OpenStage,error:unknown):Promise<void> {
  open.error??=error;log('normal','exec','stage-abandoned',{source:open.target.entry.source,stage:open.staged.file,error});
  await rebindStage(open).catch(()=>{});
  await open.output.close().catch(()=>{});
  await cleanStage(open.staged,open.target.transfer.root);
}
/** Stream one source once into a staging file on every target. SHA-256 is taken
 * from the buffers that are written. A failing destination is dropped while the
 * others continue; a source problem fails them all. */
async function stageMany(targets:StageTarget[],signal:AbortSignal|undefined):Promise<(Staged|Error)[]> {
  const entry=targets[0]!.entry,opened:OpenStage[]=[],failures=new Map<StageTarget,unknown>(),began=performance.now();
  for(const target of targets) try { opened.push(await openStage(target,signal)); } catch(error) { if(isAbort(error)) {for(const open of opened)await abandonStage(open,error);throw error;} log('normal','exec','stage-open-failed',{source:entry.source,destination:target.entry.destination,error});failures.set(target,error); }
  let input:Awaited<ReturnType<typeof regularHandle>>|undefined;
  try {
    // One stream slot on the source's and each destination's device for the whole copy.
    if(opened.length) await streams.run([entry.source,...opened.map(open=>open.staged.file)],async chunk=>{
      input=await regularHandle(entry.source);
      const before=await input.stat({bigint:true});
      if(before.size!==BigInt(entry.size) || (entry.sourceIdentity!==undefined && statKey(before)!==entry.sourceIdentity)) throw sourceChanged(entry);
      for(const open of opened) if(!open.staged.record&&importRecoveryAvailable()) try { open.staged.record=await recordPartial('stage',open.staged.file,await open.output.stat({bigint:true}),open.target.entry,open.target.transfer,open.target.recovery); } catch(error) { await abandonStage(open,error); }
      // SHA-256 of exactly the bytes written, computed on a worker thread (the chunk is copied first).
      const hash=hasher(), buffer=Buffer.allocUnsafe(chunk);let position=0,streamDigest:string;
      try {
        for(;;) {
          checkAbort(signal);
          if(opened.every(open=>open.error)) break;
          const {bytesRead}=await input.read(buffer,0,buffer.length,null);
          if(!bytesRead) break;
          await hash.update(buffer.subarray(0,bytesRead));
          for(const open of opened) {
            if(open.error) continue;
            try {
              // A resumed partial already holds a verified prefix of these bytes.
              let offset=Math.max(0,Math.min(bytesRead,open.initialSize-position));
              while(offset<bytesRead) { const {bytesWritten}=await open.output.write(buffer,offset,bytesRead-offset,position+offset); if(!bytesWritten) throw new Error('Unable to write staged file'); offset+=bytesWritten; }
              if(!position&&open.staged.record) open.staged.record=await rebound(open.staged.record,open.output,open.target.entry,open.target.transfer,open.target.recovery);
              open.target.onBytes(bytesRead);
            } catch(error) { await abandonStage(open,error); }
          }
          position+=bytesRead;
        }
        streamDigest=await hash.digest();
      } finally { hash.drop(); }
      const streamed=performance.now();
      const after=await input.stat({bigint:true}), pathname=await fs.lstat(entry.source,{bigint:true});
      if(!opened.every(open=>open.error) && (position!==entry.size || !sameStat(before,after) || !sameStat(after,pathname))) throw sourceChanged(entry);
      for(const open of opened) {
        if(open.error) continue;
        try {
          const {output,staged,target}=open;
          staged.streamDigest=streamDigest;staged.sourceStat=after;
          const stamping=performance.now();const exact=await applyFileTimestamps(output,before,target.entry.captureTimeMs,staged.file);const stamped=performance.now();
          await rebindStage(open);
          // The one sync after the last write: data and timestamps reach the disk together.
          const syncing=performance.now();await output.sync();const synced=performance.now();
          if(staged.record)staged.record=await rebound(staged.record,output,target.entry,target.transfer,staged.recovery);
          await output.close();
          log('detailed','exec','staged',{source:entry.source,stage:staged.file,destination:target.entry.destination,bytes:position,sha256:streamDigest,streamMs:Math.round(streamed-began),timestampsMs:Math.round(stamped-stamping),captureDateApplied:exact,syncMs:Math.round(synced-syncing),receipt:!!staged.record});
        } catch(error) { await abandonStage(open,error); }
      }
    },signal);
  } catch(error) {
    for(const open of opened) if(!open.error) await abandonStage(open,error);
    if(isAbort(error)) throw error;
  } finally { await input?.close(); }
  return targets.map(target=>{
    if(failures.has(target)) return toError(failures.get(target));
    const open=opened.find(item=>item.target===target)!;
    return open.error?toError(open.error):open.staged;
  });
}
const toError=(error:unknown)=>error instanceof Error?error:new Error(String(error));
const message=(error:unknown)=>error instanceof Error?error.message:String(error);
/** `sync:false`: the caller synchronizes the folder once after removing many stages. */
export async function cleanStage(staged:Staged,root:string,sync:boolean|'lazy'=true,note:(text:string,issue?:ExecutionIssue)=>void=text=>console.warn(text)):Promise<void> {
  claimedStages.delete(staged.file);
  try {
    await contained(staged.file,staged.scope);
    const current=await fs.lstat(staged.file,{bigint:true});
    if(!current.isFile()) return;
    const exact=current.dev===staged.dev&&current.ino===staged.ino&&sameBirth(staged.birthtime,current.birthtimeNs);
    // A temporary (negative) inode is replaced by the real one on exFAT; device and birth time still name the file.
    const temporary=staged.ino<0n&&current.dev===staged.dev&&sameBirth(staged.birthtime,current.birthtimeNs)&&current.nlink===1n;
    if(exact||temporary) {await unlinkEntry(staged.file);logDeletion('staging',staged.file,'staging file of a copy (published, stopped or failed)',exact?`same device and inode as when this app created it (${staged.dev}:${staged.ino}) and birth time matches`:`temporary exFAT inode replaced by the real one: same device and birth time, single link`,{bytes:Number(current.size)});if(sync==='lazy')dirtyFolder(path.dirname(staged.file));if(staged.record)await clearPartialRecord(staged.record,root,staged.recovery,sync);}
    else{
      const detail=`expected ${staged.dev}:${staged.ino}:${staged.birthtime} found ${current.dev}:${current.ino}:${current.birthtimeNs}`;
      log('normal','exec','clean-stage-left',{path:staged.file,reason:'identity differs',expected:{dev:String(staged.dev),ino:String(staged.ino),birthtime:String(staged.birthtime)},found:{dev:String(current.dev),ino:String(current.ino),birthtime:String(current.birthtimeNs)}});
      note(`Staging file left in place, identity differs: ${staged.file} ${detail}`,{code:'staging-left',severity:'warning',path:staged.file,detail});
    }
  } catch(error) { log('detailed','exec','clean-stage-skipped',{path:staged.file,error}); /* An unavailable/replaced destination is never followed or removed. */ }
}
/** A complete staged copy left by an interrupted run is released once the published file is
 * known to match: it must be this app's signed stage for the same source and destination, hold
 * every byte, hash to the published checksum and be unchanged until it is removed. */
async function releaseStaleStage(entry:PlanEntry,root:string,recovery:RecoveryIndex,signal?:AbortSignal):Promise<void> {
  const stale=await findPartial('stage',entry,root,recovery,signal);
  if(!stale||claimedStages.has(stale.file)) return;
  // Reserved while it is checked, so a copy starting meanwhile cannot resume into it.
  claimedStages.add(stale.file);
  try {
    // findPartial has already shown a shorter stage to be a byte prefix of the source; a whole one must also hash to the published checksum.
    if(stale.stat.size>BigInt(entry.size)||stale.stat.size===BigInt(entry.size)&&await digest(stale.file,signal)!==entry.digest) return;
    if(!sameStat(stale.stat,await fs.lstat(stale.file,{bigint:true}))) return;
    await unlinkEntry(stale.file);
    logDeletion('staging',stale.file,'complete staged copy left by an interrupted run, now released',`this app's signed receipt for the same source and destination; ${stale.stat.size} bytes equal the plan size; SHA-256 equals the published checksum ${entry.digest}; unchanged until removal`,{bytes:entry.size});
    await clearPartialRecord(stale,root,recovery);
  } finally { claimedStages.delete(stale.file); }
}
/** One file at one destination as this run left it. `destination` is where it actually is (a conflict folder chosen
 * late, the place older rules filed it), never only where the plan meant it to go. */
export interface FileOutcome {
  entryId:string;family:string;source:string;sourceIdentity?:string;root:string;rootIdentity:string;destination:string;size:number;sha256:string;
  /** published: this run wrote it from its own read of the source. existing: the bytes were already there (also an interrupted copy of an earlier run, finished now). routed: already there where older folder rules filed it. */
  disposition:'published'|'existing'|'routed';
  /** content-verified: this run compared the bytes at `destination` with the checksum. stream-only: written from a checksummed read of the source and never read back (verification off). */
  verification:'content-verified'|'stream-only';
  /** statKey of `destination` after the last flush and stage removal, only when this run can vouch for the bytes under it (a stat
   * that proves identity, as the destination index requires): only then may a cache trust it. */
  finalIdentity?:string;
}
export interface ExecutionOptions {
  /** Use journaled exclusive copies for a filesystem known not to support hard links. */
  exclusiveCopy?:boolean;
  /** `false` keeps the staged path on volumes where files would otherwise be written straight to their final names (exFAT and FAT). */
  direct?:boolean;
  /** Re-read each copy and compare its SHA-256 before it is published (default true). When off,
   * the SHA-256 of the streamed source bytes and the source-unchanged checks still apply. */
  verify?:boolean;
  /** Called once per file and destination plan (`position` in the plans executed) with what is actually there, after
   * the file's last flush and its stage's removal: on every way a file ends up at a destination. Not for failed files. */
  onFileOutcome?:(outcome:FileOutcome,position:number)=>void;
  /** Remove the macOS "._" file beside each published file (see appledouble.ts); results are in ExecutionResult.appleDouble. */
  removeAppleDouble?:boolean;
  /** Pause and Continue: what an earlier run of this job kept is used, and when this run is stopped its staged copies not yet
   * verified are kept here instead of removed (see PausedCopies). Whoever passes it discards it when the job will not continue. */
  paused?:PausedCopies;
}
/** The file just published: unlinking a hard-linked stage moves its ctime, so identity here is device, inode (birth time where no inode is reliable), size and modification time. */
/** Folders no "._" cleanup touches: the app's records and recovery storage. An earlier version's Problem files folder is
 * not one: organization moves its files to the other-files folder, and its Mac bookkeeping goes so the emptied folder can. */
export const appleDoubleCleaner=()=>new AppleDoubleCleaner([APP_DATA_FOLDER,RECOVERY_FOLDER,LEGACY_RECOVERY_FOLDER]);
/** Returns the destination stat that verification was bound to, or undefined when
 * none can be named; only that stat may vouch for the published bytes later. */
async function publish(staged:Staged,destination:string,entry:PlanEntry,transfer:TransferPlan,options:ExecutionOptions,recovery:RecoveryIndex,signal?:AbortSignal,onBytes?:(bytes:number)=>void):Promise<import('node:fs').BigIntStats|undefined> {
  await rootUnchanged(transfer.root,transfer.rootIdentity); await makeParent(destination,transfer.root,transfer.rootIdentity); await contained(staged.file,staged.scope);
  const verified=staged.verifiedStat;
  if(!verified || !sameStat(verified,await fs.lstat(staged.file,{bigint:true}))) throw new Error(`Staged file changed: ${entry.source}`);
  const publicationEntry={...entry,destination};
  // A conflict copy goes to another folder than planned: the Stop cleanup holds the folder actually published into.
  staged.target=path.dirname(destination);
  let owned=await findPartial('publication',publicationEntry,transfer.root,recovery,signal);
  const publishing=performance.now();let copy=!!owned||(options.exclusiveCopy??false),bound:import('node:fs').BigIntStats|undefined,fallback:string|undefined;
  const method=()=>!copy?'link':(owned||options.exclusiveCopy)&&!fallback?'direct':'copy';
  if(!copy) {
    try {
      await fs.link(staged.file,destination);
      // The link names the inode whose contents were already hashed after sync;
      // rereading it through another name cannot detect anything new.
      const linked=await fs.lstat(destination,{bigint:true});
      // Some network/FUSE filesystems report another identity for a new link;
      // only then fall back to reading the published bytes.
      if(linked.dev===verified.dev&&linked.ino===verified.ino&&linked.size===verified.size&&linked.mtimeNs===verified.mtimeNs) bound=verified;
      else {
        if(await digest(destination,signal,onBytes)!==entry.digest)throw new Error(`Destination verification failed: ${destination}`);
        const after=await fs.lstat(destination,{bigint:true});if(sameStat(linked,after))bound=after;
      }
    }
    catch(error) {
      if(!linkRefused(error)) throw error;
      copy=true;fallback=code(error);
    }
  }
  if(copy) {
    // Exclusive descriptors bind recovery permission to the created inode.
    // Neither COPYFILE_EXCL nor a path/hash intent alone proves ownership.
    // The receipt naming the destination is durable before the name exists, so a crash right after
    // creating it leaves an empty file the next import owns; it is then rebound to the file's identity.
    let creating:import('./import-recovery').Receipt|undefined=owned?.record.fileIdentity==='creating'?owned:undefined;
    if(!owned||owned.absent) { creating??=await recordCreation(destination,publicationEntry,transfer,recovery); owned=undefined; }
    let output;
    try { output=owned?await openPartial(owned,transfer.root):await fs.open(destination,'wx',0o600); }
    catch(error) { if(creating&&!owned) await clearPartialRecord(creating,transfer.root,recovery).catch(()=>{}); throw error; }
    try {
      if(!owned||creating){
        owned=await recordPartial('publication',destination,await output.stat({bigint:true}),publicationEntry,transfer,recovery);
        // The creation receipt only covers receipt -> wx -> this receipt; its name-only binding ends here.
        if(creating) await clearPartialRecord(creating,transfer.root,recovery,'lazy');
      }
      await streams.run([staged.file,destination],async chunk=>{
      const input=await regularHandle(staged.file),buffer=Buffer.allocUnsafe(chunk);let position=Number((await output.stat({bigint:true})).size);
      try {for(;;){checkAbort(signal);const {bytesRead}=await input.read(buffer,0,buffer.length,position);if(!bytesRead)break;let offset=0;
        while(offset<bytesRead){const {bytesWritten}=await output.write(buffer,offset,bytesRead-offset,position+offset);if(!bytesWritten)throw new Error('Unable to publish exclusive copy');offset+=bytesWritten;}
        if(!position&&owned)owned=await rebound(owned,output,publicationEntry,transfer,recovery);position+=bytesRead;
      }const stat=await input.stat({bigint:true});await applyFileTimestamps(output,stat,entry.captureTimeMs,owned?.file??destination);await output.sync();
      if(owned)owned=await rebound(owned,output,publicationEntry,transfer,recovery);}finally{await input.close();}
      },signal);
      const stat=await output.stat({bigint:true});if(!sameStat(stat,await fs.lstat(destination,{bigint:true})))throw new Error('Destination changed while publishing');
    }finally{await output.close();}
  }
  await rootUnchanged(transfer.root,transfer.rootIdentity); await contained(destination,transfer.root);
  // A linked file's data and dates were flushed with the staged copy; the new name is made durable by syncParents below. A copy was flushed after its last write and timestamps.
  if(copy&&options.verify===false) bound=undefined;
  else if(copy) {
    const before=await fs.lstat(destination,{bigint:true});
    if(await digest(destination,undefined,onBytes)!==entry.digest) throw new Error(`Destination verification failed: ${destination}`);
    const after=await fs.lstat(destination,{bigint:true});bound=sameStat(before,after)?after:undefined;
  }
  await syncParents(destination,transfer.root);
  // Every publication receipt for this destination goes, so a crash cannot leave one beside the finished file.
  await releaseReceipts(publicationEntry,destination,transfer.root,recovery,owned,true);
  log('detailed','exec','published',{source:entry.source,destination,bytes:entry.size,sha256:entry.digest,method:method(),...(fallback?{linkRefused:fallback}:{}),bound:!!bound,verified:options.verify!==false,ms:Math.round(performance.now()-publishing)});
  return bound;
}
// ---- Direct copies: no staging file. On exFAT and FAT no name can be published atomically (rename replaces,
// link and RENAME_EXCL are refused), so the only no-overwrite step is creating the final name with O_EXCL.
// Per file: receipt R1 (names the file about to be created), O_EXCL create, receipt R2 (binds the empty file's
// own identity), stream + hash, read back and compare, dates, one flush (M), folder flush (P), receipts removed.
// A file is reported done only after P. Recovery never truncates or deletes: an unfinished file that binds its
// receipt exactly is continued after a byte-prefix check; one that binds only tolerantly (its dates were applied) is
// finished only if its bytes already equal the source's; anything else is left alone and the copy goes to Conflicts/.
// Lock order: the publication lock first, then stream slots; a slot is never held while waiting for the lock or for digest().
/** A whole file at its final name whose bytes equal the source's. If a direct copy's receipt binds it, the copy is finished (dates, one
 * flush, folder flush) and its receipts released: true. If a direct receipt names it but binds nothing, it is not known to be ours
 * and finished, so this throws and leaves everything as it is. Otherwise false. Used by the staged path's skip branch as well. */
async function finishDirect(entry:PlanEntry,destination:string,sha:string,transfer:TransferPlan,recovery:RecoveryIndex,signal?:AbortSignal):Promise<boolean> {
  const root=transfer.root,found=await findPublication({...entry,destination},root,recovery,signal);
  if(!found) {
    if(await unboundDirect({...entry,destination},root,recovery)) throw new MessageError('error.unboundReceipt',{path:destination});
    // A direct receipt that binds the file but was not accepted just now (a race, a transient error): not skipped and not released, or its dates would never be set.
    if(await directReceiptExists({...entry,destination},root,recovery)) throw new MessageError('error.copyNotConfirmed',{path:destination});
    return false;
  }
  const output=await fs.open(destination,constants.O_RDWR|(constants.O_NOFOLLOW??0));
  try {
    const stat=await output.stat({bigint:true});
    if(!sameStat(found.stat,stat)||!sameStat(stat,await fs.lstat(destination,{bigint:true}))||stat.nlink!==1n) throw new Error('Incomplete copy changed before finishing');
    const source=await fs.lstat(entry.source,{bigint:true});
    if(entry.sourceIdentity!==undefined&&statKey(source)!==entry.sourceIdentity) throw sourceChanged(entry);
    await applyFileTimestamps(output,source,entry.captureTimeMs,destination);
    await output.sync();
    if(!sameStat(await output.stat({bigint:true}),await fs.lstat(destination,{bigint:true}))) throw new Error('Destination changed while finishing');
  } finally { await output.close(); }
  await syncParents(destination,root);
  await releaseReceipts({...entry,digest:sha},destination,root,recovery,found);
  return true;
}
/** Closes a finished file's receipts: the one binding it (`owned`) and every publication receipt for the destination (the lazy kind: the file is already durable).
 * The owned one goes first, except with `creationsFirst` (the publish tail): every publication receipt (the owned one included) goes in one step, then the owned binding record.
 * A leftover receipt beside a complete file is silent and released by the next import, so a failed removal is not a failed copy: only a stop is raised. */
async function releaseReceipts(entry:PlanEntry,destination:string,root:string,recovery:RecoveryIndex,owned?:OwnedPartial,creationsFirst=false):Promise<void> {
  const clearOwned=async()=>{if(owned) await clearPartialRecord(owned,root,recovery,'lazy').catch(error=>{if(code(error)!=='ENOENT')throw error;});};
  try { if(!creationsFirst) await clearOwned(); await releaseCreations({...entry,destination},root,recovery,'lazy'); if(creationsFirst) await clearOwned(); }
  catch(error) { if(isAbort(error)) throw error; }
}
/** The destination already holds the whole file (a direct copy's present, the staged path's skip). With a receipt of ours binding it, it is finished
 * (dates, flush); otherwise it is verified present and its receipts closed. Then it is counted, and `record` reports its outcome once the stale stage is
 * gone too (one hard-linked to this file moves its change time) - also when that cleanup fails, the file being present and verified. Returns whether a copy of ours was finished. */
async function settlePresent(run:Run,entry:PlanEntry,destination:string,sha:string,signal:AbortSignal|undefined,record:()=>void|Promise<void>):Promise<boolean> {
  const {transfer,recovery,result}=run,root=transfer.root;
  const finished=await finishDirect(entry,destination,sha,transfer,recovery,signal);
  if(!finished) {await syncFile(destination);await syncParents(destination,root);}
  try {
    if(!finished) {
      const recovered=await findPartial('publication',{...entry,destination},root,recovery,signal);if(recovered)await clearPartialRecord(recovered,root,recovery);
      await releaseCreations({...entry,destination},root,recovery);
    }
    await releaseStaleStage({...entry,destination,digest:sha},root,recovery,signal);
  } finally { await record(); }
  // Counted only once its family's step here is done, so a failed family is never counted as found.
  if(finished)result.copied++;else result.skipped++;
  if(entry.routed!==undefined)result.routed=(result.routed??0)+1;
  return finished;
}
/** Final names a direct copy in this process is writing now, each with a promise that settles when that copy is done with it. */
const claimedDirect=new Map<string,{done:Promise<void>;release():void}>();
/** Another job's direct copy has this name: not a conflict, so the family waits for it outside the lock and decides again. */
class DirectBusy {constructor(readonly until:Promise<void>){}}
const claimDirect=(key:string)=>{const {promise:done,resolve:release}=Promise.withResolvers<void>();claimedDirect.set(key,{done,release});};
const unclaimDirect=(key:string)=>{const claim=claimedDirect.get(key);claimedDirect.delete(key);claim?.release();};
const NOT_DIRECT=Symbol('not-direct');
const syntheticIno=(stat:import('node:fs').BigIntStats)=>stat.ino<0n||stat.ino>=2n**63n;
interface DirectMember {entry:PlanEntry;destination:string;output:Awaited<ReturnType<typeof fs.open>>;owned:OwnedPartial;initial:number;synthetic:boolean;fields:DirectFields;claim:string;closed:boolean;/** This run created the name with O_EXCL: only then may it ever remove the file. */created:boolean;/** Streaming began: from then on a partial is left to its receipt and resumed, never taken back here. */started?:boolean;}
async function directFamily(run:Run,family:PlanEntry[],options:ExecutionOptions,signal:AbortSignal|undefined,hooks:{bytes:(count:number)=>void;done:(entry:PlanEntry)=>void}):Promise<'done'|'staged'> {
  const {transfer,recovery,result}=run,index=run.index!,root=transfer.root,sums=new Map<string,string>(),members:DirectMember[]=[];
  const sourceUnchanged=async(entry:PlanEntry)=>{
    const stat=await fs.lstat(entry.source,{bigint:true});
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==BigInt(entry.size)||(entry.sourceIdentity!==undefined&&statKey(stat)!==entry.sourceIdentity)) throw sourceChanged(entry);
  };
  const resolve:Resolve=async entry=>{
    // A reviewed checksum describes the source at planning time, not any later replacement at its path.
    await sourceUnchanged(entry);
    if(entry.digest) return entry.digest;
    let value=sums.get(entry.id);
    if(value===undefined) {
      value=await digest(entry.source,signal);
      await sourceUnchanged(entry);
      sums.set(entry.id,value);
    }
    return value;
  };
  const release=(entry:PlanEntry,destination:string,owned?:OwnedPartial)=>releaseReceipts(entry,destination,root,recovery,owned);
  /** The destination already holds the whole file. With a receipt of ours binding it, it is finished (dates, flush); otherwise it is simply verified present. */
  const present=async(entry:PlanEntry,destination:string)=>{
    const sha=await resolve(entry);
    // Reported once the stale stage is gone too (one hard-linked to this file moves its change time), and only while the source is still the file reviewed.
    await settlePresent(run,entry,destination,sha,signal,async()=>{
      const finalIdentity=await vouched(index,destination,sha);
      await sourceUnchanged(entry);
      run.emit(outcomeOf(run,entry,destination,sha,entry.routed!==undefined?'routed':'existing','content-verified',finalIdentity));
    });
    hooks.done(entry);
  };
  /** Create the name (or take up the unfinished file already there) and bind it to a receipt. Throws NOT_DIRECT after undoing its own creation when the volume reports no birth time. */
  const begin=async(entry:PlanEntry,destination:string):Promise<DirectMember> => {
    const publicationEntry={...entry,destination},claim=pathKey(destination);
    await makeParent(destination,root,transfer.rootIdentity);
    const source=await fs.lstat(entry.source,{bigint:true});
    const fields:DirectFields={size:entry.size,finalBirth:[...(entry.captureTimeMs!==undefined&&Number.isFinite(entry.captureTimeMs)?[BigInt(Math.round(entry.captureTimeMs))*1_000_000n]:[]),source.birthtimeNs]};
    const prior=await findPartial('publication',publicationEntry,root,recovery,signal);
    if(prior&&!prior.absent) {
      const output=await openPartial(prior,root);claimDirect(claim);
      try {
        const stat=await output.stat({bigint:true});
        let owned=prior;
        // Only the receipt written before the name existed holds this file: bind the file to its own receipt before a byte is
        // written, or a second interruption would leave a partial that nothing owns.
        if(prior.record.fileIdentity==='creating') {
          if(stat.birthtimeNs<=0n) throw new Error(`No creation date to bind a copy by: ${destination}`);
          owned=await recordPartial('publication',destination,stat,publicationEntry,transfer,recovery,fields);
          await clearPartialRecord(prior,root,recovery,'lazy');
        }
        return {entry,destination,output,owned,initial:Number(stat.size),synthetic:syntheticIno(owned===prior?prior.stat:stat),fields,claim,closed:false,created:false};
      }
      catch(error) { unclaimDirect(claim);await output.close().catch(()=>{});throw error; }
    }
    const creating=prior?.absent?prior:await recordCreation(destination,publicationEntry,transfer,recovery,fields);
    let output;
    try { output=await fs.open(destination,'wx',0o600); }
    catch(error) { await clearPartialRecord(creating,root,recovery).catch(()=>{}); throw error; }
    claimDirect(claim);
    try {
      const stat=await output.stat({bigint:true});
      if(stat.birthtimeNs<=0n) {
        // No birth time to bind by: take back what was just made (this descriptor and this process created it) and use staging.
        const named=await fs.lstat(destination,{bigint:true}).catch(()=>undefined);
        if(named&&sameStat(stat,named)&&stat.nlink===1n){await unlinkEntry(destination);logDeletion('copy',destination,'direct-copy name created a moment ago on a volume that reports no creation date; taking it back to use staging','created by this call with exclusive open (wx), same descriptor and inode, single link, nothing written',{bytes:Number(stat.size)});}
        await clearPartialRecord(creating,root,recovery).catch(()=>{});
        throw NOT_DIRECT;
      }
      const owned=await recordPartial('publication',destination,stat,publicationEntry,transfer,recovery,fields);
      await clearPartialRecord(creating,root,recovery,'lazy');
      return {entry,destination,output,owned,initial:0,synthetic:syntheticIno(stat),fields,claim,closed:false,created:true};
    } catch(error) { unclaimDirect(claim);await output.close().catch(()=>{});throw error; }
  };
  const exact=await familyPaths(family);
  const busy=(names:string[])=>{for(const name of names){const claim=claimedDirect.get(pathKey(name));if(claim)throw new DirectBusy(claim.done);}};
  const decide=(keys:string[])=>exclusive(async()=>{
    checkAbort(signal);await rootUnchanged(transfer.root,transfer.rootIdentity);
    busy(family.map(entry=>entry.destination));
    const outside=(items:{destination:string}[])=>keys===exact&&items.some(item=>!keys.includes(item.destination));
    const checks=index.section();
    let allocated=await allocate(family,root,new Map(),recovery,resolve,checks,signal,true,headsDiffer(signal));
    if(outside(allocated)) throw WIDEN;
    // Before anything is created or finished: a name another copy of this process is writing is waited for, never fought over.
    busy(allocated.map(item=>item.destination));
    for(let i=0;i<allocated.length;) {
      checkAbort(signal);const item=allocated[i]!,entry=item.entry;
      await contained(entry.source,transfer.source);await rootUnchanged(transfer.root,transfer.rootIdentity);
      if(await existingMatches(item.destination,entry.size,()=>resolve(entry),root,checks,signal)===true) {await present(entry,item.destination);i++;continue;}
      // The preflight found this file present: if it is not now, it is not copied here; a fresh retry is safe (as on the staged path).
      if(!run.pending.has(entry.id)) throw new Error(`Destination changed after copy preparation; retry: ${item.destination}`);
      if(run.appleDouble) await run.appleDouble.noteExisting(item.destination);
      try { members.push(await begin(entry,item.destination));i++; }
      catch(error) {
        if(error===NOT_DIRECT&&i!==0) throw new Error(`No creation date to bind a copy by: ${item.destination}`);
        if(code(error)==='EEXIST'&&i===0&&!members.length){allocated=await allocate(family,root,new Map(),recovery,resolve,checks,signal,true,headsDiffer(signal));if(outside(allocated))throw WIDEN;busy(allocated.map(next=>next.destination));continue;}
        throw error;
      }
    }
  },keys,signal);
  const copy=async(member:DirectMember)=>{
    const {entry,destination,output}=member,publicationEntry={...entry,destination};
    member.started=true;
    let streamed='',sourceStat!:import('node:fs').BigIntStats;
    // Phase 2: only stream slots. Nothing here takes the publication lock or calls digest().
    await streams.run([entry.source,destination],async chunk=>{
      const input=await regularHandle(entry.source),hash=hasher(),buffer=Buffer.allocUnsafe(chunk);let position=0;
      try {
        const before=await input.stat({bigint:true});
        if(before.size!==BigInt(entry.size)||(entry.sourceIdentity!==undefined&&statKey(before)!==entry.sourceIdentity)) throw sourceChanged(entry);
        for(;;) {
          checkAbort(signal);
          const {bytesRead}=await input.read(buffer,0,buffer.length,null);
          if(!bytesRead) break;
          await hash.update(buffer.subarray(0,bytesRead));
          // A resumed partial already holds a verified prefix of these bytes.
          let offset=Math.max(0,Math.min(bytesRead,member.initial-position));
          while(offset<bytesRead) {const {bytesWritten}=await output.write(buffer,offset,bytesRead-offset,position+offset);if(!bytesWritten) throw new Error('Unable to write the copy');offset+=bytesWritten;}
          // A receipt that names a real inode is rewritten if the first write changed it; a synthetic one binds by birth time and never needs it.
          if(!position&&!member.synthetic) member.owned=await rebound(member.owned,output,publicationEntry,transfer,recovery,member.fields);
          hooks.bytes(bytesRead);position+=bytesRead;
        }
        streamed=await hash.digest();
        const after=await input.stat({bigint:true}),pathname=await fs.lstat(entry.source,{bigint:true});
        if(position!==entry.size||!sameStat(before,after)||!sameStat(after,pathname)) throw sourceChanged(entry);
        sourceStat=after;
      } finally { hash.drop();await input.close(); }
    },signal);
    if(entry.digest!==undefined&&streamed!==entry.digest) throw sourceChanged(entry);
    // Phase 3: read back with no slot held (digest takes its own).
    if(options.verify!==false) {
      // exFAT gives a fresh file its real inode (and a new modified time) when a flush - maybe another file's folder flush - first reaches it,
      // which can land in the middle of this read; the bytes are unaffected, so a read that saw only that is repeated (twice at most).
      let check:string;
      for(let attempt=0;;attempt++) {
        try { check=await digest(destination,signal);break; }
        catch(error) { if(attempt>=2||!(error as {changedWhileReading?:boolean})?.changedWhileReading) throw error; }
      }
      if(check!==streamed) {
        // Only a file this run created with O_EXCL and still holds is ever removed; a resumed one may hold bytes that are not ours.
        const held=await output.stat({bigint:true}),named=await fs.lstat(destination,{bigint:true}).catch(()=>undefined);
        if(member.created&&named&&sameStat(held,named)&&held.nlink===1n){await unlinkEntry(destination);logDeletion('copy',destination,'direct copy that failed its read-back against the source; removed','this run created the name with O_EXCL and still holds the same inode (single link); its bytes did not match the source checksum',{bytes:Number(held.size),streamed,readBack:check});await release({...entry,digest:streamed},destination,member.owned);}
        throw new Error(`Destination verification failed: ${destination}`);
      }
    }
    // Phase 4: dates, one flush of data and dates (M), then the folder entry (P).
    await applyFileTimestamps(output,sourceStat,entry.captureTimeMs,destination);
    await output.sync();
    const placed=await output.stat({bigint:true});
    if(!sameStat(placed,await fs.lstat(destination,{bigint:true}))) throw new Error('Destination changed while publishing');
    await output.close();member.closed=true;
    await rootUnchanged(transfer.root,transfer.rootIdentity);await contained(destination,root);
    await syncParents(destination,root);
    // Phase 5: done only now.
    let finalIdentity:string|undefined;
    if(options.verify!==false) {
      const now=await fs.lstat(destination,{bigint:true}).catch(()=>undefined);
      if(now?.isFile()&&sameStat(now,placed)) {index.remember(destination,streamed,now);if(provable(now))finalIdentity=statKey(now);}
    }
    if(run.appleDouble) await exclusive(()=>run.appleDouble!.besideFile(destination,root,now=>sameFileIgnoringCtime(now,placed)),[destination]);
    result.copied++;hooks.done(entry);
    // Created by this run with O_EXCL, so no older stage is a link of it: its receipts' removal below changes nothing about it.
    run.emit(outcomeOf(run,entry,destination,streamed,'published',options.verify!==false?'content-verified':'stream-only',finalIdentity));
    await release({...entry,digest:streamed},destination,member.owned);
    // A complete staged copy of this file left by an interrupted older run is released now that the file is published and checked.
    try { await releaseStaleStage({...publicationEntry,digest:streamed},root,recovery,signal); } catch(error) { if(isAbort(error)) throw error; }
  };
  try {
    for(;;) {
      try {
        try { await decide(exact??familyFolders(family)); }
        catch(error) { if(error!==WIDEN) throw error; await decide(familyFolders(family)); }
        break;
      } catch(error) {
        if(!(error instanceof DirectBusy)) throw error;
        await abortable(error.until,signal);
      }
    }
    for(const member of members) await copy(member);
    return 'done';
  } catch(error) {
    if(error===NOT_DIRECT) return 'staged';
    throw error;
  } finally {
    for(const member of members) {
      // The family stopped before this member received a byte: its empty name is ours alone to take back, and only while it is still the file we made.
      if(!member.started&&!member.closed&&member.created&&member.initial===0) {
        try {
          const held=await member.output.stat({bigint:true}),named=await fs.lstat(member.destination,{bigint:true}).catch(()=>undefined);
          if(named&&held.size===0n&&held.nlink===1n&&sameStat(held,named)) {
            await unlinkEntry(member.destination);
            logDeletion('copy',member.destination,'direct copy abandoned before any byte was written (the family failed); empty name removed','this run created the name with O_EXCL and still holds the same inode (single link); nothing was written',{bytes:0});
            await release(member.entry,member.destination,member.owned);
          }
        } catch(error) { if(isAbort(error)) log('detailed','copy','abandon-aborted',{destination:member.destination}); }
      }
      unclaimDirect(member.claim);if(!member.closed)await member.output.close().catch(()=>{});
    }
  }
}
export interface ExecutionResult {copied:number;skipped:number;/** Files verified where an earlier folder rule filed them, not at the route now wanted. */routed?:number;removed?:number;errors:string[];/** Cleanup leftovers and other notes that left the data safe; never failures. */warnings?:ExecutionIssue[];appleDouble?:AppleDoubleReport;}
export async function execute(transfer:TransferPlan,signal?:AbortSignal,onProgress?:(progress:Progress)=>void,options:ExecutionOptions={}):Promise<ExecutionResult> {
  const [result]=await executeMany([transfer],signal,onProgress&&((_index,value)=>onProgress(value)),options);
  if(result instanceof Error) throw result;
  return result!;
}
interface Run {
  transfer:TransferPlan;result:ExecutionResult;recovery:RecoveryIndex;index?:DestinationIndex;error?:Error;appleDouble?:AppleDoubleCleaner;
  /** Reports one file's outcome for this destination plan (ExecutionOptions.onFileOutcome). */emit:(outcome:FileOutcome)=>void;
  /** Files are written straight to their final names (exFAT and FAT volumes; see directCapable). */direct?:boolean;
  batches:{family:PlanEntry[];staged:Map<string,Staged>;failed:boolean;errors:string[];/** `direct`: written in place by directFamily; a family that cannot be falls back to `staged`. */mode:'direct'|'staged'}[];pending:Set<string>;
  bytes:number;completed:number;failed:number;counted:Set<string>;phase:NonNullable<Progress['phase']>;started:number;totalBytes:number;
  /** Bytes of the files staged for this run, of those published so far, and whether any was published by copying instead of linking. */
  stagedBytes:number;verifiedBytes:number;publishCopy:boolean;
  /** Bytes hashed while verifying, counted as each chunk is read: the verify speed's input. */
  hashedBytes:number;
}
/** Copy the same reviewed entries to several destinations. Each source file is
 * read once for all of them; checks, publication and errors stay per destination.
 * A destination that cannot start returns an Error in its slot; Stop throws. */
const outcomeOf=(run:Run,entry:PlanEntry,destination:string,sha256:string,disposition:FileOutcome['disposition'],verification:FileOutcome['verification'],finalIdentity?:string):FileOutcome=>({entryId:entry.id,family:entry.family,source:entry.source,...(entry.sourceIdentity!==undefined?{sourceIdentity:entry.sourceIdentity}:{}),root:run.transfer.root,rootIdentity:run.transfer.rootIdentity,destination,size:entry.size,sha256,disposition,verification,...(finalIdentity!==undefined?{finalIdentity}:{})});
/** A file this run did not write is vouched for under its current stat only by the index's provable record of these bytes. */
async function vouched(index:DestinationIndex,file:string,sha256:string):Promise<string|undefined> {
  const now=await fs.lstat(file,{bigint:true}).catch(()=>undefined);
  return now?.isFile()&&index.cached(file,now)===sha256?statKey(now):undefined;
}
const skippedOf=(transfer:TransferPlan)=>{const skipped=transfer.entries.filter(e=>e.skip).length;return skipped?{skipped}:{};};
export async function executeMany(transfers:TransferPlan[],signal?:AbortSignal,onProgress?:(index:number,progress:Progress)=>void,options:ExecutionOptions={},onSettled?:(index:number)=>void):Promise<(ExecutionResult|Error)[]> {
  const runs:Run[]=transfers.map((transfer,position)=>({transfer,emit:outcome=>options.onFileOutcome?.(outcome,position),result:{copied:0,skipped:0,errors:[]},recovery:new Map(),batches:groups(transfer.entries).map(family=>({family,staged:new Map<string,Staged>(),failed:false,errors:[] as string[],mode:'staged' as 'direct'|'staged'})),pending:new Set<string>(),bytes:0,completed:0,failed:0,counted:new Set<string>(),phase:'copying',started:performance.now(),totalBytes:transfer.entries.filter(e=>!e.skip).reduce((sum,e)=>sum+e.size,0),stagedBytes:0,verifiedBytes:0,publishCopy:false,hashedBytes:0,
    ...(options.removeAppleDouble?{appleDouble:appleDoubleCleaner()}:{})}));
  for(const run of runs)if(run.appleDouble)run.result.appleDouble=run.appleDouble.report;
  const progress=(position:number,file:string)=>{const run=runs[position]!;onProgress?.(position,{phase:run.phase,completed:run.completed,failed:run.failed,total:run.transfer.entries.length,bytes:run.bytes,totalBytes:Math.max(run.totalBytes,run.bytes),...(run.direct?{}:skippedOf(run.transfer)),speed:run.phase==='copying'?run.bytes/Math.max((performance.now()-run.started)/1000,0.001):0,file,
   // What the time-left estimate counts: copying moves bytes; verifying publishes the staged files (bytes of files already in the backup add files only).
   work:run.phase==='copying'?{files:run.completed,bytes:run.bytes,totalFiles:run.transfer.entries.length,totalBytes:Math.max(run.totalBytes,run.bytes),...(run.direct?{direct:{files:run.transfer.entries.length,bytes:run.totalBytes,present:run.transfer.entries.length-run.transfer.entries.filter(e=>!e.skip).length}}:{})}:{files:run.completed,bytes:run.verifiedBytes,totalFiles:run.transfer.entries.length,totalBytes:run.stagedBytes,...(run.publishCopy?{publishCopy:true}:{})},...(run.phase==='verifying'?{hashedBytes:run.hashedBytes}:{})});};
  // A failed group stops counting as done and is reported as failed, once.
  const fail=(run:Run,batch:Run['batches'][number],error:unknown)=>{if(!batch.failed){run.failed+=batch.family.length;for(const entry of batch.family)if(run.counted.delete(entry.id))run.completed--;}batch.failed=true;batch.errors.push(`${path.basename(batch.family[0]!.source)}: ${message(error)}`);};
  // Errors of families handled side by side, in file order.
  const report=(run:Run)=>{for(const batch of run.batches){run.result.errors.push(...batch.errors);batch.errors=[];}};
  const settled=new Set<number>();
  // Staged copies a paused run of this job kept: each is taken once, by the entry it was made for; any left over are removed at the end.
  const carried=new Map(options.paused?.stages);options.paused?.stages.clear();
  try {
    // Setup per destination: the duplicate preflight. A
    // reviewed skip is only a hint: a removed/replaced duplicate is staged again.
    for(const [position,run] of runs.entries()) try {
      const {transfer}=run;
      // Before the first copy: which planned files the destination already holds, verified. Counts files; no bytes move.
      let checked=0;
      const existing=(file:string)=>onProgress?.(position,{phase:'planning',step:'existing',completed:checked,total:transfer.entries.length,bytes:0,totalBytes:0,speed:0,file});
      existing('');
      checkAbort(signal); await rootUnchanged(transfer.root,transfer.rootIdentity);
      run.index=await destinationIndex(transfer.root,transfer.rootIdentity);
      // Receipts must be authenticable for a file written at its final name to be resumed or finished later.
      if(options.direct!==false&&importRecoveryAvailable()&&await directCapable(transfer.root,transfer.rootIdentity,options.exclusiveCopy)){run.direct=true;for(const batch of run.batches)batch.mode='direct';}
      // Families planning found already there by quick match (every member `quick`): checked again the same cheap way, the card
      // file unchanged since planning, then counted as skipped. They leave the run here, so nothing copies, finishes or reports
      // them: no checksum was read, so none is ever content-verified (an import never offers to delete such an original).
      const quickBatches=run.batches.filter(batch=>batch.family.every(entry=>entry.quick&&entry.skip&&!entry.digest));
      if(quickBatches.length){
        run.batches=run.batches.filter(batch=>!quickBatches.includes(batch));
        for(const batch of quickBatches) try {
          for(const entry of batch.family){
            checkAbort(signal);await contained(entry.source,transfer.source);await contained(entry.destination,transfer.root);
            const now=await fs.lstat(entry.source,{bigint:true});
            if(!now.isFile()||now.size!==BigInt(entry.size)||(entry.sourceIdentity!==undefined&&statKey(now)!==entry.sourceIdentity))throw sourceChanged(entry);
            const same=await exclusive(()=>edgesAgree(entry.source,entry.destination,entry.size,signal),[entry.destination],signal).catch(error=>{if(isAbort(error))throw error;return false;});
            log('detailed','exec','preflight',{source:entry.source,destination:entry.destination,decision:same===true?'skip':'retry',reason:same===true?'quick match: first and last 64 KB still identical':'quick match no longer holds'});
            if(same!==true)throw new Error(`Destination changed after copy preparation; retry: ${entry.destination}`);
          }
          for(const entry of batch.family){run.counted.add(entry.id);run.completed++;run.result.skipped++;checked++;}
          existing(path.basename(batch.family[0]!.source));
        } catch(error) { if(isAbort(error))throw error; fail(run,batch,error);run.result.errors.push(...batch.errors);batch.errors=[]; }
      }
      for(const batch of run.batches) try {
        for(const entry of batch.family){
          checkAbort(signal);await contained(entry.source,transfer.source);await contained(entry.destination,transfer.root);
          // Copied and verified before a pause: the source's checksum is the one that run streamed and read back, while the
          // source keeps the identity it was planned with (checked again below before the file counts).
          const before=!entry.digest&&entry.sourceIdentity!==undefined?options.paused?.checked.get(pathKey(entry.destination)):undefined;
          if(before&&before.source===entry.source&&before.sourceIdentity===entry.sourceIdentity)entry.digest=before.sha256;
          // A hint: the verification phase reads the destination again before trusting it.
          const matches=entry.digest?await exclusive(()=>existingMatches(entry.destination,entry.size,async()=>entry.digest!,transfer.root,trusting(run.index!.hinted,options.paused?.checked),signal),[entry.destination],signal):undefined;
          log('detailed','exec','preflight',{source:entry.source,destination:entry.destination,decision:matches===true?'skip':'copy',reason:matches===true?'destination already holds this checksum':entry.digest?'no matching file at the destination':'no checksum planned'});
          // A file found elsewhere under older rules is never copied: if it changed since planning, the whole family waits for a retry.
          if(entry.routed!==undefined&&matches!==true)throw new Error(`Destination changed after copy preparation; retry: ${entry.destination}`);
          if(matches!==true)run.pending.add(entry.id);
          checked++;existing(path.basename(entry.source));
        }
      } catch(error) { if(isAbort(error))throw error; fail(run,batch,error); }
      checked=transfer.entries.length;existing('');
      report(run);
      // Files already verified at their destination need no copy and count as done.
      // A direct destination counts such a file only when its own pass has confirmed it (finished or found present).
      if(!run.direct)for(const batch of run.batches)if(!batch.failed)for(const entry of batch.family)if(!run.pending.has(entry.id)){run.counted.add(entry.id);run.completed++;}
    } catch(error) { if(isAbort(error))throw error; run.error=toError(error); }
    // Direct destinations: each family is written to its final names, checked and finished in place.
    for(const [position,run] of runs.entries()) {
      if(run.error||!run.direct) continue;
      await mapPool(run.batches.filter(batch=>batch.mode==='direct'&&!batch.failed),DIRECT_WORKERS,async batch=>{
        checkAbort(signal);
        const hooks={bytes:(count:number)=>{run.bytes+=count;progress(position,path.basename(batch.family[0]!.source));},done:(entry:PlanEntry)=>{if(!run.counted.has(entry.id)){run.counted.add(entry.id);run.completed++;}progress(position,path.basename(entry.source));}};
        try { if(await directFamily(run,batch.family,options,signal,hooks)==='staged') batch.mode='staged'; }
        catch(error) { if(isAbort(error)) throw error; fail(run,batch,error); }
      });
      report(run);
    }
    // One read per source file, written to every destination still waiting for it.
    const order:string[]=[],seen=new Set<string>(),owners=runs.map(()=>new Map<string,{batch:Run['batches'][number];entry:PlanEntry}>());
    runs.forEach((run,position)=>{for(const batch of run.batches)for(const entry of batch.family){owners[position]!.set(entry.id,{batch,entry});if(!seen.has(entry.id)){seen.add(entry.id);order.push(entry.id);}}});
    // Several files stream at once (one each on a spinning disk), hiding each file's open,
    // receipt and sync latency behind the others' transfers.
    await mapPool(order,STREAM_CONCURRENCY,async id=>{
      checkAbort(signal);
      const targets:{run:Run;position:number;batch:Run['batches'][number];entry:PlanEntry}[]=[];
      runs.forEach((run,position)=>{if(run.error||!run.pending.has(id))return;const {batch,entry}=owners[position]!.get(id)!;if(!batch.failed&&batch.mode==='staged')targets.push({run,position,batch,entry});});
      if(!targets.length) return;
      // A copy staged before Pause and unchanged since is not copied again; it is verified below like the others.
      if(carried.size)for(const target of [...targets]){
        const {run,position,batch,entry}=target,kept=await keptStage(carried,run.transfer,entry,(line,issue)=>{if(issue)(run.result.warnings??=[]).push(issue);else run.result.errors.push(line);});
        if(!kept) continue;
        targets.splice(targets.indexOf(target),1);
        batch.staged.set(entry.id,kept);if(!batch.failed){run.counted.add(entry.id);run.completed++;}run.stagedBytes+=entry.size;run.bytes+=entry.size;progress(position,path.basename(entry.source));
      }
      if(!targets.length) return;
      const results=await stageMany(targets.map(({run,position,entry})=>({entry,transfer:run.transfer,recovery:run.recovery,onBytes:count=>{run.bytes+=count;progress(position,path.basename(entry.source));}})),signal);
      results.forEach((value,slot)=>{const {run,position,batch,entry}=targets[slot]!;if(value instanceof Error)fail(run,batch,value);else{batch.staged.set(entry.id,value);if(!batch.failed){run.counted.add(entry.id);run.completed++;}run.stagedBytes+=entry.size;progress(position,path.basename(entry.source));}});
    });
    for(const run of runs)report(run);
    // Destinations are verified one after another; within one, families run side by side and
    // their errors are reported in file order.
    for(const [position,run] of runs.entries()) {
      if(run.error){settled.add(position);onSettled?.(position);continue;}
      const {transfer,recovery,index,result}=run;
      // A direct destination with nothing staged is already finished.
      if(run.direct&&!run.batches.some(batch=>batch.mode==='staged')){report(run);await flushIndex(run.index!);settled.add(position);onSettled?.(position);continue;}
      run.phase='verifying';run.completed=0;run.counted.clear();
      for(const batch of run.batches)if(batch.mode==='direct'&&!batch.failed)for(const entry of batch.family){run.counted.add(entry.id);run.completed++;}
      progress(position,'');
      // Check all members of a family before publishing it. Publication then checks
      // inode/stat identity, avoiding another full staging hash.
      const check=async({family,staged}:Run['batches'][number])=>{
        const hashed=(file:string)=>(bytes:number)=>{run.hashedBytes+=bytes;progress(position,path.basename(file));};
        const verifiedSources=new Map<string,import('node:fs').BigIntStats>(),effective=new Map<string,PlanEntry>();
        for(const entry of family){
          await contained(entry.source,transfer.source);
          const temporary=staged.get(entry.id);
          if(temporary){
            if(entry.digest!==undefined&&temporary.streamDigest!==entry.digest)throw sourceChanged(entry);
            const streamed=temporary.streamDigest!;
            const before=await fs.lstat(temporary.file,{bigint:true});
            const verifying=performance.now();
            if(options.verify!==false&&await digest(temporary.file,signal,hashed(entry.source))!==streamed)throw new Error(`Staged file verification failed: ${entry.source}`);
            log('detailed','exec','verified',{source:entry.source,stage:temporary.file,bytes:entry.size,sha256:streamed,reread:options.verify!==false,hashMs:Math.round(performance.now()-verifying)});
            const after=await fs.lstat(temporary.file,{bigint:true});if(!sameStat(before,after))throw new Error(`Staged file changed: ${entry.source}`);
            temporary.verifiedStat=after;effective.set(entry.id,{...entry,digest:streamed});
          } else {
            // Preflight matched a planned checksum. It still describes the source
            // while the plan-time stat identity holds; otherwise hash it again.
            if(entry.digest===undefined)throw new Error(`Destination changed after copy preparation; retry: ${entry.destination}`);
            effective.set(entry.id,entry);
          }
          const before=await fs.lstat(entry.source,{bigint:true});
          if(temporary?!sameStat(temporary.sourceStat!,before):!(entry.sourceIdentity!==undefined&&statKey(before)===entry.sourceIdentity)&&await digest(entry.source,signal,hashed(entry.source))!==entry.digest)throw sourceChanged(entry);
          const after=await fs.lstat(entry.source,{bigint:true});if(!sameStat(before,after))throw sourceChanged(entry);
          verifiedSources.set(entry.id,after);
        }
        return {verifiedSources,members:family.map(entry=>effective.get(entry.id)!)};
      };
      // Several families are checked and published at once; each holds the lock only for the
      // paths it decides about, so families filed apart publish side by side.
      await mapPool(run.batches,STREAM_CONCURRENCY,async batch=>{
        if(batch.mode==='direct') return;
        const {family,staged,failed}=batch;
        checkAbort(signal);
        const published:{file:string;sha256:string;stat:import('node:fs').BigIntStats}[]=[],placed:{file:string;stat:import('node:fs').BigIntStats}[]=[];
        // What each member came to, reported after the stages are removed: also the members done before a later one failed or Stop arrived.
        const outcomes:{entry:PlanEntry;destination:string;disposition:FileOutcome['disposition'];verification:FileOutcome['verification'];bound?:import('node:fs').BigIntStats}[]=[];
        let stopped:unknown;
        if(!failed)try{
          const {verifiedSources,members}=await check(batch),known:Resolve=async entry=>entry.digest!;
          // A destination taken meanwhile sends the family to a conflict folder: then it gives
          // up its hold on the exact paths and decides again holding the whole folder.
          const exact=await familyPaths(members);
          const decide=(keys:string[])=>exclusive(async()=>{
            checkAbort(signal);await rootUnchanged(transfer.root,transfer.rootIdentity);
            const outside=(items:{destination:string}[])=>keys===exact&&items.some(item=>!keys.includes(item.destination));
            // Allocation and the final duplicate check decide together under this lock: a file
            // the first read is not read again by the second while its stat is unchanged.
            const checks=trusting(index!.section(),options.paused?.checked);
            let allocated=await allocate(members,transfer.root,new Map(),recovery,known,checks,signal,true,headsDiffer(signal));
            if(outside(allocated))throw WIDEN;
            for(let i=0;i<allocated.length;){
              checkAbort(signal);const item=allocated[i]!,entry=item.entry;
              await contained(entry.source,transfer.source);await rootUnchanged(transfer.root,transfer.rootIdentity);
              if(!sameStat(verifiedSources.get(entry.id)!,await fs.lstat(entry.source,{bigint:true})))throw sourceChanged(entry);
              if(await existingMatches(item.destination,entry.size,async()=>entry.digest!,transfer.root,checks,signal)===true){log('detailed','exec','already-present',{source:entry.source,destination:item.destination,sha256:entry.digest});await settlePresent(run,entry,item.destination,entry.digest!,signal,()=>{outcomes.push({entry,destination:item.destination,disposition:entry.routed!==undefined?'routed':'existing',verification:'content-verified'});});i++;continue;}
              const temporary=staged.get(entry.id);
              // Do not silently restart copying inside validation if an external
              // writer removes a duplicate after preflight; a fresh retry is safe.
              if(!temporary)throw new Error(`Destination changed after copy preparation; retry: ${item.destination}`);
              if(run.appleDouble)await run.appleDouble.noteExisting(item.destination);
              try{const bound=await publish(temporary,item.destination,entry,transfer,options,recovery,signal,bytes=>{run.hashedBytes+=bytes;progress(position,path.basename(entry.source));});if(bound!==temporary.verifiedStat)run.publishCopy=true;
                // Without verification the stage was never read back: nothing may cache these bytes as known.
                const verification=options.verify!==false?'content-verified':'stream-only';
                if(bound&&verification==='content-verified')published.push({file:item.destination,sha256:entry.digest!,stat:bound});
                outcomes.push({entry,destination:item.destination,disposition:'published',verification,...(bound&&verification==='content-verified'?{bound}:{})});
                if(run.appleDouble){const now=await fs.lstat(item.destination,{bigint:true}).catch(()=>undefined);if(now?.isFile())placed.push({file:item.destination,stat:now});}result.copied++;i++;}
              catch(error){if(code(error)==='EEXIST'&&published.length===0&&i===0){allocated=await allocate(members,transfer.root,new Map(),recovery,known,checks,signal,true,headsDiffer(signal));if(outside(allocated))throw WIDEN;continue;}throw error;}
            }
          },keys,signal);
          try { await decide(exact??familyFolders(members)); }
          catch(error) { if(error!==WIDEN) throw error; await decide(familyFolders(members)); }
          run.completed+=family.length;
        }catch(error){if(isAbort(error))stopped=error;else{run.failed+=family.length;batch.errors.push(`${path.basename(family[0]!.source)}: ${message(error)}`);log('normal','exec','file-failed',{source:family[0]!.source,files:family.length,error});}}
        const identities=new Map<string,string>();
        // Paused: the members not yet published keep their staged copies for Continue (removed in the end below if they cannot be kept).
        const settledIds=new Set(outcomes.map(item=>item.entry.id)),keeping=stopped!==undefined&&!!options.paused;
        await exclusive(async()=>{
          for(const [id,temporary] of staged)if(!keeping||settledIds.has(id)){await cleanStage(temporary,transfer.root,'lazy',(line,issue)=>{if(issue)(run.result.warnings??=[]).push(issue);else batch.errors.push(line);});}
          // Unlinking a hard-linked stage moves the published file's ctime. Index it
          // afterwards, and only while it is still the inode and bytes just published.
          for(const item of published){const now=await fs.lstat(item.file,{bigint:true}).catch(()=>undefined);if(now?.isFile()&&sameFileIgnoringCtime(now,item.stat)){index!.remember(item.file,item.sha256,now);if(provable(now))identities.set(item.file,statKey(now));}}
          for(const item of outcomes)if(item.disposition!=='published'){const known=await vouched(index!,item.destination,item.entry.digest!);if(known)identities.set(item.destination,known);}
          // What this job has verified at the destination, for a later Continue: published here or found here, as it is now.
          if(options.paused)for(const item of outcomes){const now=await fs.lstat(item.destination,{bigint:true}).catch(()=>undefined),bound=published.find(file=>file.file===item.destination);if(now?.isFile()&&(!bound||sameFileIgnoringCtime(now,bound.stat))&&(item.disposition!=='published'||bound))options.paused.checked.set(pathKey(item.destination),{sha256:item.entry.digest!,stat:full(now),source:item.entry.source,...(item.entry.sourceIdentity!==undefined?{sourceIdentity:item.entry.sourceIdentity}:{})});}
          // After the last write, timestamps, sync and the staged copy's removal: the "._" beside each file just published, while it is still that file.
          if(run.appleDouble)for(const item of placed)await run.appleDouble.besideFile(item.file,transfer.root,now=>sameFileIgnoringCtime(now,item.stat));
        },[...[...staged.values()].map(temporary=>temporary.file),...published.map(item=>item.file),...placed.map(item=>item.file)]);
        for(const item of outcomes)run.emit(outcomeOf(run,item.entry,item.destination,item.entry.digest!,item.disposition,item.verification,identities.get(item.destination)));
        if(!batch.failed)run.verifiedBytes+=family.reduce((sum,entry)=>sum+(staged.has(entry.id)?entry.size:0),0);
        if(keeping)for(const id of settledIds)staged.delete(id);else staged.clear();
        if(stopped)throw stopped;
        progress(position,path.basename(family[family.length-1]!.source));
      });
      report(run);
      await flushIndex(index!);
      settled.add(position);onSettled?.(position);
    }
  } finally {
    // After Stop every file staged so far is removed: many at once, each folder synchronized
    // once rather than once per file, so stopping during verification returns promptly.
    // Paused: copies staged and not yet verified are kept for Continue (only a single-link file, never one already linked into place),
    // and so are the kept copies this run did not reach. Otherwise those are removed too.
    const keep=signal?.aborted&&options.paused;
    if(keep)for(const [key,item] of carried)keep.stages.set(key,item);
    else await removeKept([...carried.values()]).catch(()=>{});
    carried.clear();
    for(const run of runs) {
      let stages=run.batches.flatMap(batch=>[...batch.staged.values()]);
      if(keep){
        const kept=new Set<Staged>();
        for(const batch of run.batches)if(!batch.failed)for(const [id,staged] of batch.staged){
          const entry=batch.family.find(member=>member.id===id)!,now=await fs.lstat(staged.file,{bigint:true}).catch(()=>undefined);
          if(!now?.isFile()||now.nlink!==1n||!staged.streamDigest||!staged.sourceStat) continue;
          keep.stages.set(keptKey(run.transfer.root,entry),{staged,stat:now,root:run.transfer.root,destination:entry.destination});kept.add(staged);
        }
        log('normal','exec','paused-stages-kept',{root:run.transfer.root,kept:kept.size});
        stages=stages.filter(staged=>!kept.has(staged));
      }
      await exclusive(async()=>{
        await mapPool(stages,16,temporary=>cleanStage(temporary,run.transfer.root,false,(line,issue)=>{if(issue)(run.result.warnings??=[]).push(issue);else run.result.errors.push(line);}));
        for(const folder of new Set(stages.map(temporary=>path.dirname(temporary.file))))await syncDirectory(folder).catch(()=>{});
      // Keyed by the staging folder and the folders the stages were published into: unlinking a stage still linked to its published file changes that file.
      },[...new Set(stages.flatMap(temporary=>[path.dirname(temporary.file),temporary.target]))]);
    }
    // Files were published: the session's listing of the library is out of date.
    for(const run of runs) if(run.index) run.index.listing=undefined;
    for(const run of runs) if(run.index) await flushIndex(run.index);
    // Receipt removals marked lazily are flushed before the job reports back.
    await flushFolders();
    // The "._" files macOS made for the folders and records this import created; never throws.
    for(const run of runs) if(run.appleDouble) await run.appleDouble.own([run.transfer.root],signal);
    runs.forEach((_run,position)=>{if(!settled.has(position))onSettled?.(position);});
  }
  checkAbort(signal);
  return runs.map(run=>run.error??run.result);
}
export async function executeReorganization(transfer:TransferPlan,signal?:AbortSignal,onProgress?:(progress:Progress)=>void,options:{keepSourceFolders?:boolean;/** After a clean run, remove the confirmed duplicates kept in recovery storage. */releaseDuplicates?:boolean;/** Remove macOS "._" files beside moved files and in the library (see appledouble.ts). */removeAppleDouble?:boolean}={}):Promise<import('./recovery').ReorganizationResult> {
  const review=reorganizationReviews.get(transfer),scope=reorganizationScopes.get(transfer);
  if(!review || !scope || scope.source!==transfer.source || scope.root!==transfer.root || scope.rootIdentity!==transfer.rootIdentity || (transfer.source!==transfer.root && !beneath(transfer.root,transfer.source)) || review.size!==transfer.entries.length || transfer.entries.some(entry=>{
    const original=review.get(entry.id);
    return !original || original.source!==entry.source || original.destination!==entry.destination || original.digest!==entry.digest || original.captureTimeMs!==entry.captureTimeMs;
  })) throw new Error('Reorganization requires the unchanged in-memory library plan shown during review.');
  if(transfer.entries.some(entry=>!entry.digest)) throw new Error('Reorganization requires checksums for every reviewed file.');
  const index=await destinationIndex(transfer.root,transfer.rootIdentity);
  const result=await exclusive(async()=>{
    checkAbort(signal);await rootUnchanged(transfer.root,transfer.rootIdentity);await rootUnchanged(transfer.source,scope.sourceIdentity);
    const entries:OrganizationEntry[]=[],reservations=new Map<string,PlanEntry>(),recovery:RecoveryIndex=new Map();
    for(const family of groups(transfer.entries)) for(const allocated of await allocate(family,transfer.root,reservations,recovery,async entry=>entry.digest!,index,signal)) {
      const entry=allocated.entry,original=review.get(entry.id)!;
      entries.push({captureTimeMs:entry.captureTimeMs,source:entry.source,destination:allocated.destination,digest:entry.digest!,size:entry.size,stat:original.stat,
        move:allocated.destination===original.destination && pathKey(entry.source)!==pathKey(allocated.destination)});
    }
    // Refused before anything is dropped: a refused organize keeps the cached checksums.
    await refuseOldRecords(transfer.root,...(scope.libraries??[]));
    // Organization renames files; drop the cached checksums for this library.
    index.clear();
    return beginOrganization(transfer,entries,signal,onProgress,{keepFolders:options.keepSourceFolders,libraries:scope.libraries,folders:scope.folders,releaseDuplicates:options.releaseDuplicates,...(options.removeAppleDouble?{appleDouble:appleDoubleCleaner()}:{})});
  });
  await flushIndex(index);
  return result;
}
