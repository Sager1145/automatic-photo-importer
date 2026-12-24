import test from 'node:test';
import assert from 'node:assert/strict';
import {diskRoots,FileIdentity,type Looked} from '../core/file-identity';
import type {MountedVolume} from '../platform/volumes';
import {native} from './fixtures/os';

// Three disks and what the system says of them; anything else falls to the disk its mount folder is on, as a path lookup does.
const root=native('/'),disk=(name:string)=>native(`/disks/${name}`);
const volumes:MountedVolume[]=[{path:root,physicalId:'disk0',fsType:'apfs'},{path:disk('A'),physicalId:'disk4',fsType:'exfat'},{path:disk('B'),physicalId:'disk5',fsType:'exfat'},{path:disk('fuse'),physicalId:'disk6',fsType:'macfuse'},{path:disk('share')}];
const devices=new Map<string,bigint>([[root,1n],[disk('A'),4n],[disk('B'),5n],[disk('fuse'),6n],[disk('share'),7n]]);
const identity=(listed=volumes)=>new FileIdentity(async()=>listed,async at=>{const dev=devices.get(at);if(dev===undefined)throw new Error('not mounted');return dev;});
const shot=1_700_000_000_000_000_000n,second=1_000_000_000n;
/** An exFAT file by default: no change time of its own. */
const at=(place:string,dev:bigint,ino:bigint,times:Partial<Looked['stat']>={}):Looked=>({path:native(place),stat:{dev,ino,size:9n,mtimeNs:shot,ctimeNs:shot,...times}});

test('on this computer\'s own disks the device and file number settle it',async()=>{
 const one=at('/disks/A/x.JPG',4n,20n);
 assert.equal(await identity().separate(one,at('/disks/A/y.JPG',4n,21n)),true,'two files of one disk');
 assert.equal(await identity().separate(one,at('/again/x.JPG',4n,20n)),false,'one file, two paths');
 assert.equal(await identity().separate(one,at('/disks/B/x.JPG',5n,20n)),true,'two disks filled alike give the same file number to two files');
 assert.equal(await identity().separate(one,at('/disks/A/y.JPG',4n,2n**63n+5n)),false,'a number exFAT makes up for the moment proves nothing');
});

test('a network or FUSE mount is never taken for a disk, whatever its path falls to',async()=>{
 const library=at('/disks/A/x.JPG',4n,20n);
 for(const source of [at('/disks/share/x.JPG',7n,900n),at('/disks/fuse/x.JPG',6n,900n),at('/mnt/nas/x.JPG',42n,900n)]) assert.equal(await identity().separate(source,library),false,source.path);
 assert.equal(await identity([]).separate(at('/disks/B/x.JPG',5n,900n),library),false,'nor is anything when the drives cannot be listed');
 assert.equal(await new FileIdentity(async()=>{throw new Error('no list');}).separate(at('/disks/B/x.JPG',5n,900n),library),false);
});

test('off this computer\'s disks only two real, different change times prove two files',async()=>{
 const imported={ctimeNs:shot+1000n*second},earlier={ctimeNs:shot+500n*second};
 const separate=(a:Partial<Looked['stat']>,b:Partial<Looked['stat']>,ino=900n)=>identity().separate(at('/mnt/one/x.JPG',42n,20n,a),at('/mnt/two/x.JPG',43n,ino,b));
 assert.equal(await separate(earlier,imported),true);
 assert.equal(await separate(imported,imported),false,'one change time: one file, by two mounts with file numbers of their own');
 assert.equal(await separate(imported,{ctimeNs:imported.ctimeNs+second}),false,'or one rounded by another protocol');
 assert.equal(await separate({},imported),false,'a side that repeats the modified time says nothing');
 assert.equal(await separate({ctimeNs:0n},imported),false);
 assert.equal(await separate(earlier,imported,20n),false,'the same file number is one file');
});

test('a folder is recognized by another path, and roots of two disks are not one folder',async()=>{
 assert.equal(await identity().sameFolder(at('/disks/A/lib',4n,20n),at('/again/lib',4n,20n)),true);
 assert.equal(await identity().sameFolder(at('/mnt/one/lib',42n,20n),at('/mnt/two/lib',43n,20n)),true);
 assert.equal(await identity().sameFolder(at('/mnt/one/lib',42n,20n),at('/mnt/two/lib',43n,20n,{ctimeNs:shot+second})),false);
 // An exFAT root has a fixed number and no times.
 const bare={mtimeNs:0n,ctimeNs:0n};
 assert.equal(await identity().sameFolder(at('/disks/A',4n,1n,bare),at('/disks/B',5n,1n,bare)),false);
});

test('macOS keeps the startup disk\'s files on a second volume, with a device number of its own',()=>{
 assert.deepEqual(diskRoots('/','darwin'),['/','/System/Volumes/Data']);
 assert.deepEqual(diskRoots('/Volumes/A006','darwin'),['/Volumes/A006']);
 assert.deepEqual([diskRoots('/','linux'),diskRoots('C:\\','win32')],[['/'],['C:\\']]);
});
