import type { BigIntStats } from 'node:fs';
import { stat } from 'node:fs/promises';
import { mountedVolumes, volumeOf, type MountedVolume } from '../platform/volumes';
import { driveFormat } from './drive-formats';
import { unreliableIno } from './paths';

/** A path as it was just looked at. */
export interface Looked {path:string;stat:Pick<BigIntStats,'dev'|'ino'|'size'|'mtimeNs'|'ctimeNs'>;}

/** The coarsest step any file system stores a time in (FAT): closer than this, two times may be one, seen through two mounts. */
const TIME_STEP=2_000_000_000n;
const near=(a:bigint,b:bigint)=>(a>b?a-b:b-a)<=TIME_STEP;
/** A change time of its own, not the modified time repeated (exFAT, AFP, SFTP and some NAS shares have nothing else to give). */
const hasChangeTime=({stat}:Looked)=>stat.ctimeNs>0n&&!near(stat.ctimeNs,stat.mtimeNs);

/** The folders whose device numbers the files of the volume at `mount` have. Windows and Linux give a volume's files the number of
 * its root; macOS shows the startup disk's files (/Users, /private) under '/' from a second volume with a number of its own. */
export const diskRoots=(mount:string,platform:NodeJS.Platform=process.platform):string[]=>platform==='darwin'&&mount==='/'?[mount,'/System/Volumes/Data']:[mount];

/** Whether two paths lead to two files or to one. One folder can be reached by two paths that no path comparison sees through:
 * two shares of one NAS folder, one share mounted twice, a bind mount, a drive this computer also shares. A file found "in the
 * backup" may then be the very file it is compared with, and deleting it deletes the backup.
 *
 * Device and file number settle it on this computer's own disks. A network or FUSE mount has a device number of its own per
 * mount and may make its file numbers up, so there only a change time each side really keeps can tell two files apart: a copy
 * never has its original's, and copying the dates does not copy it. One instance serves one run: drives are listed once, and
 * only when the numbers and times leave a doubt. */
export class FileIdentity {
  private listed?:Promise<MountedVolume[]>;
  private readonly devices=new Map<string,Promise<bigint[]>>();
  constructor(private readonly volumes:()=>Promise<MountedVolume[]>=mountedVolumes,private readonly deviceOf=async(root:string)=>(await stat(root,{bigint:true})).dev) {}
  /** True only when `a` and `b` are proven to be two files; a doubt is false, so whoever deletes keeps the file. Compare stats
   * taken after both files were read: opening a file on a network share brings its remembered times up to date. */
  async separate(a:Looked,b:Looked):Promise<boolean> {
    const sameNumber=a.stat.ino===b.stat.ino,sameDevice=a.stat.dev===b.stat.dev;
    if(sameDevice&&sameNumber) return false;
    if(!sameNumber&&hasChangeTime(a)&&hasChangeTime(b)&&!near(a.stat.ctimeNs,b.stat.ctimeNs)) return true;
    if(!await this.bothOnDisks(a,b)) return false;
    return !sameDevice||!unreliableIno(a.stat)&&!unreliableIno(b.stat);
  }
  /** True when `a` and `b` are recognizably one folder. Only for leaving a library out of its own import: a folder this
   * misses is still covered by `separate` before anything is deleted. */
  async sameFolder(a:Looked,b:Looked):Promise<boolean> {
    if(a.stat.ino!==b.stat.ino) return false;
    if(a.stat.dev===b.stat.dev&&a.stat.ino!==0n) return true;
    return a.stat.mtimeNs===b.stat.mtimeNs&&a.stat.ctimeNs===b.stat.ctimeNs&&!await this.bothOnDisks(a,b);
  }
  private async bothOnDisks(a:Looked,b:Looked):Promise<boolean> {return await this.onDisk(a)&&await this.onDisk(b);}
  /** On a disk the system lists as this computer's own. A network or FUSE mount is not listed, or not as a disk, and its path
   * then falls to the disk its mount folder is on: the device number shows that. */
  private async onDisk(looked:Looked):Promise<boolean> {
    this.listed??=this.volumes().catch(()=>[]);
    const volume=volumeOf(await this.listed,looked.path);
    if(!volume?.physicalId||driveFormat(volume.fsType)==='fuse') return false;
    let devices=this.devices.get(volume.path);
    if(!devices) {
      devices=Promise.all(diskRoots(volume.path).map(root=>this.deviceOf(root).then(dev=>[dev],()=>[]))).then(found=>found.flat());
      this.devices.set(volume.path,devices);
    }
    return (await devices).includes(looked.stat.dev);
  }
}
