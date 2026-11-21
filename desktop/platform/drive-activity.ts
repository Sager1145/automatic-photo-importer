import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { DestinationStatus, DriveActivity, Source } from '../shared';
import { RateMeter } from '../rate-meter';
import { volumeOf, type MountedVolume } from './volumes';

const exec = promisify(execFile);
/** Cumulative IOBlockStorageDriver "Statistics" of one block-storage driver (one physical disk).
 * `readNs`/`writeNs` are summed over concurrent requests (a service-time sum, not wall time), so a value above the elapsed
 * wall interval only means there was concurrency. `wallBusyNs`, when populated, is the kernel's or the sampler's estimate
 * of the time the disk actually had at least one request in flight — the honest "percent busy" numerator and the preferred
 * utilization source when both readings carry it. Linux reads it from `io_ticks` (field 13 of /proc/diskstats); Windows
 * derives it by subtracting `% Idle Time` from elapsed time; macOS synthesizes it by sub-sampling (`subSamples > 1`). */
export interface Counters {readBytes:number;writeBytes:number;readOps:number;writeOps:number;readNs:number;writeNs:number;wallBusyNs?:number;}
export const HISTORY_LENGTH = 60;
const MEDIA_RETRY_CAP = 300000;
/** disk6s2 -> disk6; undefined when the name is not a BSD disk name. */
export function wholeDisk(name:string|undefined):string|undefined {return name?.match(/^(disk\d+)(?:s\d+)*$/)?.[1];}
/** A volume's physical identity is one whole disk, or several joined with "+" (APFS container over a Fusion pair). */
export function wholeDisks(physicalId:string|undefined):string[] {
  return [...new Set((physicalId??'').replace(/^\/dev\//,'').split('+').map(wholeDisk).filter((disk):disk is string=>!!disk))];
}

/** Minimal property-list reader (XML) for the value types ioreg prints. */
export function parsePlist(xml:string):unknown {
  const token=/<(\/?)([A-Za-z]+)\s*(\/?)>([^<]*)/g;
  type Frame={kind:'dict';value:Record<string,unknown>;key?:string}|{kind:'array';value:unknown[]};
  const stack:Frame[]=[];let root:unknown;
  const put=(value:unknown)=>{
    const top=stack[stack.length-1];
    if(!top){root=value;return;}
    if(top.kind==='array')top.value.push(value);else if(top.key!==undefined){top.value[top.key]=value;top.key=undefined;}
  };
  const text=(raw:string)=>raw.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&');
  let match:RegExpExecArray|null;
  while((match=token.exec(xml))){
    const [,closing,tag,selfClosing,body]=match as unknown as [string,string,string,string,string];
    if(tag==='plist'||tag==='data'||tag==='date')continue;
    if(closing){
      if(tag==='dict'||tag==='array'){const done=stack.pop();if(done)put(done.value);}
      continue;
    }
    if(tag==='dict'){if(selfClosing)put({});else stack.push({kind:'dict',value:{}});}
    else if(tag==='array'){if(selfClosing)put([]);else stack.push({kind:'array',value:[]});}
    else if(tag==='true')put(true);
    else if(tag==='false')put(false);
    else if(tag==='key'){const top=stack[stack.length-1];if(top?.kind==='dict')top.key=text(body);}
    else if(tag==='string')put(selfClosing?'':text(body));
    else if(tag==='integer'||tag==='real')put(Number(body));
  }
  return root;
}
const num=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>=0?value:0;
const drivers=(xml:string):Record<string,any>[]=>{const root=parsePlist(xml);return Array.isArray(root)?root.filter(item=>item&&typeof item==='object'):[];};
/** Statistics by IORegistryEntryID, from `ioreg -c IOBlockStorageDriver -r -w0 -a` (with or without -l). */
export function parseStatistics(xml:string):Map<number,Counters> {
  const result=new Map<number,Counters>();
  for(const driver of drivers(xml)){
    const stats=driver.Statistics,id=driver.IORegistryEntryID;
    if(!stats||typeof id!=='number')continue;
    result.set(id,{readBytes:num(stats['Bytes (Read)']),writeBytes:num(stats['Bytes (Write)']),readOps:num(stats['Operations (Read)']),writeOps:num(stats['Operations (Write)']),readNs:num(stats['Total Time (Read)']),writeNs:num(stats['Total Time (Write)'])});
  }
  return result;
}
/** Whole-disk BSD names under each driver (its IOMedia child), from the `-l` listing. Partitions and
 * synthesized APFS containers below a whole disk are not separate drives. */
export function parseDiskMap(xml:string):Map<number,string[]> {
  const result=new Map<number,string[]>();
  for(const driver of drivers(xml)){
    const id=driver.IORegistryEntryID;if(typeof id!=='number')continue;
    const names:string[]=[];
    const walk=(node:any)=>{
      if(!node||typeof node!=='object')return;
      const name=node['BSD Name'];
      if(typeof name==='string'&&node.Whole===true){const disk=wholeDisk(name);if(disk&&!names.includes(disk))names.push(disk);return;}
      for(const child of Array.isArray(node.IORegistryEntryChildren)?node.IORegistryEntryChildren:[])walk(child);
    };
    walk(driver);
    result.set(id,names);
  }
  return result;
}

export interface Rates {utilization:number;readBps:number;writeBps:number;iops:number;/** True when `utilization` came from a real wall-clock busy counter (Linux io_ticks, Windows idle delta, macOS sub-sampling); false means the service-time ratio was used, which can read 100% with any concurrency even when the disk is almost idle. */wallBusyMeasured:boolean;}
/** Rates over the interval between two cumulative readings; undefined when the interval is unusable or a counter
 * went backwards (the disk was re-attached). The counters cover the whole disk: every app, metadata and receipts.
 * Utilization prefers `wallBusyNs` (the kernel's or sub-sampler's wall-clock busy time) when both readings carry it;
 * otherwise it falls back to the service-time ratio `(readNs + writeNs) / wall`, which Total Time sums over concurrent
 * requests — so an SSD with a queue depth of 10 can read 100% while the disk was only busy ~10% of wall time. */
export function computeRates(previous:Counters,current:Counters,seconds:number):Rates|undefined {
  if(!(seconds>0))return undefined;
  const numericKeys=['readBytes','writeBytes','readOps','writeOps','readNs','writeNs'] as const;
  const delta=(key:typeof numericKeys[number])=>current[key]-previous[key];
  if(numericKeys.some(key=>delta(key)<0))return undefined;
  const wallBusy=current.wallBusyNs!==undefined&&previous.wallBusyNs!==undefined?Math.max(0,current.wallBusyNs-previous.wallBusyNs):undefined;
  if(wallBusy===undefined){
    const serviceBusy=delta('readNs')+delta('writeNs');
    return {utilization:Math.min(100,Math.max(0,serviceBusy/(seconds*1e9)*100)),readBps:delta('readBytes')/seconds,writeBps:delta('writeBytes')/seconds,iops:(delta('readOps')+delta('writeOps'))/seconds,wallBusyMeasured:false};
  }
  return {utilization:Math.min(100,Math.max(0,wallBusy/(seconds*1e9)*100)),readBps:delta('readBytes')/seconds,writeBps:delta('writeBytes')/seconds,iops:(delta('readOps')+delta('writeOps'))/seconds,wallBusyMeasured:true};
}

export interface DriveSampler {
  setTargets(targets:Record<string,string[]>):void;
  /** One reading; the activity of every target (empty until a second reading gives a delta). */
  sample():Promise<Record<string,DriveActivity>>;
}
export interface SamplerOptions {
  /** macOS: runs ioreg; `withMedia` adds -l so IOMedia children (BSD names) are included. */
  run?(withMedia:boolean):Promise<string>;
  /** Windows and Linux: this system's cumulative counters of the wanted disks, by the names `volumeDisks` gives
   * them (`windowsDiskCounters`, `linuxDiskCounters`). Used instead of `run`. */
  counters?(wanted:ReadonlySet<string>):Promise<Map<string,Counters>>;
  now?():number;
  historyLength?:number;
  /** Minimum time between media listings, which are the costly form of the call. */
  mediaRetryMs?:number;
  /** macOS wall-clock busy estimation: the number of extra readings `sample()` takes in one call. ioreg has no equivalent of
   * Linux `io_ticks`, so we probe several times per sample (at `subSampleMs` apart) and count any sub-interval with new ops as
   * busy. Four probes at ~220 ms covers most of a 1 s publish tick; each probe runs the fast ioreg (no `-l`). Defaults to 1
   * (no sub-sampling, service-time fallback). Platforms whose `counters` already provide `wallBusyNs` ignore this. */
  subSamples?:number;
  subSampleMs?:number;
  sleep?(ms:number):Promise<void>;
}
export function createDriveSampler(options:SamplerOptions):DriveSampler {
  const now=options.now??(()=>performance.now()),length=options.historyLength??HISTORY_LENGTH,retry=options.mediaRetryMs??10000;
  const subSamples=Math.max(1,options.subSamples??1),subSampleMs=options.subSampleMs??200;
  const sleep=options.sleep??((ms:number)=>new Promise<void>(resolve=>{const handle=setTimeout(resolve,ms);(handle as unknown as {unref?():void}).unref?.();}));
  let targets:Record<string,string[]>={},diskMap=new Map<number,string[]>(),lastMedia=-Infinity,misses=0,wantedKey='';
  const meters=new Map<string,{read:RateMeter;write:RateMeter}>();
  const previous=new Map<string,{at:number;counters:Counters}>(),history=new Map<string,number[]>(),latest=new Map<string,Rates>();
  // macOS: ioreg has no wall-clock busy counter, so sub-sampling adds to a synthetic one here. Carries through as Counters.wallBusyNs
  // so `computeRates` uses the real wall-busy branch. Linux and Windows already fill wallBusyNs from the kernel and ignore this.
  const wallBusyAccum=new Map<string,number>();
  async function readOnceRaw():Promise<{at:number;byDisk:Map<string,Counters>}>{
    const began=now(),wanted=new Set(Object.values(targets).flat());
    const key=[...wanted].sort().join('|'),changed=key!==wantedKey;
    if(changed){wantedKey=key;misses=0;}
    if(options.counters){const byDisk=await options.counters(wanted);return {at:(began+now())/2,byDisk};}
    let stats=parseStatistics(await options.run!(false));let at=(began+now())/2;
    const mapped=new Set([...diskMap.values()].flat());
    const stale=[...stats.keys()].some(id=>!diskMap.has(id))||[...diskMap.keys()].some(id=>!stats.has(id));
    if((stale||[...wanted].some(disk=>!mapped.has(disk)))&&(changed||at-lastMedia>=Math.min(MEDIA_RETRY_CAP,retry*2**misses))){
      const mediaBegan=now(),xml=await options.run!(true);at=(mediaBegan+now())/2;lastMedia=now();
      diskMap=parseDiskMap(xml);stats=parseStatistics(xml);
      misses=[...wanted].every(disk=>[...diskMap.values()].some(names=>names.includes(disk)))?0:Math.min(misses+1,20);
    }
    const byDisk=new Map<string,Counters>();
    for(const [id,counters] of stats)for(const disk of diskMap.get(id)??[]){
      if(!wanted.has(disk))continue;
      const sum=byDisk.get(disk);
      if(!sum){byDisk.set(disk,{...counters});continue;}
      const merged:Counters={readBytes:sum.readBytes+counters.readBytes,writeBytes:sum.writeBytes+counters.writeBytes,readOps:sum.readOps+counters.readOps,writeOps:sum.writeOps+counters.writeOps,readNs:sum.readNs+counters.readNs,writeNs:sum.writeNs+counters.writeNs};
      if(sum.wallBusyNs!==undefined||counters.wallBusyNs!==undefined)merged.wallBusyNs=(sum.wallBusyNs??0)+(counters.wallBusyNs??0);
      byDisk.set(disk,merged);
    }
    return {at,byDisk};
  }
  return {
    setTargets(next){targets=next;},
    async sample(){
      const wanted=new Set(Object.values(targets).flat());
      if(!wanted.size)return {};
      let byDisk:Map<string,Counters>,at:number;
      if(subSamples>1){
        // Several probes within this tick; a sub-interval with any new ops on a disk counts as wall-busy for that disk.
        const probes:Array<{at:number;byDisk:Map<string,Counters>}>=[];
        for(let i=0;i<subSamples;i++){if(i>0)await sleep(subSampleMs);probes.push(await readOnceRaw());}
        const disks=new Set<string>();for(const probe of probes)for(const disk of probe.byDisk.keys())disks.add(disk);
        for(const disk of disks){
          for(let i=1;i<probes.length;i++){
            const prev=probes[i-1]!.byDisk.get(disk),curr=probes[i]!.byDisk.get(disk);
            if(!prev||!curr)continue;
            const deltaOps=(curr.readOps-prev.readOps)+(curr.writeOps-prev.writeOps);
            if(deltaOps<=0)continue;
            const dtNs=Math.max(0,(probes[i]!.at-probes[i-1]!.at)*1e6);
            wallBusyAccum.set(disk,(wallBusyAccum.get(disk)??0)+dtNs);
          }
        }
        const last=probes[probes.length-1]!;
        at=last.at;byDisk=new Map();
        // Trust the platform's own wallBusyNs when it is already set (Linux io_ticks, Windows idle delta); only add our sub-sampled estimate when nothing better is known.
        for(const [disk,counters] of last.byDisk)byDisk.set(disk,counters.wallBusyNs!==undefined?counters:{...counters,wallBusyNs:wallBusyAccum.get(disk)??0});
      }else{
        const result=await readOnceRaw();at=result.at;byDisk=result.byDisk;
      }
      for(const disk of [...previous.keys()])if(!wanted.has(disk)){previous.delete(disk);history.delete(disk);latest.delete(disk);meters.delete(disk);wallBusyAccum.delete(disk);}
      for(const [disk,counters] of byDisk){
        const before=previous.get(disk);previous.set(disk,{at,counters});
        // The byte rates are measured over the last 5 s of cumulative bytes (the same window as the transfer speeds); the first 2 s use the raw reading.
        let pair=meters.get(disk);if(!pair){pair={read:new RateMeter(),write:new RateMeter()};meters.set(disk,pair);}
        const smoothRead=pair.read.next(counters.readBytes,at),smoothWrite=pair.write.next(counters.writeBytes,at);
        if(!before)continue;
        const rates=computeRates(before.counters,counters,(at-before.at)/1000);
        if(!rates){history.delete(disk);latest.delete(disk);continue;}
        // The utilization stays the raw reading of this interval: it feeds the sparkline, one point per reading.
        latest.set(disk,{...rates,readBps:smoothRead??rates.readBps,writeBps:smoothWrite??rates.writeBps});
        const list=history.get(disk)??[];list.push(Math.round(rates.utilization));history.set(disk,list.slice(-length));
      }
      const result:Record<string,DriveActivity>={};
      for(const [key,disks] of Object.entries(targets)){
        const present=disks.filter(disk=>latest.has(disk));
        if(!present.length)continue;
        const rates=present.map(disk=>latest.get(disk)!),lists=present.map(disk=>history.get(disk)!);
        const size=Math.max(...lists.map(list=>list.length));
        result[key]={
          utilization:Math.round(Math.max(...rates.map(r=>r.utilization))),
          readBps:Math.round(rates.reduce((sum,r)=>sum+r.readBps,0)),
          writeBps:Math.round(rates.reduce((sum,r)=>sum+r.writeBps,0)),
          iops:Math.round(rates.reduce((sum,r)=>sum+r.iops,0)),
          history:Array.from({length:size},(_,index)=>Math.max(...lists.map(list=>list[list.length-size+index]??0))),
        };
      }
      return result;
    },
  };
}
/** One ioreg call covers every disk; without -l it is a small listing of statistics only. */
export async function runIoreg(withMedia:boolean):Promise<string> {
  const {stdout}=await exec('/usr/sbin/ioreg',['-c','IOBlockStorageDriver','-r','-w0',...(withMedia?['-l']:[]),'-a'],{timeout:5000,maxBuffer:16*1024*1024,windowsHide:true});
  return stdout;
}

/** The disks a volume is on, named the way this system's counters name them: macOS whole disks (disk6, or
 * disk4+disk5 for an APFS container over two), the Windows drive letter ("D:", matched to its physical disk by the
 * PhysicalDisk counter's instance name "2 D: E:"), the Linux whole block device ("sdb", "mmcblk0" from /dev/sdb). */
export function volumeDisks(volume:Pick<MountedVolume,'path'|'physicalId'>|undefined,physicalId:string|undefined,platform:NodeJS.Platform=process.platform):string[] {
  if(platform==='win32'){const letter=/^([A-Za-z]):/.exec(volume?.path??'')?.[1];return letter?[`${letter.toUpperCase()}:`]:[];}
  if(platform==='linux'){const disk=/^\/dev\/([\w.-]+)$/.exec(physicalId??volume?.physicalId??'')?.[1];return disk?[disk]:[];}
  return wholeDisks(physicalId??volume?.physicalId);
}
/** The disks behind every connected source (keyed by source id) and destination (keyed by its path), named by
 * `volumeDisks`: a folder maps to the volume it lives on. Cameras and unknown volumes have no entry. */
export function activityTargets(volumes:Pick<MountedVolume,'path'|'physicalId'>[],sources:Pick<Source,'id'|'path'|'transport'>[],destinations:Pick<DestinationStatus,'path'|'physicalId'|'available'>[],platform:NodeJS.Platform=process.platform):Record<string,string[]> {
  const result:Record<string,string[]>={};
  for(const source of sources){
    if(source.transport==='camera')continue;
    const disks=volumeDisks(volumeOf(volumes,source.path),undefined,platform);
    if(disks.length)result[source.id]=disks;
  }
  for(const destination of destinations){
    if(!destination.available)continue;
    const disks=volumeDisks(volumeOf(volumes,destination.path),destination.physicalId,platform);
    if(disks.length)result[destination.path]=disks;
  }
  return result;
}

/** Windows: the raw (cumulative) PhysicalDisk counters, from Win32_PerfRawData_PerfDisk_PhysicalDisk as
 * ConvertTo-Json prints it. Each instance is named by its disk number and drive letters ("2 D: E:"); every letter
 * gets that disk's counters, so two volumes of one disk read the same disk. The read and write times are in 100 ns
 * units summed over concurrent requests, as on macOS. `PercentIdleTime` and `Timestamp_Sys100NS` let us compute the
 * real wall-clock busy time (`wallBusyNs`): busy = elapsed timestamp − idle elapsed, converted from 100 ns to ns. */
export function parseWindowsDiskCounters(json:string):Map<string,Counters> {
  const result=new Map<string,Counters>();
  let rows:unknown;try{rows=JSON.parse(json);}catch{return result;}
  for(const row of (Array.isArray(rows)?rows:[rows]) as Record<string,unknown>[]){
    if(typeof row?.Name!=='string'||row.Name==='_Total')continue;
    const idle=Number(row.PercentIdleTime),timestamp=Number(row.Timestamp_Sys100NS);
    const wallBusyNs=Number.isFinite(idle)&&Number.isFinite(timestamp)?Math.max(0,timestamp-num(idle))*100:undefined;
    const counters:Counters={readBytes:num(Number(row.DiskReadBytesPersec)),writeBytes:num(Number(row.DiskWriteBytesPersec)),readOps:num(Number(row.DiskReadsPersec)),writeOps:num(Number(row.DiskWritesPersec)),readNs:num(Number(row.PercentDiskReadTime))*100,writeNs:num(Number(row.PercentDiskWriteTime))*100,...(wallBusyNs!==undefined?{wallBusyNs}:{})};
    for(const letter of row.Name.match(/\b[A-Za-z]:/g)??[])result.set(letter.toUpperCase(),counters);
  }
  return result;
}
/** Linux: /proc/diskstats (sectors are always 512 bytes there; `readNs`/`writeNs` are per-request times in ms, summed over
 * requests in flight. Field 13 (`io_ticks`) is the kernel's wall-clock busy time — the real `%util` numerator that iostat
 * uses. Older 2.6-era kernels omit everything past field 11, so `wallBusyNs` is only set when the line has at least 14 fields. */
export function parseLinuxDiskstats(text:string):Map<string,Counters> {
  const result=new Map<string,Counters>();
  for(const line of text.split('\n')){
    const field=line.trim().split(/\s+/);if(field.length<11)continue;
    const n=(index:number)=>num(Number(field[index]));
    const base={readOps:n(3),readBytes:n(5)*512,readNs:n(6)*1e6,writeOps:n(7),writeBytes:n(9)*512,writeNs:n(10)*1e6};
    result.set(field[2]!,field.length>=14?{...base,wallBusyNs:n(12)*1e6}:base);
  }
  return result;
}
const pick=(all:Map<string,Counters>,wanted:ReadonlySet<string>)=>new Map([...all].filter(([disk])=>wanted.has(disk)));
/** Linux: one read of /proc/diskstats covers every disk; no process is started. */
export async function linuxDiskCounters(wanted:ReadonlySet<string>):Promise<Map<string,Counters>> {
  return pick(parseLinuxDiskstats(await readFile('/proc/diskstats','utf8')),wanted);
}
/** Windows: one PowerShell kept running for the meter, asked for a reading by a line on stdin: starting PowerShell
 * every second would cost more than the reading. CIM class and property names are the same in every Windows
 * language (the counter paths typeperf takes are translated). It ends when its stdin closes. */
let windowsReader:{child:ChildProcessWithoutNullStreams;waiting:((line:string)=>void)[];buffer:string}|undefined;
const windowsScript="$q='SELECT Name,DiskReadBytesPersec,DiskWriteBytesPersec,DiskReadsPersec,DiskWritesPersec,PercentDiskReadTime,PercentDiskWriteTime,PercentIdleTime,Timestamp_Sys100NS FROM Win32_PerfRawData_PerfDisk_PhysicalDisk';while($null -ne [Console]::In.ReadLine()){try{[Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject @(Get-CimInstance -Query $q|Select-Object Name,DiskReadBytesPersec,DiskWriteBytesPersec,DiskReadsPersec,DiskWritesPersec,PercentDiskReadTime,PercentDiskWriteTime,PercentIdleTime,Timestamp_Sys100NS)))}catch{[Console]::Out.WriteLine('[]')}}";
export function windowsDiskCounters(wanted:ReadonlySet<string>):Promise<Map<string,Counters>> {
  if(!windowsReader||windowsReader.child.exitCode!==null){
    const child=spawn('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(windowsScript,'utf16le').toString('base64')],{stdio:['pipe','pipe','pipe'],windowsHide:true});
    const reader={child,waiting:[] as ((line:string)=>void)[],buffer:''};windowsReader=reader;
    child.stdout.setEncoding('utf8');child.stderr.resume();
    child.stdout.on('data',(text:string)=>{reader.buffer+=text;let at:number;while((at=reader.buffer.indexOf('\n'))>=0){const line=reader.buffer.slice(0,at);reader.buffer=reader.buffer.slice(at+1);reader.waiting.shift()?.(line);}});
    const gone=()=>{if(windowsReader===reader)windowsReader=undefined;for(const done of reader.waiting.splice(0))done('[]');};
    child.on('exit',gone);child.on('error',gone);child.stdin.on('error',gone);
  }
  const reader=windowsReader!;
  return new Promise((resolve,reject)=>{
    // The first reading also starts PowerShell and loads CIM: it gets longer.
    const timer=setTimeout(()=>{reader.waiting=reader.waiting.filter(item=>item!==done);reject(new Error('Disk counters timed out.'));},10000);
    const done=(line:string)=>{clearTimeout(timer);resolve(pick(parseWindowsDiskCounters(line),wanted));};
    reader.waiting.push(done);reader.child.stdin.write('sample\n');
  });
}
/** Ends the Windows counter reader, if one runs. */
export function closeDiskCounters():void {const reader=windowsReader;windowsReader=undefined;try{reader?.child.kill();}catch{/* Already gone. */}}
/** This system's native counter reader: ioreg on macOS, PowerShell CIM on Windows, /proc/diskstats on Linux.
 * macOS sub-samples (3 probes × 200 ms ≈ 400 ms span) so utilization reads real wall-clock busy time instead of the
 * service-time ratio, which pegs at 100% whenever any concurrent I/O is in flight. Linux and Windows get wall-busy from
 * their own counters (io_ticks, Timestamp − PercentIdleTime). Kept well under the 1 s publish tick so the loop still catches up. */
export function nativeDriveSampler(platform:NodeJS.Platform=process.platform):DriveSampler|undefined {
  if(platform==='darwin')return createDriveSampler({run:runIoreg,subSamples:3,subSampleMs:200});
  if(platform==='win32')return createDriveSampler({counters:windowsDiskCounters});
  if(platform==='linux')return createDriveSampler({counters:linuxDiskCounters});
  return undefined;
}

export interface ActivityLoopOptions {
  sampler:DriveSampler;
  /** True while the window is visible or a job, scan or review runs; the loop stops entirely otherwise. */
  wanted():boolean;
  publish(activity:Record<string,DriveActivity>):void;
  intervals?:{fast:number};
  timers?:{set(fn:()=>void,ms:number):ReturnType<typeof setTimeout>;clear(handle:ReturnType<typeof setTimeout>):void};
}
/** Samples every second while wanted and publishes only when a shown value changed. When nothing is
 * wanted (window hidden or minimized, no work) no timer is left running; wake() restarts it. */
export function startActivityLoop(options:ActivityLoopOptions):{stop():void;tick():Promise<void>;wake():void} {
  const interval=options.intervals?.fast??1000;
  const timers=options.timers??{set:(fn,ms)=>{const handle=setTimeout(fn,ms);handle.unref?.();return handle;},clear:handle=>clearTimeout(handle)};
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,running=false,last='';
  async function tick(){
    try{
      const activity=await options.sampler.sample();
      const signature=JSON.stringify(activity);
      if(signature!==last){last=signature;options.publish(activity);}
    }catch{/* The meter is optional: a failed reading just leaves the last values. */}
  }
  function loop(){
    timer=undefined;
    if(stopped||running)return;
    if(!options.wanted())return;
    running=true;
    void tick().finally(()=>{running=false;if(!stopped&&options.wanted())timer=timers.set(loop,interval);});
  }
  function wake(){if(stopped||running||timer!==undefined)return;loop();}
  loop();
  return {stop(){stopped=true;if(timer!==undefined)timers.clear(timer);timer=undefined;},tick,wake};
}
