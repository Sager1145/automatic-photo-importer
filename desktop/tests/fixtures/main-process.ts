// Runs desktop/main.ts itself in plain Node, driven through its own IPC handlers, and prints what each scenario ends with as one
// JSON line. It is a process of its own: main keeps timers running and its state lives in the module. Stand-ins replace Electron,
// the photo reader (a fixed camera and date, held back for a file named HOLD*) and the list of USB cameras, and one card is added to
// what the system's own drive tool answers. Everything else is the app's. Not for Windows: there a card is known by its serial number, which needs a real volume.
import {EventEmitter} from 'node:events';
import * as fs from 'node:fs/promises';
import childProcess from 'node:child_process';
import Module from 'node:module';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {createStateReceiver,type StateUpdate} from '../../state-channel';
import type {Action,AppState,Job} from '../../shared';

const [root,scenario]=process.argv.slice(2) as [string,string];
const reader=path.join(root,'CARD'),library=path.join(root,'library','photobackup');

/** The volume id of the card in the reader. Every card is mounted at the same path. */
let inserted:string|undefined;
const cards=new Set<string>();
async function insert(id:string|undefined){
 if(inserted)await fs.rename(reader,path.join(root,inserted));
 inserted=id;
 if(id===undefined)return;
 if(cards.has(id)){await fs.rename(path.join(root,id),reader);return;}
 cards.add(id);await fs.mkdir(path.join(reader,'DCIM'),{recursive:true});
 for(let index=1;index<=3;index++)await fs.writeFile(path.join(reader,'DCIM',`${id}_${index}.JPG`),`${id} photo ${index}`);
}
const {execFile}=childProcess,execute=promisify(execFile);
type Answer=Promise<{stdout:string;stderr:string}>;
/** lsblk, or diskutil and mount, with the card added; any other program is run as it is (the promise keeps its `child`). */
function driveTool(file:string,args:string[],options:object):Answer{
 const answer=()=>execute(file,args,options) as unknown as Answer,id=inserted;
 if(id===undefined)return answer();
 if(file.endsWith('/diskutil')&&args.at(-1)===reader)return Promise.resolve({stderr:'',stdout:`<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>MountPoint</key><string>${reader}</string><key>VolumeName</key><string>CARD</string><key>VolumeUUID</key><string>${id}</string><key>RemovableMedia</key><true/><key>Internal</key><false/><key>TotalSize</key><integer>1000000000</integer><key>FilesystemType</key><string>exfat</string></dict></plist>`});
 if(file==='/sbin/mount')return answer().then(result=>({...result,stdout:`${result.stdout}/dev/disk99s1 on ${reader} (exfat, local)\n`}));
 if(file==='lsblk')return answer().then(result=>{
  const listed=JSON.parse(result.stdout) as {blockdevices:object[]};
  listed.blockdevices.push({name:'sdz',path:'/dev/sdz',rm:true,hotplug:true,tran:'usb',mountpoints:[reader],uuid:id,label:'CARD',size:1e9,fsavail:5e8,fstype:'exfat'});
  return {...result,stdout:JSON.stringify(listed)};
 });
 return answer();
}
childProcess.execFile=Object.assign((...args:unknown[])=>(execFile as (...args:unknown[])=>unknown)(...args),{[promisify.custom]:driveTool}) as unknown as typeof execFile;

let release=()=>{},held=false;
const holding=new Promise<void>(resolve=>{release=resolve;});
async function metadata(file:string){if(path.basename(file).startsWith('HOLD')){held=true;await holding;}return {camera:'Sony A7',date:'2024-02-03T12:00:00Z',fields:{}};}

type Handler=(event:unknown,...args:unknown[])=>unknown;
const handlers=new Map<string,Handler>(),chosen:string[]=[];
class Contents extends EventEmitter{mainFrame={};send(){}setWindowOpenHandler(){}}
let contents:Contents|undefined;
class BrowserWindow extends EventEmitter{webContents=new Contents();constructor(){super();contents=this.webContents;}async loadFile(){}isDestroyed(){return false;}isVisible(){return false;}isMinimized(){return false;}}
const handle=(name:string,handler:Handler)=>{handlers.set(name,handler);};
const electron={
 app:Object.assign(new EventEmitter(),{getPath:()=>path.join(root,'user-data'),setPath(){},getVersion:()=>'test',isPackaged:false,commandLine:{appendSwitch(){}},requestSingleInstanceLock:()=>true,whenReady:async()=>{},quit(){},exit(){},getAppMetrics:()=>[]}),
 BrowserWindow,ipcMain:{handle,on:handle},clipboard:{},nativeImage:{},shell:{},nativeTheme:{},powerMonitor:new EventEmitter(),powerSaveBlocker:{start:()=>1,stop(){},isStarted:()=>true},
 dialog:{showOpenDialog:async()=>({canceled:false,filePaths:chosen.splice(0,1)}),showErrorBox:(title:string,text:string)=>{console.error(title,text);process.exit(1);}},
 session:{defaultSession:{setPermissionRequestHandler(){}}},utilityProcess:{fork(){throw new Error('There is no utility process outside Electron.');}},
};
const loader=Module as unknown as {_load(request:string,...rest:unknown[]):object},load=loader._load;
loader._load=function(request,...rest){
 if(request==='electron')return electron;
 const loaded=load.call(this,request,...rest);
 if(/\/metadata$/.test(request))return {...loaded,metadata,closeMetadata:async()=>{}};
 return /\/camera-bridge$/.test(request)?{...loaded,cameraSources:async()=>[]}:loaded;
};

const invoke=(name:string,...args:unknown[])=>handlers.get(`importer:${name}`)!({sender:contents,senderFrame:{url:pathToFileURL(path.join(__dirname,'../../../renderer/index.html')).href}},...args);
const state=async()=>createStateReceiver().apply(await invoke('state') as StateUpdate)!;
const act=(action:Action)=>invoke('action',action);
async function until<T>(what:string,found:(now:AppState)=>T|undefined|false):Promise<T>{
 for(const end=Date.now()+60000;Date.now()<end;await sleep(20)){const value=found(await state());if(value)return value;}
 throw new Error(`Timed out: ${what}: ${JSON.stringify((await state()).jobs.map(job=>[job.source.id,job.phase,job.detail]))}`);
}
/** The card in the reader is the one the app shows, and selected. */
async function shown(id:string){
 for(const end=Date.now()+30000;Date.now()<end;await sleep(100)){await act({type:'refresh'});if((await state()).sources.some(source=>source.id===id)){await act({type:'selectSource',sourceId:id,selected:true});return;}}
 throw new Error(`Not listed: ${id}`);
}
const ended=(id:string,not?:string)=>until(`the import of ${id}`,now=>now.jobs.find(job=>job.source.id===id&&job.id!==not&&(job.phase==='complete'||job.phase==='error')));

async function main(){
 const {volumeInfo}=await import('../../platform/volumes');
 await fs.mkdir(library,{recursive:true});await fs.mkdir(path.join(root,'user-data'));
 const {volumeId}=await volumeInfo(library);
 await fs.writeFile(path.join(root,'user-data','settings.json'),JSON.stringify({preferences:{destinations:[library],destinationIds:[volumeId],videoDestinations:[],mediaLayout:'format',duplicateDefaultsVersion:1,parallel:1},history:[]}));
 await insert('CARD-A');
 await import('../../main');
 while(!handlers.has('importer:conflicts'))await sleep(20);
 await until('start',now=>now.destinationStatus?.length);
 await shown('CARD-A');
 const results:unknown[]=[];
 const report=async(ended:Job)=>{const now=await state();results.push({phase:ended.phase,detail:ended.detail,verified:Object.keys(now.preferences.deviceHistory??{}).filter(id=>now.preferences.deviceHistory![id]!.lastImportVerified),library:(await fs.readdir(library,{recursive:true})).map(file=>path.basename(file)).filter(name=>/\.JPG$/.test(name)&&!name.startsWith('HOLD')).sort()});};
 if(scenario==='queued'){
  // Card A waits behind an import of a folder; card B is in the reader when its turn comes.
  const folder=path.join(root,'folder');await fs.mkdir(folder);await fs.writeFile(path.join(folder,'HOLD.JPG'),'first in the queue');
  chosen.push(folder);await act({type:'chooseSource',backup:false});
  await act({type:'start',sourceId:`folder:${folder}`});await until('the folder to be read',()=>held);
  await act({type:'start',sourceId:'CARD-A'});
  await insert('CARD-B');release();
  const stopped=await ended('CARD-A');await report(stopped);
  // Card A comes back, and Retry copies it.
  if(stopped.phase==='error'){await insert('CARD-A');await shown('CARD-A');await act({type:'retryJob',jobId:stopped.id});await report(await ended('CARD-A',stopped.id));}
 }else if(scenario==='planning'){
  // Card B takes the place of card A while card A is being read.
  await fs.writeFile(path.join(reader,'DCIM','HOLD.JPG'),'read last');
  await act({type:'start',sourceId:'CARD-A'});await until('the card to be read',()=>held);
  await insert('CARD-B');release();
  await report(await ended('CARD-A'));
 }else if(scenario==='review'){
  // Card B is in the reader when the review of card A is applied.
  await act({type:'preview',sourceId:'CARD-A'});await until('the review',now=>now.review);
  await insert('CARD-B');await act({type:'applyReview'});
  await report(await ended('CARD-A'));
 }
 console.log(JSON.stringify(results));process.exit(0);
}
main().catch(error=>{console.error(error);process.exit(1);});
