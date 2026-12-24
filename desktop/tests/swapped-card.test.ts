import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {forgetUnmounted,mountedMedium,requireMedium,sameMedium,type MountedVolume} from '../platform/volumes';

interface Ended {phase:string;detail:{key:string};verified:string[];library:string[];}
const needsVolumes=process.platform==='win32'?'a card is known by its serial number on Windows, which needs a real volume for each':false;
/** What the app itself does when the card in the reader is changed (fixtures/main-process.ts). */
async function run(t:test.TestContext,scenario:string):Promise<Ended[]>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'swapped-card-')));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const {stdout}=await promisify(execFile)(process.execPath,['--import','tsx',path.join(import.meta.dirname,'fixtures','main-process.ts'),root,scenario],{timeout:120000});
 return JSON.parse(stdout.trim().split('\n').at(-1)!) as Ended[];
}
const cardA=['CARD-A_1.JPG','CARD-A_2.JPG','CARD-A_3.JPG'];

test('a card that waited in the queue is not imported from the card that took its place, and Retry imports it once it is back',{skip:needsVolumes},async t=>{
 const [swapped,back]=await run(t,'queued');
 assert.deepEqual(swapped,{phase:'error',detail:{key:'error.sourceDisconnected'},verified:[],library:[]});
 assert.equal(back!.phase,'complete');
 assert.deepEqual([back!.verified,back!.library],[['CARD-A'],cardA]);
});
test('a card changed while its import is planned: nothing is copied, and the job says why',{skip:needsVolumes},async t=>{
 assert.deepEqual(await run(t,'planning'),[{phase:'error',detail:{key:'error.sourceDisconnected'},verified:[],library:[]}]);
});
test('a card changed while its review is open: applying it copies nothing',{skip:needsVolumes},async t=>{
 assert.deepEqual(await run(t,'review'),[{phase:'error',detail:{key:'error.sourceDisconnected'},verified:[],library:[]}]);
});

test('a volume without a UUID is known by its mount only: another one is refused, and Retry takes what is there now',async()=>{
 const volume:MountedVolume={path:path.resolve('/media/card'),total:1000};
 const medium=(device:bigint,total=1000)=>mountedMedium(volume.path,[{...volume,total}],{platform:'linux',device:async()=>device});
 assert.equal(await medium(5n),await medium(5n));
 assert.notEqual(await medium(6n),await medium(5n));
 assert.notEqual(await medium(5n,2000),await medium(5n),'the same device number with another size');
 assert.equal(sameMedium(await medium(5n),await medium(6n)),true,'reconnecting changes it, so two mounts are not told apart');
 assert.equal(sameMedium('volume:A','volume:B'),false);assert.equal(sameMedium('volume:A','volume:A'),true);
 assert.equal(sameMedium('volume:A',undefined),false);assert.equal(sameMedium('serial:1','serial:2'),false);
 // Its path falls to the startup disk, which must not pass for the drive: Retry works once the drive is back.
 for(const platform of ['darwin','win32','linux'] as const)assert.equal(await mountedMedium(volume.path,[{path:path.parse(volume.path).root,volumeId:'STARTUP'}],{platform,device:async()=>{throw new Error('ENOENT');}}),undefined,'nothing mounted');
 assert.equal(sameMedium(undefined,'volume:A'),true);
});
test('an import goes on while its source is still there, and is refused when that cannot be shown',async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'medium-')));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const medium=await mountedMedium(root);assert.ok(medium);
 await requireMedium({path:root,medium});
 await requireMedium({path:'',medium:undefined});
 await assert.rejects(requireMedium({path:root,medium:'volume:another'}),{key:'error.sourceDisconnected'});
});
test('a mount that is gone is not remembered for the next card at the same place',()=>{
 const memory=new Map(['/','/Volumes/CARD','/Volumes/A006'].map(mount=>[mount,{fingerprint:'same',volume:{path:mount}}]));
 forgetUnmounted(['/Volumes/A006'],memory);
 assert.deepEqual([...memory.keys()],['/','/Volumes/A006']);
});
