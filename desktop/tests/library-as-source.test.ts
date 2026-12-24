/** A library reached by a second path is never taken for a source with copies of its own: nothing of it is deleted, and an
 * import from it is refused or leaves it out. Real copies are still deleted from a source as before. */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {plan,configureOrganizationRecovery} from '../core/index';
import {executeDestinations,type DestinationOutcome} from '../core/destinations';
import {deleteOriginals,libraryDuplicates,measureOriginals,verifiedOriginals,type VerifiedOriginal} from '../core/originals';
import {digest} from '../core/paths';
import {destinationEntries} from '../core/allocation';
import type {Metadata} from '../shared';
import {temporary,put} from './fixtures/edge';
import {secondMount,type See} from './fixtures/second-mount';

configureOrganizationRecovery('fixture-only-host-recovery-secret-32bytes');
const options={backup:false as const,template:'{year}/{yyyymm}/{camera}',layout:'format' as const,unknownRules:{}};
const metadata=async():Promise<Metadata>=>({camera:'Sony',date:'2024-02-03T12:00:00Z',fields:{}});
const filed=['A.JPG','B.JPG'].map(name=>path.join('2024','202402','Sony','JPEG',name));
const purposes=['duplicates','originals'] as const;
const shot=new Date('2024-02-03T12:00:00Z');
const left=async(library:string)=>(await Promise.all(filed.map(file=>fs.lstat(path.join(library,file)).then(()=>1,()=>0)))).reduce<number>((sum,one)=>sum+one,0);

/** nas/user/photobackup holds the only copy of two photos; homes/ is nas/ through another mount. */
async function shared(t:test.TestContext,see:See) {
 const base=await temporary(t,'library-as-source-'),nas=path.join(base,'nas'),homes=path.join(base,'homes'),library=path.join(nas,'user','photobackup');
 for(const file of filed){await put(path.join(library,file),`only copy of ${path.basename(file)}`);await fs.utimes(path.join(library,file),shot,shot);}
 await secondMount(t,homes,nas,see);
 return {base,library,homes,source:path.join(homes,'user')};
}
/** Each photo of `folder` with the library file of the same place, as an import that found it there would list it. */
const pairs=(folder:string,library:string)=>Promise.all(filed.map(async file=>{const copy=path.join(library,file);return {source:path.join(folder,file),size:Number((await fs.stat(copy)).size),sha256:await digest(copy),destinations:[copy]} satisfies VerifiedOriginal;}));
async function importFrom(source:string,library:string) {
 const {plans}=await plan(source,[library],options,metadata),outcomes=new Map<string,DestinationOutcome[]>();
 await executeDestinations(plans,{signal:new AbortController().signal,reorganize:false,progress(){},settled(){},validate:async()=>{},onFileOutcome:outcome=>{outcomes.set(outcome.source,[...(outcomes.get(outcome.source)??[]),outcome]);}});
 return {plans,outcomes};
}

const mounts:Record<string,See>={
 'one folder by two paths (a bind mount)':{},
 'two mounts of one share, each with its own device number':{dev:stat=>stat.dev+1n},
 'a second mount that makes its file numbers up':{dev:stat=>stat.dev+1n,ino:stat=>stat.ino+7_000_000n},
 'a second mount without file numbers or change times':{dev:stat=>stat.dev+1n,ino:()=>0n,ctimeNs:stat=>stat.mtimeNs},
 'a second mount that makes its file numbers up and has no change times':{dev:stat=>stat.dev+1n,ino:stat=>stat.ino+7_000_000n,ctimeNs:stat=>stat.mtimeNs},
};
for(const [name,see] of Object.entries(mounts)) {
 test(`deleting from the source never deletes the library itself: ${name}`,async t=>{
  const {library,source}=await shared(t,see);
  // The deletion by itself, whatever led to it: each file is offered as a copy of itself.
  const files=await pairs(path.join(source,'photobackup'),library);
  for(const purpose of purposes) {
   const result=await deleteOriginals(source,files,{purpose});
   assert.equal(await left(library),2,`${purpose}: the library keeps its files`);
   assert.deepEqual([result.deleted,result.kept.map(item=>item.reason),result.folders],[[],['not-separate','not-separate'],0]);
  }
  assert.deepEqual(await measureOriginals(source,files),{files:0,bytes:0,kept:2},'and none is counted in the confirmation');
 });
 test(`an import whose source holds the library by another path loses nothing, from review to deletion: ${name}`,async t=>{
  const {library,source}=await shared(t,see);
  const {plans,outcomes}=await importFrom(source,library);
  for(const files of [libraryDuplicates(outcomes,plans),verifiedOriginals(outcomes,plans).files]) await deleteOriginals(source,files,{purpose:'duplicates'});
  assert.equal(await left(library),2);
 });
}

for(const name of ['one folder by two paths (a bind mount)','two mounts of one share, each with its own device number']) {
 test(`a library reached by another path is not imported into itself: ${name}`,async t=>{
  const {library,source}=await shared(t,mounts[name]!);
  await put(path.join(library,'..','new','C.JPG'),'not in the library yet');
  const {plans}=await plan(source,[library],options,metadata);
  assert.deepEqual(plans.flatMap(destinationEntries).map(entry=>path.relative(source,entry.source)),[path.join('new','C.JPG')],'the library is left out of a source holding it, and the rest is imported');
  const refused={key:'error.alreadyInBackup'};
  await assert.rejects(plan(path.join(source,'photobackup'),[library],options,metadata),refused,'the library itself');
  await assert.rejects(plan(path.join(source,'photobackup','2024'),[library],options,metadata),refused,'a folder of the library');
 });
}

test('a hard link to the library file is kept: it is the same file under another name',async t=>{
 const base=await temporary(t,'library-as-source-link-'),library=path.join(base,'library'),source=path.join(base,'source');
 for(const file of filed){await put(path.join(library,file),'one file');await fs.mkdir(path.dirname(path.join(source,file)),{recursive:true});await fs.link(path.join(library,file),path.join(source,file));}
 const result=await deleteOriginals(source,await pairs(source,library));
 assert.deepEqual(result.kept.map(item=>item.reason),['not-separate','not-separate']);
});

/** Two real copies: `source` on a mount seen as `see` says, `library` on this disk. */
async function copies(t:test.TestContext,see?:See) {
 const base=await temporary(t,'library-as-source-copies-'),library=path.join(base,'library'),disk=path.join(base,'disk'),source=path.join(base,'mounted');
 for(const file of filed)for(const root of [library,disk]){await put(path.join(root,file),`photo ${path.basename(file)}`);await fs.utimes(path.join(root,file),shot,shot);}
 if(see) await secondMount(t,source,disk,see);
 return {library,disk,source:see?source:disk};
}
const hour=3_600_000_000_000n;
test('real copies are still deleted from the source: on one disk, and on a mount whose change times tell them apart',async t=>{
 for(const see of [undefined,{dev:(stat:{dev:bigint})=>stat.dev+1n,ino:(stat:{ino:bigint})=>stat.ino+7_000_000n,ctimeNs:(stat:{ctimeNs:bigint})=>stat.ctimeNs-hour} as See]) for(const purpose of purposes) await t.test(`${see?'mount':'disk'}, ${purpose}`,async t=>{
  const {library,disk,source}=await copies(t,see),files=await pairs(source,library);
  assert.equal((await measureOriginals(source,files)).files,2);
  assert.equal((await deleteOriginals(source,files,{purpose})).deleted.length,2);
  assert.deepEqual([await left(library),await left(disk)],[2,0]);
 });
});

test('copies on a mount that gives no proof stay, unless this import made the copy and the source is unchanged since',async t=>{
 const {library,disk,source}=await copies(t,{dev:stat=>stat.dev+1n,ino:stat=>stat.ino+7_000_000n,ctimeNs:stat=>stat.mtimeNs});
 const found=await deleteOriginals(source,await pairs(source,library));
 assert.deepEqual(found.kept.map(item=>item.reason),['not-separate','not-separate']);
 // An import into an empty library makes the copies itself: under free names, while the source's files had theirs.
 await fs.rm(path.join(library,'2024'),{recursive:true});
 const {plans,outcomes}=await importFrom(source,library),{files}=verifiedOriginals(outcomes,plans);
 assert.deepEqual(files.map(file=>file.published),files.map(file=>file.destinations));
 const later=new Date(shot.getTime()+60_000);
 await fs.utimes(path.join(disk,filed[1]!),later,later);
 const made=await deleteOriginals(source,files);
 assert.deepEqual(made.deleted.map(item=>path.basename(item.source)),['A.JPG']);
 assert.deepEqual(made.kept.map(item=>[path.basename(item.source),item.reason]),[['B.JPG','not-separate']],'a source touched since the import has to be told apart again');
 assert.equal(await left(library),2);
});
