import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {plan,execute,configureOrganizationRecovery,edgesAgree,sameCapture,type FileOutcome} from '../core';
import {dropDestinationIndexes} from '../core/destination-index';
import {executeDestinations} from '../core/destinations';
import type {DuplicateExif,Metadata} from '../shared';

configureOrganizationRecovery('quick-match-fixture-host-authentication-secret-32bytes');
const SIZE=300*1024;
const base={backup:false as const,template:'{year}/{yyyymm}/{camera}',layout:'flat' as const,unknownRules:{},quickMatch:true,quickSpotCheck:0};
const shot=(name:string):DuplicateExif=>({date:'2024:02:03 12:00:00.120',camera:'Sony A7',serial:'4711',shutterCount:String(name.length*100)});
/** Every file reads as the same Sony shot of its name, unless `fingerprints` gives a path its own. */
const metadataWith=(fingerprints:Map<string,DuplicateExif|undefined>=new Map())=>async(file:string):Promise<Metadata>=>{
 const fingerprint=fingerprints.has(file)?fingerprints.get(file):shot(path.basename(file));
 return {camera:'Sony A7',date:'2024-02-03T12:00:00Z',fields:{},...(fingerprint?{fingerprint}:{})};
};
const bytes=(seed:number,size=SIZE)=>{const data=Buffer.alloc(size);for(let i=0;i<size;i++)data[i]=(i*7+seed)%251;return data;};
async function fixture(t:test.TestContext){
 dropDestinationIndexes();
 const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'quick-match-')));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const source=path.join(dir,'source'),root=path.join(dir,'backup');await fs.mkdir(source);await fs.mkdir(root);
 const put=async(file:string,data:Buffer)=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,data);return file;};
 return {source,root,put,filed:(name:string)=>path.join(root,'2024/202402/Sony A7',name)};
}

test('a file already in the backup with the same name, size, capture EXIF and ends is skipped by quick match, without a checksum',async t=>{
 const f=await fixture(t),data=bytes(1);
 await f.put(path.join(f.source,'A.JPG'),data);await f.put(f.filed('A.JPG'),data);
 const {plans}=await plan(f.source,[f.root],base,metadataWith());
 const [entry]=plans[0]!.entries;
 assert.equal(entry!.skip,true);assert.equal(entry!.quick,true);assert.equal(entry!.digest,undefined);
 const outcomes:FileOutcome[]=[];
 const result=await execute(plans[0]!,undefined,undefined,{onFileOutcome:outcome=>outcomes.push(outcome)});
 assert.deepEqual(result.errors,[]);assert.equal(result.copied,0);assert.equal(result.skipped,1);
 assert.equal(result.quick,1,'counted apart, so the import is never called verified');
 // Never reported as content-verified: nothing downstream may treat it as proven (deleting originals, remembered checksums).
 assert.deepEqual(outcomes,[]);
});

test('quick match off compares by SHA-256 as before',async t=>{
 const f=await fixture(t),data=bytes(2);
 await f.put(path.join(f.source,'A.JPG'),data);await f.put(f.filed('A.JPG'),data);
 const {plans}=await plan(f.source,[f.root],{...base,quickMatch:false},metadataWith());
 const [entry]=plans[0]!.entries;
 assert.equal(entry!.skip,true);assert.equal(entry!.quick,undefined);assert.ok(entry!.digest);
 const result=await execute(plans[0]!);
 assert.equal(result.skipped,1);assert.equal(result.quick,undefined,'read in full: nothing to set apart');
});

test('a difference only in the middle passes quick match, and a spot check catches it',async t=>{
 const f=await fixture(t),data=bytes(3),damaged=Buffer.from(data);damaged[SIZE/2]^=0xff;
 await f.put(path.join(f.source,'A.JPG'),data);await f.put(f.filed('A.JPG'),damaged);
 const quick=await plan(f.source,[f.root],base,metadataWith());
 assert.equal(quick.plans[0]!.entries[0]!.quick,true,'the documented limit of quick match: only the ends are read');
 dropDestinationIndexes();
 const checked=await plan(f.source,[f.root],{...base,quickSpotCheck:1},metadataWith());
 const [entry]=checked.plans[0]!.entries;
 assert.equal(entry!.skip,false);assert.equal(entry!.quick,undefined);assert.notEqual(entry!.destination,f.filed('A.JPG'));
});

test('different capture EXIF, a missing capture time or a small file falls back to SHA-256',async t=>{
 const f=await fixture(t),big=bytes(4),other=bytes(5),small=bytes(6,64*1024);
 await f.put(path.join(f.source,'A.JPG'),big);const backupA=await f.put(f.filed('A.JPG'),big);
 await f.put(path.join(f.source,'B.JPG'),other);await f.put(f.filed('B.JPG'),other);
 await f.put(path.join(f.source,'C.JPG'),small);await f.put(f.filed('C.JPG'),small);
 const fingerprints=new Map<string,DuplicateExif|undefined>([[backupA,{...shot('A.JPG'),serial:'9999'}],[path.join(f.source,'B.JPG'),undefined]]);
 const {plans}=await plan(f.source,[f.root],base,metadataWith(fingerprints));
 const entries=new Map(plans[0]!.entries.map(entry=>[path.basename(entry.source),entry]));
 for(const name of ['A.JPG','B.JPG','C.JPG']){
  const entry=entries.get(name)!;
  assert.equal(entry.skip,true,name);assert.equal(entry.quick,undefined,name);assert.ok(entry.digest,name);
 }
});

test('a family is quick-matched only whole: a RAW whose JPG is missing from the backup is read in full',async t=>{
 const f=await fixture(t),raw=bytes(7),jpg=bytes(8);
 await f.put(path.join(f.source,'A.ARW'),raw);await f.put(path.join(f.source,'A.JPG'),jpg);await f.put(f.filed('A.ARW'),raw);
 const {plans}=await plan(f.source,[f.root],base,metadataWith());
 const entries=new Map(plans[0]!.entries.map(entry=>[path.basename(entry.source),entry]));
 assert.equal(entries.get('A.ARW')!.skip,true);assert.equal(entries.get('A.ARW')!.quick,undefined);assert.ok(entries.get('A.ARW')!.digest);
 assert.equal(entries.get('A.JPG')!.skip,false);
});

test('the copy checks a quick match again and retries the family when the backup file changed since planning',async t=>{
 const f=await fixture(t),data=bytes(9);
 await f.put(path.join(f.source,'A.JPG'),data);const backup=await f.put(f.filed('A.JPG'),data);
 const {plans}=await plan(f.source,[f.root],base,metadataWith());
 assert.equal(plans[0]!.entries[0]!.quick,true);
 const changed=Buffer.from(data);changed[SIZE-1]^=0xff;await fs.writeFile(backup,changed);
 const result=await execute(plans[0]!);
 assert.equal(result.copied,0);assert.equal(result.skipped,0);
 assert.equal(result.errors.length,1);assert.match(result.errors[0]!,/retry/);
 assert.deepEqual(await fs.readFile(backup),changed,'nothing was written over the backup file');
});

/** Runs the plans as the app does, over every destination. */
const run=(plans:Parameters<typeof executeDestinations>[0])=>executeDestinations(plans,{signal:new AbortController().signal,reorganize:false,verify:true,validate:async()=>{},progress:()=>{},settled:()=>{}});
test('a damaged backup copy that quick match accepts is counted apart, beside files copied or read in full, at every destination',async t=>{
 const f=await fixture(t),second=path.join(path.dirname(f.root),'backup-2');await fs.mkdir(second);
 const data=bytes(12),damaged=Buffer.from(data);damaged.fill(0,140*1024,160*1024);
 const small=bytes(13,64*1024);
 await f.put(path.join(f.source,'A.JPG'),data);await f.put(path.join(f.source,'B.JPG'),bytes(14));await f.put(path.join(f.source,'C.JPG'),small);
 for(const root of [f.root,second]){await f.put(path.join(root,'2024/202402/Sony A7/A.JPG'),damaged);await f.put(path.join(root,'2024/202402/Sony A7/C.JPG'),small);}
 const {plans}=await plan(f.source,[f.root,second],base,metadataWith());
 const result=await run(plans);
 assert.deepEqual(result.errors,[]);
 assert.deepEqual({copied:result.copied,skipped:result.skipped,quick:result.quick},{copied:2,skipped:4,quick:2},'B copied twice, C read in full twice, A only matched twice');
});

test('importing once with quick match off settles it: the files are read in full, and later imports know their checksums',async t=>{
 const f=await fixture(t),data=bytes(15);
 await f.put(path.join(f.source,'A.JPG'),data);await f.put(f.filed('A.JPG'),data);
 const imported=async(quickMatch:boolean)=>{const {plans}=await plan(f.source,[f.root],{...base,quickMatch},metadataWith());return (await run(plans)).quick;};
 assert.equal(await imported(true),1);
 assert.equal(await imported(true),1,'a quick match proves nothing for the next import');
 assert.equal(await imported(false),undefined);
 assert.equal(await imported(true),undefined,'compared with the checksum read before');
});

test('edgesAgree and sameCapture decide only what they can',async t=>{
 const f=await fixture(t),data=bytes(10);
 const a=await f.put(path.join(f.source,'a'),data),b=await f.put(path.join(f.source,'b'),data);
 assert.equal(await edgesAgree(a,b,SIZE),true);
 const tail=Buffer.from(data);tail[SIZE-10]^=1;await fs.writeFile(b,tail);
 assert.equal(await edgesAgree(a,b,SIZE),false);
 assert.equal(await edgesAgree(a,b,SIZE+1),false,'a file that no longer has the planned size');
 const small=await f.put(path.join(f.source,'small'),bytes(11,128*1024));
 assert.equal(await edgesAgree(small,small,128*1024),undefined);
 assert.equal(sameCapture(shot('x'),shot('x')),true);
 assert.equal(sameCapture(shot('x'),{...shot('x'),lens:'FE 24-70'}),false);
 assert.equal(sameCapture({camera:'Sony A7'},{camera:'Sony A7'}),false,'no capture time, no quick match');
});
