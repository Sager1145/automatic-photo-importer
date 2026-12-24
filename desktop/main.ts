import './threadpool';
import {startCatalog} from './catalog/process';
import {createCatalogSession,type CatalogSession} from './catalog/session';
import {CatalogCoordinator,bindLibrary,catalogStat,type LibraryBinding} from './catalog/coordinator';
import {resolveCatalogFile} from './catalog/access';
import {collectDragFiles,validDragRequest} from './core/file-drag';
import {configuredRefreshIds,createCatalogRefreshScheduler} from './catalog/refresh-scheduler';
import type {Catalog,CatalogQuery,CategoryField} from './catalog/types';
import {stopOperations} from './stop-scope';
import {publishSourceModes} from './source-modes';
import {app,BrowserWindow,clipboard,dialog,ipcMain,nativeImage,shell,session,nativeTheme,powerMonitor,powerSaveBlocker} from 'electron';
import {keepAwake} from './keep-awake';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID,randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {setTimeout as sleep} from 'node:timers/promises';
import type {ShutterNote,HistoryEntry,ResourceUse,DuplicateGroup,DuplicateScope,DuplicatesState,Action,AppState,Preferences,Job,Source,SourceCameraInfo,TransferPlan,DestinationStatus,Inventory,Listing,Progress,Review,DestinationSpace,OrganizeOptions,ProblemFile,NoMetadataSummary,DuplicateRemovalPlan,PlanEntry} from './shared';
import {blockedActions,type GatedAction,type InternalWork} from './gates';
import {NO_METADATA_LIST_LIMIT,UNKNOWN_FILES_FOLDER,isLive,isRunning,requiredDestinations} from './shared';
import {misplacedScope,staleMisplaced,touchedMisplaced} from './misplaced-results';
import {checkFolderPair,checkFolderSettings,ruleOptions,rulesScope} from './routing-options';
import {unknownDecision} from './unknown-confirm';
import {noMetadataFolderName} from './no-metadata';
import {plan,findMisplaced,placedByEarlierJournals,type PlanProgress,type PlanRequest,type OrganizationProgress,getOrganizationRecovery,listedOnce,resumeOrganization,finalizeOrganization,undoOrganization,deleteOrganizationRecovery,measureOrganizationRecovery,configureOrganizationRecovery,RECOVERY_FOLDER,setMoveObserver} from './core';
import {settingsLocked,acceptedPreferences} from './settings-lock';
import {within,isAbort,unlinkEntry,isOwnRealpath,posixRelative,pathKey,syncDirectory} from './core/paths';
import {siblingOtherFiles} from './core/other-files';
import {rules} from './core/inventory';
import {executeDestinations,type DestinationOutcome} from './core/destinations';
import {discardPausedCopies,releasePausedCopies} from './core/index';
import {JobLedger,PausedCopies,sourcesUnchanged,type PausedImport} from './import-resume';
import {ConflictBook} from './name-conflicts';
import {applyConflictChoices,nameOnDisk,type ConflictOutcome} from './core/name-conflicts';
import {allocateDestinations,allocateVideoFolders,fillFirst,destinationEntries,olderRulesPaths,destinationParts,destinationSpace,freeAfterReservations,reservationVolume,requiredTransferSpace,requiredOrganizationSpace} from './core/allocation';
import {closeFileTimestamps} from './platform/file-timestamps';
import {activityTargets,closeDiskCounters,nativeDriveSampler,startActivityLoop} from './platform/drive-activity';
import {checkFileSizes,driverLinks} from './core/drive-formats';
import {folderCapacity,getSources,mountedVolumes,volumeInfo,volumeOf,validateDestination,onCameraCard,mountedMedium,requireMedium,sameMedium,type MountedVolume} from './platform/volumes';
import {driveCameraRecord} from './source-cameras';
import {chosenFolders,destinationRoots,libraryAnchor,libraryRoots,type ChosenFolder} from './core/destination-roots';
import {resolveFolderSources} from './folder-sources';
import {DeviceSelection,deviceId,recordDeviceHistory} from './device-selection';
import {moveToFront,nextRunnable,orderSources,queueOrder} from './queue-order';
import {deviceHasRoom} from './core/devices';
import {loadScanMemory,saveScanMemory,loadImported,rememberImported,loadListingHint,rememberListing,forgetPlacement,loadPlacement,placedMatches,placedOutcomes,placementId,placementScope,rememberEntries,replacePlacement} from './core/memories';
import {listingEstimate,scopeHint,type ListingHint} from './listing-estimate';
import {metadata,closeMetadata,primeRouting,routingEntriesUnder,cachedRouting,carryRouting,embeddedPreview} from './platform/metadata';
import {previewThumbnail,systemDecoders} from './platform/thumbnails';
import {electronNativeDecoder} from './platform/electron-thumbnails';
import {removeDuplicates,afterRemoval,type RemovalResult} from './core/duplicate-removal';
import {resolveGroups,summarize} from './duplicate-rules';
import {findResidue,cleanResidue,removeUnboundReceipt,findRunResidue,runLeftoverGroups,type Residue,type ResidueItem} from './core/residue';
import {forgetTraces,runTrace,traceJournal} from './core/run-trace';
import {cleanupLocked,cleanupOffered,markCleaned} from './job-cleanup';
import {orphanedJournals} from './core/recovery';
import {joinStore,registerDestinations,registeredDestinations} from './core/app-store';
import {OldRecordsNotice,onOldRecordsFound,type DriveRoots} from './core/old-records';
import {recordPlanDuplicates,scanDuplicates,overlappingLibraries,type PlanDuplicates} from './core/duplicates';
import {destinationIndex} from './core/destination-index';
import {identity} from './core/paths';
import {prepareCamera,closeCameraBridge,lastLoadingCameras,lastUnansweredCameras,withNewestCameraPhoto,cameraOf} from './platform/camera-bridge';
import {isListedPath,listedFile} from './platform/source-fs';
import {startScan,scansSettled} from './scan-process';
import {terminateHasher} from './core/hasher';
import {defaultCpuThreads,defaultMemoryLimitMB,setResourceLimits,resourceLimits,governor,setChildMemory,setMainMemory,privateOrRss,childProcessMemory,limiter,cpuWorkers,hostNow,memoryRange,MB} from './resource-limits';
import {runCodexSmoke} from './qa/codex-smoke';
import {createQaHooks,type QaHooks} from './qa/hooks';
import {runA006HardwareTest,hardwareDestination} from './qa/a006-hardware';
import {createStateChannel} from './state-channel';
import {ErrorLog,clearErrors,createErrorLogCache} from './error-log';
import {acknowledgeJob,acknowledgeSummary} from './acknowledge';
import {addErrors,appleDoubleIssues,noMetadataIssues,errorTotal,issuePaths,recordIssues,reportSummary,throttled} from './job-issues';
import {EtaTracker,stampEstimates} from './eta';
import {PriorStore,type DriveInfo} from './eta-priors';
import {normalizePreferences} from './preferences';
import {sourcePolicy,freshOrganizeOptions,importOperation,importDuplicateRemoval,reviewConfirmsDeletion} from './run-policy';
import {useCameraCheck,CameraDeleteRefused} from './core/camera-guard';
import {ejectVolume} from './platform/eject';
import {autoEjectDecision,ejectDone,ejectingSource,ejectSource,offersOriginals,originalsBlocked,originalsVolumeChanged,type EjectDeps,type EjectView} from './source-eject';
import {measureOriginals,deleteOriginals,verifiedOriginals,libraryDuplicates,plannedLibraryDuplicates,type VerifiedOriginal} from './core/originals';
import {filePath,formatMessage,joined,message,MessageError,savedMessage,text,toMessage,type Message} from './messages';
import {deferredRefresh} from './deferred-refresh';
import {configureLogger,activeLogger,log,setLogLevel,withJob} from './logger';
import {PhaseLog,TopologyLog,ActivityLog,logProgress} from './job-log';
import {exportLogs} from './log-export';
import {appliedReviewJob} from './review-job';

const {values:flags}=parseArgs({args:process.argv.slice(1),strict:false,options:{qa:{type:'boolean'},'hardware-test-a006':{type:'boolean'},'qa-fixture-root':{type:'string'},'hardware-report-root':{type:'string'},'codex-test':{type:'boolean'},'codex-ui-only':{type:'boolean'},'codex-organization-only':{type:'boolean'},'codex-only':{type:'string'},'codex-deadline':{type:'string'},'codex-real-drives':{type:'string'}}});
const flagText=(value:unknown)=>typeof value==='string'?value:undefined;
const qa=flags.qa===true||process.execPath.includes(' QA.app/');
// The automated QA measures animation frames: a QA window keeps painting while another window covers it. Windows stops
// a covered window's frames (native occlusion tracking); macOS and Linux only throttle, which backgroundThrottling covers.
if(qa&&process.platform==='win32')app.commandLine.appendSwitch('disable-features','CalculateNativeWinOcclusion');
/** Synthetic state and the import gate for the automated QA; only an unpackaged --codex-test launch has them. */
let qaHooks:QaHooks|undefined;
const hardwareTest=flags['hardware-test-a006']===true;
const qaFixtureRoot=qa?(flagText(flags['qa-fixture-root'])||path.join(os.tmpdir(),'photo-importer-electron-fixtures')):undefined;

// Nothing on a camera or camera card is deleted: every core call that removes a source file asks the platform's card test first.
useCameraCheck(onCameraCard);
const state:AppState={preferences:normalizePreferences(undefined),sources:[],jobs:[],history:[],platform:process.platform,destinationStatus:[],organizeOptions:freshOrganizeOptions()};
let catalog:Catalog|undefined,catalogCoordinator:CatalogCoordinator|undefined,catalogSession:CatalogSession|undefined;
let catalogPublishTimer:NodeJS.Timeout|undefined,catalogClosing=false;
/** File lists prepared for a drag out of the Library browser, by token; only the latest few are kept. */
const preparedDrags=new Map<string,string[]>();
const catalogFallbacks=new Map<string,string>(),catalogConnected=new Set<string>(),catalogStopped=new Set<string>();
let rememberedCatalogLibraries:LibraryBinding[]=[];
/** The libraries of the folders chosen now (destination folders and added organization folders): the only ones offered for browsing. */
let offeredCatalogIds=new Set<string>();
const offeredCatalogLibraries=(coordinator:CatalogCoordinator)=>coordinator.libraries.filter(library=>offeredCatalogIds.has(library.libraryId));
const catalogManifest=()=>path.join(app.getPath('userData'),'catalog','libraries.json');
function catalogAvailable():CatalogCoordinator{if(!catalogCoordinator)throw new Error('Catalog is unavailable.');return catalogCoordinator;}
function catalogMember(id:unknown):CatalogCoordinator{const coordinator=catalogAvailable();if(typeof id!=='string'||!coordinator.binding(id))throw new Error('Unknown library.');return coordinator;}
async function catalogVolumeValid(binding:LibraryBinding,fresh=false):Promise<boolean>{
 const volumes=fresh?await mountedVolumes():mounts,volume=volumeOf(volumes,binding.root);
 return binding.library.trustedVolumeId?volume?.volumeId===binding.library.volumeId:!!volume&&volume.path===binding.library.mountPath;
}
function publishCatalog(){
 if(catalogPublishTimer||catalogClosing)return;
 catalogPublishTimer=setTimeout(()=>{catalogPublishTimer=undefined;const coordinator=catalogCoordinator;if(!coordinator)return;void Promise.all(coordinator.libraries.map(async library=>[library.libraryId,await coordinator.status(library.libraryId)] as const)).then(entries=>{state.catalogLibraries=offeredCatalogLibraries(coordinator);state.catalogStatuses=Object.fromEntries(entries);emit();}).catch(error=>log('normal','catalog','status-failed',{error}));},250);
}
function requestCatalogRefresh(){catalogRefreshScheduler.request();}
function pauseCatalog(){if(catalogCoordinator?.running){catalogRefreshScheduler.request();catalogCoordinator.stop();}}
function catalogIdle():boolean{return !active.size&&!scanControls.size&&!state.busyReview&&!state.review&&!reviewControl&&!resumingOrganizations.size&&!duplicateControl&&!misplacedControl&&!residueControl&&!recoveryRefresh.running&&!originalsControls.size;}
const catalogRefreshScheduler=createCatalogRefreshScheduler({
 idle:()=>!catalogClosing&&!!catalogCoordinator&&catalogIdle(),
 error:error=>log('normal','catalog','refresh-warning',{error}),
 run:async()=>{
  const coordinator=catalogCoordinator;if(!coordinator)return;
  const ids=coordinator.needsRefresh().filter(id=>!catalogStopped.has(id));if(!ids.length)return;
  inspecting++;
  try{if(releasing)await releasing;for(const id of ids){if(catalogClosing||!catalogIdle()){requestCatalogRefresh();break;}if(catalogStopped.has(id))continue;await coordinator.refresh(id,new AbortController().signal);}}
  finally{inspecting--;publishCatalog();void releaseIfIdle();}
 }
});
function scheduleCatalogRefresh(){catalogRefreshScheduler.resume();}
/** "A006 › photobackup · Photos": the drive names the library, since folders on different drives often share a name. A folder on
 * the startup disk is its folder name. Browsed folders have no role suffix. */
function libraryName(folder:string,mountPath:string,role?:'photos'|'videos'):string{const inside=path.relative(mountPath,folder),startup=path.parse(mountPath).root===mountPath&&path.sep==='/';const drive=path.basename(mountPath)||mountPath;const name=!startup&&inside&&!inside.startsWith('..')?`${drive} › ${inside.split(path.sep).join(' › ')}`:path.basename(folder)||drive;return role?`${name} · ${role==='videos'?'Videos':'Photos'}`:name;}
async function configureCatalog(){
 const coordinator=catalogCoordinator;if(!coordinator)return;
 const bindings:LibraryBinding[]=[],previous=coordinator.libraries.length?coordinator.libraries.map(library=>coordinator.binding(library.libraryId)!):rememberedCatalogLibraries;
 const wanted=coordinator.needsRefresh();
 // Each chosen folder is its own library, on its own drive: a video folder may be on another drive than its photo folder.
 // Only the destinations the copy policy uses: a second one kept while the policy is One destination is not offered.
 for(const {path:folder,volumeId:expected,role,index} of chosenFolders(state.preferences).filter(folder=>folder.index<requiredDestinations(state.preferences))){
  const status=state.destinationStatus?.find(item=>item.path===folder),volume=volumeOf(mounts,folder),online=!!status?.available&&(!expected||status.volumeId===expected);
  const prior=previous.find(binding=>binding.library.destinationIndex===index&&binding.library.role===role&&(!expected||binding.library.volumeId===expected)&&within(binding.root,path.resolve(folder)));
  const mountPath=online?volume?.path??folder:prior?.library.mountPath??folder;
  if(online&&!catalogConnected.has(folder))catalogFallbacks.set(folder,randomUUID());if(!catalogFallbacks.has(folder))catalogFallbacks.set(folder,randomUUID());if(online)catalogConnected.add(folder);else catalogConnected.delete(folder);
  bindings.push(await bindLibrary({root:folder,mountPath,volumeId:expected||(online?volume?.volumeId:prior?.library.trustedVolumeId?prior.library.volumeId:undefined),fallbackId:catalogFallbacks.get(folder),name:libraryName(folder,mountPath,role),role,rulesScope:rulesScope(ruleOptions(state.preferences)),online,destinationIndex:index}));
 }
 for(const location of organizationLocations.filter(item=>item.folder)){
  if(bindings.some(binding=>binding.root===location.root))continue;const volume=volumeOf(mounts,location.root);
  bindings.push(await bindLibrary({root:location.root,mountPath:volume?.path??location.destination,volumeId:location.volumeId,name:path.basename(location.root),role:'photos',rulesScope:rulesScope(ruleOptions(state.preferences)),online:!!volume&&volume.volumeId===location.volumeId}));
 }
 for(const folder of browseFolders){
  if(bindings.some(binding=>binding.root===folder))continue;const volume=volumeOf(mounts,folder);
  bindings.push(await bindLibrary({root:folder,mountPath:volume?.path??path.parse(folder).root,volumeId:volume?.volumeId,name:libraryName(folder,volume?.path??path.parse(folder).root),role:'photos',rulesScope:rulesScope(ruleOptions(state.preferences)),online:!!volume,browseOnly:true}));
 }
 // Only folders chosen now are offered for browsing; earlier ones stay bound (offline) so their indexed details survive being chosen again.
 offeredCatalogIds=new Set(bindings.map(binding=>binding.library.libraryId));
 for(const binding of previous)if(!bindings.some(current=>current.library.libraryId===binding.library.libraryId))bindings.push({...binding,rootIdentity:undefined,library:{...binding.library,online:false}});
 const changed=await coordinator.configure(bindings);state.catalogLibraries=offeredCatalogLibraries(coordinator);publishCatalog();const added=configuredRefreshIds(wanted,coordinator.needsRefresh(),changed);for(const id of added)catalogStopped.delete(id);if(added.length)requestCatalogRefresh();
 const persisted=coordinator.libraries.filter(library=>library.trustedVolumeId).map(library=>({library:{...library,online:false},root:coordinator.binding(library.libraryId)!.root}));
 const manifest=JSON.stringify(persisted);if(manifest!==JSON.stringify(rememberedCatalogLibraries)){rememberedCatalogLibraries=persisted;void fs.mkdir(path.dirname(catalogManifest()),{recursive:true}).then(()=>fs.writeFile(catalogManifest(),manifest)).catch(error=>log('normal','catalog','manifest-warning',{error}));}
}
/** The source files each finished folder import copied and verified (by job), for Delete originals already in the backup. Only in memory. */
/** `volumeId` is the volume the source was on when the job ran; a different volume at the same mount is never offered this deletion. */
const importedOriginals=new Map<string,{root:string;files:VerifiedOriginal[];volumeId?:string}>();
/** Organizing a folder starts every run with these on; only an explicit choice for the run changes them. The switches keep
 * showing that choice while its review is built or open and while the run is queued or running; the run ending (finishJob) puts them back to on. */
function takeOrganizeOptions():OrganizeOptions{return {...state.organizeOptions};}
let window:BrowserWindow|undefined;
let timer:NodeJS.Timeout|undefined;
// Live drive utilization (macOS IOKit statistics): every second while the window is visible or work runs; stopped while hidden and idle.
let activityLoop:ReturnType<typeof startActivityLoop>|undefined;
// Each system reads its own counters: ioreg on macOS, raw PhysicalDisk counters through CIM on Windows, /proc/diskstats on Linux.
const driveSampler=nativeDriveSampler();
let refreshing=false;
/** The mounted volumes as the last refresh described them; paths resolve to drives against this, not a new sweep. */
let mounts:MountedVolume[]=[];
/** Where the diagnostic log is and how large; size rounded so the state does not change with every line. */
function logInfo():AppState['logInfo']{const stats=activeLogger()?.stats();return stats?{dir:stats.dir,...(stats.latest?{latest:stats.latest}:{}),bytes:Math.ceil(stats.bytes/1024)*1024}:undefined;}
// The recovery listing waits while a review or a job is planning: its file calls would queue ahead of the planner's.
// A file the organization moved keeps its routing metadata under its new path, so the check after the job does not read it again.
setMoveObserver((from,reviewed,to,now,action)=>{
 try{carryRouting(from,reviewed,to,now);}catch(error){log('normal','catalog','routing-carry-warning',{error});}
 const coordinator=catalogCoordinator;if(!coordinator)return;
 const old=coordinator.libraries.map(library=>coordinator.binding(library.libraryId)!).filter(binding=>within(from,binding.root)).sort((a,b)=>b.root.length-a.root.length)[0];
 return coordinator.observeMove({action:action??'organize',libraryId:old?.library.libraryId??'',oldRoot:path.dirname(from),oldRelativePath:path.basename(from),newRoot:path.dirname(to),newRelativePath:path.basename(to),stat:catalogStat(now),reviewedStat:{dev:reviewed.dev,ino:reviewed.ino,size:reviewed.size,mtimeNs:reviewed.mtime,ctimeNs:reviewed.ctime},metadata:cachedRouting(from,`${reviewed.dev}:${reviewed.ino}:${reviewed.size}:${reviewed.mtime}:${reviewed.ctime}`)}).then(()=>{requestCatalogRefresh();publishCatalog();});
});
/** A job planning, copying or verifying (or a review being built) needs the drive's file calls: the organization listing gives way to it. */
const drivesInUse=()=>!!state.busyReview||state.jobs.some(isRunning);
/** Any job at all on a drive: converting earlier records waits for none to be running. */
const jobsActive=()=>drivesInUse()||active.size>0||resumingOrganizations.size>0||!!duplicateControl||!!residueControl||!!residueTask;
let listingControl:AbortController|undefined;
const recoveryRefresh=deferredRefresh({planning:drivesInUse,run:()=>refreshOrganizations().then(()=>emit()).catch(error=>{state.error=toMessage(error);emit();}).finally(()=>{void releaseIfIdle();})});
let recoveryScope='';
const folders=new Map<string,{source:Source;backup:boolean}>();
const active=new Map<string,AbortController>();
/** Delete originals runs on a finished job, so it is not in `active`; Stop, quitting and the idle test still see it here. */
const originalsControls=new Map<string,AbortController>();
const scanControls=new Map<string,AbortController>();
/** folder: an in-place organization of a chosen folder rather than a backup destination. */
interface OrganizationLocation {root:string;destination:string;volumeId:string;folder?:boolean;}
let organizationLocations:OrganizationLocation[]=[];
/** Folders added in the Library browser to browse only (any folder, on any drive). */
let browseFolders:string[]=[];
/** Where a chosen backup folder keeps its records and journals are looked for: the folder holding it, as the drive did
 * when the backup folder was a name inside the destination; a drive's own root keeps them itself. */
function recordsBase(folder:string):string{const resolved=path.resolve(folder),parent=path.dirname(resolved);return parent===resolved||volumeOf(mounts,resolved)?.path===resolved?resolved:parent;}
/** A chosen backup folder is connected, on the volume it was chosen on. */
function folderOnline(folder:Pick<ChosenFolder,'path'|'volumeId'>):boolean{const status=state.destinationStatus?.find(item=>item.path===folder.path);return !!status?.available&&status.volumeId===folder.volumeId;}
/** The chosen backup folder a configured organization location belongs to: on its volume, inside the place it was remembered at. */
function locationFolder(location:OrganizationLocation):ChosenFolder|undefined{return chosenFolders(state.preferences,true).find(folder=>folder.volumeId===location.volumeId&&within(folder.path,location.destination));}
/** A configured location's drive status: that of its chosen folder. */
function locationStatus(location:OrganizationLocation):DestinationStatus|undefined{const folder=locationFolder(location);return folder?state.destinationStatus?.find(item=>item.path===folder.path):undefined;}
const organizationJobIds=new Set<string>();
interface RunRequest {prefs:Preferences;reorganize:boolean;/** Queued by an automatic import: it never waits for confirmation, it records a warning. */automatic?:boolean;/** The user already confirmed this job's unknown files. */confirmed?:boolean;/** This job only: file unknown files by file time instead of the saved choice. */useFileDate?:boolean;/** This job only: keep or folder unknown files whatever the saved choice (request.prefs carries it too). */handling?:'keep'|'folder';/** With file dates chosen: the unknown files found before, shown so the choice can be changed back. */earlier?:NoMetadataSummary;/** Organizing only: this run's choices (default: all on). */options?:OrganizeOptions;sourceFolders?:string[];/** Organizing: this review covers only the backup folder(s), not the whole destination. */backupScope?:boolean;/** Skip files that fail while planning for this job, whatever the setting. */skipErrors?:boolean;/** Source files the user chose to skip in this job. */exclude?:string[];}
/** Queued jobs the user asked to run again skipping one file (Skip) or every failing file (Skip all). */
const skipRequests=new Map<string,{skipErrors?:boolean;exclude:string[]}>();
const organizationQueue=new Map<string,RunRequest>();
/** What each started organization was asked to do, so a paused one can run again. */
const organizationRuns=new Map<string,RunRequest>();
const resumingOrganizations=new Set<string>();
const automaticallyQueued=new Set<string>();
const seen=new Set<string>();
const approved=new Set<string>();
/** Remaining bytes each job may still write, by destination index. */
const reservations=new Map<string,{volume:string;bytes:number}[]>();
const selection=new DeviceSelection(),pausing=new Set<string>();
/** Paused imports, by job: Continue runs the same job on from here (its plan, staged copies not yet verified, files verified, counts). */
const pausedImports=new Map<string,PausedImport<Prepared>>();
/** Each import's files already in the library with the same name and bytes (kept across Pause and Continue), and the
 * follow-up applying the keeps and overwrites chosen for them once the import has ended. */
const conflictBooks=new Map<string,ConflictBook>(),conflictRuns=new Map<string,AbortController>();
/** A paused import that will not continue (stopped, cleaned up, gone from the list) gives up the staged copies it kept. */
async function dropPausedImports(){
 for(const [id,carry] of [...pausedImports]){
  const job=state.jobs.find(item=>item.id===id);
  if(job&&(job.phase==='queued'||job.phase==='stopped'&&job.paused))continue;
  pausedImports.delete(id);await discardPausedCopies(carry.copies).catch(()=>{});
 }
}
/** Continue on a paused import: the same job goes back to the queue, its results so far kept, as a new job would start. */
function reviveImport(job:Job){
 job.phase='queued';job.paused=false;job.detail=message('job.waiting');job.errors=[];
 for(const key of ['groups','acknowledged','failedFiles','problemFiles','importResult','progress','eta','fraction','etaRange','retryable','skippablePath','leftovers','alreadyImported','space'] as const)delete job[key];
 log('normal','job','continue',{plan:pausedImports.get(job.id)?.plan?'kept':'planned again'},job.id);
}
// The last whole-source listing of each connected source, for the next listing to reuse: this session's, or for a card
// the one remembered across restarts under its UUID (loaded once per connection, verified folder by folder before reuse).
const listings=new Map<string,Listing>(),scanMemoryLoaded=new Set<string>();
const memoryVolume=(source:Source)=>source.transport==='storage'?deviceId(source):undefined;
/** The verified-checksum memory of a USB camera's files (scan-memory), apart from any card's. */
const cameraMemory=(source:Source)=>source.transport==='camera'?`camera:${source.path}`:undefined;
/** `save`: also remember it across restarts (a card's import listing). */
function keepListing(source:Source,listing:Listing|undefined,save=true){
 if(!listing)return;
 listings.set(source.id,listing);
 const volume=memoryVolume(source);if(!save||!volume||qa)return;
 void saveScanMemory(app.getPath('userData'),volume,source.path,listing,routingEntriesUnder(source.path)).catch(()=>{/* Only a cache. */});
}
function loadRememberedScans(){
 const connected=new Set(state.sources.map(source=>source.id));
 for(const id of [...listings.keys()])if(!connected.has(id))listings.delete(id);
 for(const id of [...scanMemoryLoaded])if(!connected.has(id))scanMemoryLoaded.delete(id);
 for(const source of state.sources){
  const volume=memoryVolume(source);if(!volume||qa||scanMemoryLoaded.has(source.id))continue;
  scanMemoryLoaded.add(source.id);
  void loadScanMemory(app.getPath('userData'),volume,source.path).then(memory=>{
   if(!memory||!state.sources.some(item=>item.id===source.id&&item.path===source.path))return;
   // A listing made since connecting is newer.
   if(!listings.has(source.id))listings.set(source.id,memory.listing);
   primeRouting(memory.routing);
  });
 }
}
/** Remember that a device finished a scan (with the cameras it read) or a verified import, for the reconnection notice and Drives. */
function noteDevice(source:Source,event:'scan'|'import',cameras?:SourceCameraInfo){if(qa)return;const now=new Date().toISOString();recordDeviceHistory(state.preferences.deviceHistory??={},source,event,now,driveCameraRecord(cameras,now));void save().catch(()=>{});}
/** A chosen folder shows the capacity of the volume it lives on. */
/** A chosen folder shows the capacity of the volume it lives on: re-read it for that folder, every other folder on the
 * same drive and the jobs reading them (a finished job's card shows its own copy of the source). */
async function updateFolderCapacity(source:Source){
 if(source.transport!=='folder')return;
 const capacity=await folderCapacity(source.path);if(capacity.total===undefined)return;
 const same=(item:Source)=>item.id===source.id||(item.transport==='folder'&&!!source.drive&&item.drive?.volumeId===source.drive.volumeId);
 for(const [id,entry] of folders)if(same(entry.source))folders.set(id,{...entry,source:{...entry.source,...capacity}});
 state.sources=state.sources.map(item=>same(item)?{...item,...capacity}:item);
 for(const job of state.jobs)if(same(job.source))job.source={...job.source,...capacity};
}
function publishDevices(){state.newDevices=[...selection.newDevices];state.reconnectedDevices=[...selection.reconnectedDevices];}
const reusableScan=(source:Source)=>source.transport==='camera'?undefined:listings.get(source.id);
/** The used bytes of a whole drive (not a folder or a camera), which a listing of it is measured against when nothing better is known. */
const usedBytes=(source:Source)=>source.transport!=='camera'&&source.transport!=='folder'&&source.total!==undefined&&source.free!==undefined?source.total-source.free:0;
const sessionRules:Preferences['unknownRules']=state.sessionUnknownRules={};
/** Reserved destination plans for one source. A review holds one until applied. */
interface Prepared {/** Set by applyReview only: this import's review was shown and applied with "delete from the source" ticked. */deleteSourceDuplicates?:true;/** The job this plan was parked from: its id (log lines), and whether it was an organization, so Continue keeps it one. */origin?:{jobId:string;organization?:boolean;folders?:string[]};/** What this was planned from, to plan again with file dates. */request:RunRequest;useFileDate?:boolean;handling?:'keep'|'folder';/** Unknown files planning left or filed apart (all of them; the review carries a capped list). */noMetadata?:NoMetadataSummary;/** The drives read and written, for the time-left model. */eta:{source:DriveInfo;destinations:DriveInfo[]};problems:ProblemFile[];review:Review;prefs:Preferences;options:OrganizeOptions;inventory:Inventory;space?:DestinationSpace[];stage?:{path:string;cleanup():Promise<void>};/** Files left out of the plans because of an error; `text` is the English reason for reports. */failures:{path:string;error:Message;text:string}[];skipErrors:boolean;/** Duplicate detection stage 1 findings, recorded in each library after the job. */duplicates?:PlanDuplicates;/** An import: files already in the backup under older folder rules (skipped there) and families copied whole because only some members were. */elsewhere?:{files:number;partialFamilies:number;skipped:{size:number;candidates:number}[]};}
let reviewed:Prepared|undefined;
let reviewControl:AbortController|undefined;
const store=()=>path.join(app.getPath('userData'),'settings.json');
// A Duplicates scan holds the library's drive: imports and organizations wait for it (they are refused while it runs, queued jobs start after it).
/** Library roots a running job writes to; a Duplicates scan of one of them is stale afterwards. */
const touchedLibraries=new Map<string,string[]>();
const busy=()=>active.size>0||!!duplicateControl;
/** Refuses an operation while a job, a Remove duplicates scan or a review holds the drives. */
const internalWork=():InternalWork=>({active:active.size>0,duplicateScan:!!duplicateControl,misplacedCheck:!!misplacedControl,resuming:resumingOrganizations.size>0});
/** Refuses an action the shared gates (gates.ts) hold back; the screens disable the same buttons from AppState.blocked. */
function refuse(action:GatedAction){const why=blockedActions(state,internalWork())[action];if(why)throw new MessageError(why);}
function assertIdle(key:'error.busy'|'error.busyResume'|'error.busyScan'='error.busy'){if(busy()||state.review||state.busyReview)throw new MessageError(key);}
// CPU and memory limits (Settings > Performance): applied to the next job; pools restart when idle (releaseIfIdle).
const applyLimits=()=>{setResourceLimits({maxCpuThreads:state.preferences.maxCpuThreads,memoryLimitMB:state.preferences.memoryLimitMB});log('detailed','resources','limits',{threads:state.preferences.maxCpuThreads,memoryMB:state.preferences.memoryLimitMB});};
let lastUsageMB=0,overLimit=false;
const resourceUse=():ResourceUse=>{const host=hostNow(),limits=resourceLimits();return {threads:limits.maxCpuThreads,memoryMB:Math.round(lastUsageMB),limitMB:limits.memoryLimitMB,cores:host.cores,totalMemMB:Math.round(host.totalMemBytes/MB),memoryMaxMB:memoryRange(host).max,defaultThreads:defaultCpuThreads(host),defaultMemoryMB:defaultMemoryLimitMB(host),...(overLimit?{warning:true}:{})};};
const thumbnailSlots=limiter(()=>cpuWorkers(4));
const stateChannel=createStateChannel(update=>{if(window&&!window.isDestroyed())window.webContents.send('importer:updated',update);});
// Each job carries when it started running and when its current phase began, so elapsed time
// can be shown; both are stamped as the state is published.
const phases=new Map<string,Job['phase']>();
const phaseLog=new PhaseLog(),topologyLog=new TopologyLog(),activityLog=new ActivityLog();
function stampJobs(){
 const now=new Date().toISOString();phaseLog.observe(state.jobs,Date.now());
 for(const job of state.jobs){
  if(job.phase==='queued'){phases.set(job.id,job.phase);continue;}
  job.startedAt??=now;
  if(phases.get(job.id)!==job.phase){phases.set(job.id,job.phase);job.phaseStartedAt=now;}
 }
 if(phases.size>state.jobs.length*2){const live=new Set(state.jobs.map(job=>job.id));for(const id of phases.keys())if(!live.has(id))phases.delete(id);}
}
// Drives moved to the top (this session): their cards come first and their queued jobs start first.
let sourceOrder:string[]=[];
// When each error appeared and which ones the user cleared; clearing never touches the jobs.
const errorLog=new ErrorLog();
const errorCache=createErrorLogCache(errorLog);
const etaTracker=new EtaTracker();
/** The drive a path is on, as the time-left model remembers drives: the volume id (hashed before it is saved), kind, file system and whether it is external. */
function etaDrive(volumes:MountedVolume[],target:string,transport:string):DriveInfo{
 const volume=volumeOf(volumes,target);
 return {...(volume?.volumeId?{id:volume.volumeId}:{}),transport,fsType:volume?.fsType,external:volume?.external===true};
}
/** What a plan will do, as the time-left model counts it: files and bytes to copy, and files to verify and publish. */
function etaTotals(plans:TransferPlan[]){
 const entries=plans.flatMap(item=>destinationEntries(item)),copy=entries.filter(entry=>!entry.skip),bytes=copy.reduce((sum,entry)=>sum+entry.size,0);
 return {copying:{files:copy.length,bytes},verifying:{files:entries.length,bytes}};
}
// A stalled step sends no progress; republish so its time left can grow instead of freezing.
setInterval(()=>{if(state.jobs.some(isRunning)){logProgress(state.jobs);emit();}},5000).unref();
// Imports and organizations must not stall because the Mac slept or dimmed the display mid-run.
const awake=keepAwake(powerSaveBlocker);
let lastEmit=0;
const emit=()=>{lastEmit=Date.now();yieldListing();activityLoop?.wake();state.resources=resourceUse();state.logInfo=logInfo();state.duplicates={...dup,scopes:duplicateScopes()};state.blocked=blockedActions(state,internalWork());stampJobs();awake(state.jobs);stampEstimates(state,etaTracker,Date.now());state.errorLog=errorCache.refresh(state);state.sources=orderSources(publishSourceModes(state.sources,folders),sourceOrder);state.queueOrder=queueOrder(state.jobs,sourceOrder);stateChannel.publish(state);};
// Progress republishes at most 4 times a second while a job copies or verifies (the renderer is busy then), 10 otherwise. Phase changes and the final emit call emit() directly and are never dropped.
const progressEmit=throttled(()=>emit(),()=>state.jobs.some(job=>job.phase==='copying'||job.phase==='verifying')?250:100);
let saving:Promise<void>=Promise.resolve();
function save():Promise<void>{const data=JSON.stringify({preferences:state.preferences,history:state.history,organizationLocations,organizationFolders:state.organizationFolders,browseFolders},null,2);const write=saving.then(async()=>{await fs.mkdir(app.getPath('userData'),{recursive:true});const temp=store()+'.'+randomUUID()+'.new';const file=await fs.open(temp,'wx',0o600);try{await file.writeFile(data);await file.sync();}finally{await file.close();}await fs.rename(temp,store());await syncDirectory(app.getPath('userData'),{lenient:true});});saving=write.catch(()=>{});return write;}
/** Writes one operation report as a new file (never replacing one) and syncs it: userData/operation-reports/<job>/<name>. */
async function writeReport(jobId:string,name:string,value:unknown){
 const directory=path.join(app.getPath('userData'),'operation-reports',jobId);await fs.mkdir(directory,{recursive:true});
 const file=await fs.open(path.join(directory,name),'wx',0o600);try{await file.writeFile(JSON.stringify(value,null,2));await file.sync();}finally{await file.close();}
}
async function initializeRecoveryKey(){
 const directory=app.getPath('userData');await fs.mkdir(directory,{recursive:true});const keyPath=path.join(directory,'organization-recovery.key');
 try{await fs.lstat(keyPath);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;const temporary=keyPath+'.'+randomUUID()+'.new';const file=await fs.open(temporary,'wx',0o600);try{await file.writeFile(randomBytes(32));await file.sync();}finally{await file.close();}try{await fs.link(temporary,keyPath);await syncDirectory(directory,{lenient:true});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}finally{await unlinkEntry(temporary);}}
 const info=await fs.lstat(keyPath);if(!info.isFile()||info.isSymbolicLink())throw new Error('The organization recovery key is unavailable.');const key=await fs.readFile(keyPath);if(key.length!==32)throw new Error('The organization recovery key is invalid.');configureOrganizationRecovery(key);
}
/** History saved before entries carried their outcome: classified once from the English text, as the history page used to. */
function savedOutcome(value:unknown,title:Message,detail:Message):HistoryEntry['outcome']{if(value==='done'||value==='attention'||value==='stopped')return value;const heading=formatMessage(title,'en'),body=formatMessage(detail,'en');return /attention|error|fail/i.test(heading)||/\b[1-9][\d,]* errors?\b/i.test(body)?'attention':/stop|cancel/i.test(heading+' '+body)?'stopped':'done';}
async function load(){try{const data=JSON.parse(await fs.readFile(store(),'utf8'));state.preferences=normalizePreferences(data.preferences);state.organizeOptions=freshOrganizeOptions(state.preferences);applyLimits();state.organizationFolders=data.organizationFolders&&typeof data.organizationFolders==='object'?data.organizationFolders:{};browseFolders=Array.isArray(data.browseFolders)?data.browseFolders.filter((folder:unknown):folder is string=>typeof folder==='string'&&path.isAbsolute(folder)).slice(0,50):[];state.history=Array.isArray(data.history)?data.history.slice(0,50).flatMap((entry:Record<string,unknown>)=>{const title=savedMessage(entry?.title),detail=savedMessage(entry?.detail);return title&&detail&&typeof entry.id==='string'&&typeof entry.date==='string'?[{id:entry.id,date:entry.date,title,detail,outcome:savedOutcome(entry.outcome,title,detail)}]:[];}):[];organizationLocations=Array.isArray(data.organizationLocations)?data.organizationLocations.filter((item:OrganizationLocation)=>typeof item?.root==='string'&&typeof item.destination==='string'&&typeof item.volumeId==='string'&&within(item.root,item.destination)):[];}catch{/* First launch uses explicit setup. */}if(qa)state.preferences=normalizePreferences(undefined);}
function addHistory(title:Message,detail:Message,outcome:HistoryEntry['outcome']){state.history.unshift({id:randomUUID(),date:new Date().toISOString(),title,detail,outcome});state.history=state.history.slice(0,50);void save().catch(()=>{});}
async function allowed(file:string){if(isListedPath(file)){if(listedFile(file))return file;throw new Error('Choose this file or its source folder first.');}const real=await fs.realpath(file);for(const root of [...approved,...state.sources.map(s=>s.path),...chosenFolders(state.preferences,true).map(folder=>folder.path),...(catalogCoordinator?.libraries.filter(library=>library.online).map(library=>catalogCoordinator!.binding(library.libraryId)!.root)??[])])if(within(real,await fs.realpath(root).catch(()=>root)))return real;throw new Error('Choose this file or its source folder first.');}
/** Connected drives for Settings › Devices › Drive formats: disk images and nameless mounts are left out. */
function driveFormatsOf(volumes:MountedVolume[]):NonNullable<AppState['driveFormats']>{
 // The startup disk: "/" on macOS and Linux, the system drive's letter on Windows.
 const system=process.platform==='win32'?`${process.env.SystemDrive??'C:'}\\`.toLowerCase():'/';
 return volumes.filter(volume=>!volume.diskImage&&(volume.fsType||volume.name)).map(volume=>({path:volume.path,name:volume.name||volume.path,...(volume.fsType?{fsType:volume.fsType}:{}),...(volume.readOnly?{readOnly:true}:{}),...(volume.path.toLowerCase()===system?{system:true}:{})}));
}
/** Each USB camera's shutter count, read from the EXIF header of its newest photo through the camera (nothing is
 * copied), by camera id. `key` is the dates of its cards' last files: it is read again only when there are newer ones. */
const cameraShutter=new Map<string,{key:string;count?:number;note?:ShutterNote}>();
const shutterReading=new Set<string>();
const cameraKey=(cameraID:string)=>state.sources.filter(source=>source.transport==='camera'&&cameraOf(source).cameraID===cameraID).map(source=>source.details?.contents?.last??0).sort().join(',');
function applyCameraShutter(){
  for(const source of state.sources){
    if(source.transport!=='camera')continue;
    const known=cameraShutter.get(cameraOf(source).cameraID);
    if(known?.count!==undefined)source.details={...source.details,shutterCount:known.count,...(known.note?{shutterNote:known.note}:{})};
  }
}
/** Starts reading the shutter count of each camera whose catalog is complete (its cards' contents are known). */
function readCameraShutter(){
  for(const source of state.sources){
    if(source.transport!=='camera'||!source.details?.contents)continue;
    const {cameraID}=cameraOf(source),key=cameraKey(cameraID);
    if(shutterReading.has(cameraID)||cameraShutter.get(cameraID)?.key===key)continue;
    shutterReading.add(cameraID);
    void withNewestCameraPhoto(cameraID,file=>metadata(file,{details:false}))
      .then(read=>{cameraShutter.set(cameraID,{key,...(read?.shutterCount!==undefined?{count:read.shutterCount}:{}),...(read?.shutterNote?{note:read.shutterNote}:{})});log('detailed','camera','shutter-count',{camera:source.name,count:read?.shutterCount,note:read?.shutterNote});applyCameraShutter();emit();})
      .catch(error=>{cameraShutter.set(cameraID,{key});log('normal','camera','shutter-count-failed',{camera:source.name,error:toMessage(error)});})
      .finally(()=>shutterReading.delete(cameraID));
  }
}
async function refresh(){
 if(refreshing)return;refreshing=true;
 try{
  const volumes=mounts=await mountedVolumes();const chosen=chosenFolders(state.preferences),destinations=await Promise.all(chosen.map(folder=>volumeInfo(folder.path,volumes)));const found=qaFixtureRoot?[]:await getSources(volumes,{destinations});{const unanswered=qaFixtureRoot?[]:lastUnansweredCameras();if(JSON.stringify(unanswered)!==JSON.stringify(state.unansweredCameras??[])){state.unansweredCameras=unanswered.length?unanswered:undefined;if(unanswered.length)log('normal','camera','not-offered',{cameras:unanswered});}const loadingNow=qaFixtureRoot?[]:lastLoadingCameras();if(loadingNow.join('\n')!==(state.loadingCameras??[]).join('\n'))state.loadingCameras=loadingNow.length?loadingNow:undefined;}releaseMissingVolumes(volumes);dropStaleOriginals(volumes);
  state.destinationStatus=destinations;state.driveFormats=driveFormatsOf(volumes);await configureCatalog().catch(error=>log('normal','catalog','configure-warning',{error}));
  // Records go to the store at the configured destination a library lies beneath (or at a folder organized in place).
  registerDestinations([...chosen.map(folder=>recordsBase(folder.path)),...organizationLocations.filter(location=>location.folder).map(location=>location.destination)]);
  // A drive's records are shared by every computer using it: list this one in each connected store it is not in yet.
  for(const base of registeredDestinations())void joinStore(base).then(joined=>{if(joined)log('normal','records','store-joined',{base});},error=>log('normal','records','store-join-failed',{base,error:toMessage(error)}));
  // getSources leaves out the destinations, so every detected drive is a source.
  const detected=found;
  // Which card or drive each path holds now: a job started from here runs only on that one.
  await Promise.all([...detected,...Array.from(folders.values(),v=>v.source)].filter(source=>source.transport!=='camera').map(async source=>{source.medium=await mountedMedium(source.path,volumes);}));
  // A chosen folder the system now detects as a volume at the same path becomes that volume, still chosen.
  for(const source of detected){const selected=Array.from(folders.entries()).find(([,value])=>value.source.path===source.path);if(selected&&selected[0]!==source.id){folders.delete(selected[0]);folders.set(source.id,{source,backup:selected[1].backup});selection.replace(selected[0],source.id);}}
  state.sources=selection.apply([...detected,...Array.from(folders.values(),v=>v.source).filter(source=>source.transport==='folder'&&!detected.some(s=>s.path===source.path))],state.preferences.rememberedDevices??={},state.preferences.ignoredDevices??={},state.preferences.deviceHistory??={});publishDevices();loadRememberedScans();applyCameraShutter();readCameraShutter();
  const connected=new Set(state.sources.map(s=>s.id));for(const id of Object.keys(state.sourceInventories??{}))if(!connected.has(id)){delete state.sourceInventories![id];delete state.sourceCameraInfo?.[id];scanControls.get(id)?.abort();}for(const id of seen)if(!connected.has(id))seen.delete(id);
  // Automatic imports wait until every destination the copy policy needs is connected;
  // unqueued sources stay unseen and are picked up on a later refresh.
  const required=requiredDestinations(state.preferences),needed=chosen.flatMap((folder,position)=>folder.index<required?[destinations[position]!]:[]),ready=needed.length===required*(state.preferences.mediaLayout==='video-root'?2:1)&&needed.every(info=>info.available);
  // Automatic import only takes drives the user selected (now or on a previous connection).
  if(state.preferences.automatic&&ready){for(const source of state.sources.filter(s=>s.selected&&found.some(item=>item.id===s.id)&&!ejectingIds.has(s.id)))if(!seen.has(source.id)){seen.add(source.id);enqueue(source,folders.get(source.id)?.backup??false,true);}}
  // Folders' free space is re-read like a card's, so a capacity bar follows copies and deletions; so is a library's while a job runs on it.
  const shown=new Map([...state.sources,...state.jobs.map(job=>job.source)].map(source=>[source.id,source]));
  for(const source of shown.values())if(source.transport==='folder')await updateFolderCapacity(source);
  driveSampler?.setTargets(activityTargets(volumes,state.sources,destinations));topologyLog.observe(volumes,state.sources,destinations);
  dropStaleMisplaced();emit();pump();scheduleOldRecordsCheck();scheduleResidueCheck();
  const scope=JSON.stringify([chosenFolders(state.preferences,true),organizationLocations,destinations.map(info=>[info.path,info.available,info.volumeId])]);
  if(scope!==recoveryScope&&!recoveryRefresh.running){recoveryScope=scope;recoveryRefresh.request();}
  else recoveryRefresh.resume();
 }catch(error){state.error=toMessage(error);emit();}finally{refreshing=false;}
}
async function scanSource(source:Source){
 pauseCatalog();
 if(scanControls.has(source.id))return;
 if(source.transport==='camera')throw new MessageError('error.cameraScan');
 const control=new AbortController();cancelAutomaticChecks();scanControls.set(source.id,control);state.scanningSources=[...scanControls.keys()];emit();
 try{
  const previous=reusableScan(source),hint=await listingHint(source.path,undefined,false,scopeHint(previous?.files),usedBytes(source));let listing:Listing|undefined;
  await startScan(source,control.signal,(result,found)=>{listing=found;if(state.sources.some(item=>item.id===source.id&&item.path===source.path)){(state.sourceInventories??={})[source.id]=result;emit();}},summary=>{if(state.sources.some(item=>item.id===source.id&&item.path===source.path)){(state.sourceCameraInfo??={})[source.id]=summary;progressEmit();}},{unknownRules:{...state.preferences.unknownRules,...sessionRules},unknownDefault:state.preferences.unknownDefault,keepMacFiles:state.preferences.removeAppleDouble===false},(files,bytes,file,top)=>{const {share}=listingEstimate(hint,{files,bytes},top);(state.scanProgress??={})[source.id]={files,bytes,...(file?{file}:{}),...(share!==undefined?{share}:{})};progressEmit();},primeRouting,{reuse:previous,routing:routingEntriesUnder(source.path),volume:volumeOf(mounts,source.path)});
  keepListing(source,listing);noteDevice(source,'scan',state.sourceCameraInfo?.[source.id]);await updateFolderCapacity(source);
 }
 catch(error){const info=state.sourceCameraInfo?.[source.id];if(info)state.sourceCameraInfo![source.id]={...info,status:control.signal.aborted?'stopped':'error',...(!control.signal.aborted?{error:errorText(error)}:{})};if(!control.signal.aborted)throw error;}

 finally{scanControls.delete(source.id);delete state.scanProgress?.[source.id];state.scanningSources=[...scanControls.keys()];emit();void releaseIfIdle();}
}
let organizationListing:Promise<void>|undefined,organizationListingAgain=false;
/** One listing at a time. A request while one runs gets one more listing right after it, so a
 * change made meanwhile (an undo or resume that just finished) is always shown. */
function refreshOrganizations():Promise<void>{
 if(organizationListing){organizationListingAgain=true;return organizationListing;}
 const control=listingControl=new AbortController();
 return organizationListing=(async()=>{
  try{do{organizationListingAgain=false;await listOrganizations(control.signal);}while(organizationListingAgain&&!control.signal.aborted);}
  catch(error){
   if(!isAbort(error))throw error;
   // A job took the drive: what was read is kept, and the listing goes on once no job is using it.
   organizationListingAgain=false;state.organizationRecoveryPaused=true;recoveryRefresh.defer();
  }
 })().finally(()=>{organizationListing=undefined;if(listingControl===control)listingControl=undefined;});
}
/** Called on every state change: stops a listing a job now needs the drive for, and starts a deferred one when none does. */
function yieldListing(){
 // The converter gives way to any job at once; each step finishes from what is on disk, so it picks up later.
 if(listingControl){if(!listingControl.signal.aborted&&drivesInUse()){log('detailed','listing','yield',{reason:'a job needs the drive; what was read is kept'});listingControl.abort();}}
 else if(!drivesInUse()){if(state.organizationRecoveryPaused)log('detailed','listing','resume',{reason:'no job is using the drive'});recoveryRefresh.resume();}
}
async function listOrganizations(signal:AbortSignal){
 const configured=chosenFolders(state.preferences,true);
 const locations=[...organizationLocations];
 const add=(root:string,destination:string,volumeId:string)=>{if(within(root,destination)&&!locations.some(item=>item.root===root))locations.push({root,destination,volumeId});};
 // Every chosen backup folder, the video ones too whatever the current layout: a journal may be in either.
 for(const folder of configured)add(folder.path,recordsBase(folder.path),folder.volumeId);
 // And each photo folder's other-files folder beside it: the moves an organization made there are journaled there.
 for(const folder of configured)if(folder.role==='photos')add(siblingOtherFiles(folder.path),recordsBase(folder.path),folder.volumeId);
 // The previous list stays until each folder is read again, and is replaced folder by folder.
 const byRoot=new Map<string,NonNullable<AppState['organizationRecovery']>>();
 for(const job of state.organizationRecovery??[])byRoot.set(job.root,[...byRoot.get(job.root)??[],job]);
 // A journal of a records folder every backup folder on the drive reads is shown once.
 const publish=()=>{state.organizationRecovery=listedOnce([...byRoot.values()].flat());emit();};
 const listed=new Set<string>();state.organizationRecoveryLoading=true;state.organizationRecoveryPaused=false;emit();
 let looked=0;
 try{
  for(let position=0;position<locations.length;position++){
   signal.throwIfAborted();const location=locations[position]!;
   // A folder organized in place is listed while its own drive is present and unchanged.
   const status=location.folder?await volumeInfo(location.destination):locationStatus(location);
   if(!status?.available||status.volumeId!==location.volumeId)continue;
   listed.add(location.root);
   try{
    const found=await getOrganizationRecovery(location.root,{verifyContents:false,includeEnded:true,signal,onProgress:update=>{
     const share=Math.min(.99,(position+update.share)/locations.length),file=update.file||path.basename(location.root);
     // What the listing is doing now: converting a finished journal, reading a journal's events, or checking its entries.
     state.organizationRecoveryProgress=update.later?{phase:'planning',step:'later',completed:update.later.done,total:update.later.total,bytes:0,totalBytes:0,share,speed:0,file}
      :update.read!==undefined?{phase:'planning',step:'records',completed:update.read,total:update.total??0,bytes:0,totalBytes:0,share,speed:0,file}
      :{phase:'planning',step:'scanning',completed:looked+update.looked,total:0,bytes:0,totalBytes:0,share,speed:0,file};progressEmit();}});byRoot.set(location.root,found);looked+=found.reduce((sum,job)=>sum+job.files,0);
    // A folder holding journals can be resumed, rechecked or undone from the list: remember it.
    if(found.length&&!organizationLocations.some(item=>item.root===location.root&&item.volumeId===location.volumeId)){organizationLocations.push({root:location.root,destination:location.destination,volumeId:location.volumeId,...(location.folder?{folder:true}:{})});await save();}
    // The sibling backup folders those journals list are read too, on the same drive.
    for(const library of found.flatMap(job=>job.libraries??[]))if(!location.folder)add(library,location.destination,location.volumeId);
   }catch(error){if(isAbort(error))throw error;state.error=toMessage(error);}
   publish();
  }
  // Journals whose library folder is gone stay listed, flagged, while their destination is connected.
  for(const destination of [...new Set(configured.filter(folder=>folderOnline(folder)).map(folder=>recordsBase(folder.path)))]){
   for(const orphan of await orphanedJournals(destination).catch(()=>[])){if(!listed.has(orphan.root))byRoot.set(orphan.root,[]);listed.add(orphan.root);byRoot.get(orphan.root)!.push(orphan);}
  }
  // Folders not listed this time (drive away, or no longer configured) leave the list.
  for(const root of [...byRoot.keys()])if(!listed.has(root))byRoot.delete(root);
  publish();
 }finally{state.organizationRecoveryLoading=false;delete state.organizationRecoveryProgress;emit();}
}
async function rememberOrganization(root:string,prefs:Preferences){
 // A backup folder is remembered at the folder holding it (as its drive was), a folder organized in place at itself;
 // a photo folder's other-files folder beside it with that photo folder.
 const chosen=chosenFolders(prefs).find(item=>within(root,item.path)||item.role==='photos'&&pathKey(root)===pathKey(siblingOtherFiles(item.path))),volumeId=chosen?.volumeId;if(!chosen||!volumeId)throw new MessageError('error.organizationDestination');
 const folder=!chosenFolders(state.preferences).some(item=>item.path===chosen.path&&item.volumeId===volumeId),destination=folder?chosen.path:recordsBase(chosen.path);
 if(!organizationLocations.some(item=>item.root===root&&item.volumeId===volumeId))organizationLocations.push({root,destination,volumeId,...(folder?{folder:true}:{})});await save();
}
/** "2592 moved · 2592 originals kept for undo (49.0 GB) · 0 errors"; only true claims are made. */
function organizedText(moved:number,retained:number,retainedBytes:number,errors:number){return [message('job.moved',{count:moved}),retained?message('job.retained',{count:retained,size:{bytes:retainedBytes}}):undefined,message('job.errors',{count:errors})];}
/** `source`: the card a paused organization continues on, so its resume shows in the same place. */
async function resumeOrganizationJob(root:string,id:string,kind:'resume'|'finalize'|'undo'|'delete'='resume',source?:Source,folders?:string[],full=false){
 const operation=JSON.stringify([root,id]);if(resumingOrganizations.has(operation))return;
 assertIdle();
 if(!state.organizationRecovery?.some(item=>item.root===root&&item.id===id))throw new MessageError('error.recoveryListStale');
 const location=organizationLocations.find(item=>item.root===root&&(item.folder||!!locationFolder(item)));if(!location)throw new MessageError('error.organizationDestination');
 // Claim before disk validation yields: a fast recheck may finish while a
 // second request is still validating, making a later busy() check insufficient.
 resumingOrganizations.add(operation);
 try{
 await stopResidueCheck();
 await validateDestination(location.destination,state.sources,{identity:location.volumeId});
 assertIdle('error.busyResume');
 if(!location.folder&&!locationFolder(location))throw new MessageError('error.organizationDestination');
 const job:Job={id:randomUUID(),source:source??{id:'organization:'+id,name:'Library organization',path:root,transport:'folder'},organization:true,...(folders?{folders}:{}),phase:'verifying',detail:message(kind==='finalize'?'job.recheckFinalize':kind==='undo'?'job.recheckUndo':kind==='delete'?'job.recheckDelete':'job.recheckJournal'),errors:[],backup:false};state.jobs.unshift(job);const control=startJob(job);emit();
 if(kind!=='delete')etaTracker.plan(job.id,{kind:kind==='finalize'?'finalize':kind==='undo'?'undo':'organization',destinations:[etaDrive(mounts,root,'storage')]});
 traceJournal(job.id,root,id);
 void settle(withJob(job.id,async()=>{try{
  // Finalize and undo check every entry before changing any, then change them in turn.
  const stepProgress=(progress:OrganizationProgress)=>{const verifying=progress.step==='checking'||recordSteps.includes(progress.step);job.phase=verifying?'verifying':'copying';job.progress={phase:verifying?'verifying':'copying',step:progress.step,completed:progress.completed,total:progress.total,bytes:0,totalBytes:0,speed:0,file:progress.file};job.detail=recordsDetail(progress)??message(progress.step==='checking'?'job.stepChecking':progress.step==='releasing'?'job.stepReleasing':progress.step==='deleting'?'job.stepDeleting':'job.stepRestoring',{completed:progress.completed,total:progress.total});progressEmit();};
  const duplicates=state.organizationRecovery?.find(item=>item.root===root&&item.id===id)?.kind==='duplicates';
  if(kind==='finalize'){const released=await finalizeOrganization(root,id,control.signal,stepProgress);job.phase='complete';job.detail=duplicates?message('job.duplicatesReleased',{count:released.removed,size:{bytes:released.bytes}}):joined(message('job.released',{count:released.removed,size:{bytes:released.bytes}}),released.handedOff>0&&message('job.handedOff',{count:released.handedOff}));addHistory(message(duplicates?'history.duplicatesReleased':'history.organization'),job.detail,'done');}
  else if(kind==='undo'){const undone=await undoOrganization(root,id,control.signal,stepProgress);job.phase='complete';job.detail=duplicates?message('job.duplicatesUndone',{restored:undone.restored}):joined(message('job.undone',{restored:undone.restored,removed:undone.removed}),undone.handedOff>0&&message('job.handedOff',{count:undone.handedOff}));addHistory(message(duplicates?'history.duplicatesUndone':'history.organizationUndone'),job.detail,'done');}
  else if(kind==='delete'){const deleted=await deleteOrganizationRecovery(root,id,control.signal,stepProgress);job.phase='complete';job.detail=message('job.recoveryDeleted',{count:deleted.files,size:{bytes:deleted.bytes}});addHistory(message('history.recoveryDeleted'),job.detail,'done');}
  else{const result=await resumeOrganization(root,id,control.signal,progress=>{job.progress=progress;job.phase=recordSteps.includes(progress.step??'')?'verifying':'copying';job.detail=recordsDetail(progress)??message('job.resuming');progressEmit();},{full});job.errors=result.errors.map(text);job.phase=result.errors.length?'error':'complete';job.detail=joined(...organizedText(result.moved,result.retained,result.retainedBytes,result.errors.length));addHistory(message('history.organizationRecovery'),job.detail,result.errors.length?'attention':'done');}
 }catch(error){if(control.signal.aborted&&pausing.delete(job.id)){job.phase='stopped';job.paused=true;job.detail=message('job.organizationPaused');}else{job.phase=control.signal.aborted?'stopped':'error';job.detail=toMessage(error);if(!control.signal.aborted)addErrors(job,job.detail);}}finally{if(kind!=='finalize'&&kind!=='delete')touchedLibraries.set(job.id,[root]);
  // The job no longer holds the drives while the (possibly slow) recovery list is read again.
  catalogStopped.clear();catalogCoordinator?.markDirty();requestCatalogRefresh();delete job.stopping;active.delete(job.id);organizationJobIds.delete(job.id);await refreshOrganizations();
  // Undo puts files back where they were, so a backup folder check result for this library is dropped; click Check folder layout to run it again.
  finishJob(job);}})).finally(()=>{resumingOrganizations.delete(operation);void releaseIfIdle();});
 }catch(error){resumingOrganizations.delete(operation);throw error;}
}
/** The job line for the steps that read or convert organization records; undefined for any other step. */
function recordsDetail(progress:{step?:string;completed:number;total:number}):Message|undefined{
 const counts={count:progress.completed,total:progress.total};
 switch(progress.step){
  case 'history':return message('job.readingHistory',counts);
  case 'later':return message('job.readingLater',counts);
  case 'earlier':return message('job.readingEarlier',counts);
  case 'cleaning':return message('job.cleaning',counts);
  case 'measuring':return message('job.measuring',counts);
 }
}
/** Steps that read or check records before anything changes: the job is verifying while they run. */
const recordSteps=['history','later','earlier','cleaning','measuring'];
/** Planning progress as the interface shows it: checking (and, for organization, reading) files before anything is written. */
function planningProgress(count:number,file:string,detail?:Parameters<PlanProgress>[2]):Progress{return {phase:'planning',step:detail?.step??'checking',completed:count,total:detail?.total??0,bytes:detail?.bytes??0,totalBytes:detail?.totalBytes??0,...(detail?.share!==undefined?{share:detail.share}:{}),speed:0,file};}
/** Files staged from a USB camera so far (the camera reports counts, not bytes or names). */
/** What a listing is measured against, in this order: what this source's last listing found in the scope (`known`), else the
 * remembered size of the last listing of the scope, else the used bytes of the drive (`used`, a whole drive only). */
async function listingHint(root:string,folders:string[]|undefined,backup:boolean,known?:ListingHint,used=0):Promise<ListingHint|undefined>{
 return known??await loadListingHint(app.getPath('userData'),root,folders,backup).catch(()=>undefined)??(used>0?{bytes:used}:undefined);
}
/** The listing hint (see listingHint), and remembering the new size when the listing ends. */
async function listingOptions(root:string,folders:string[]|undefined,backup:boolean,known?:ListingHint,used?:number):Promise<{listingHint?:ListingHint;onListed:(files:number,bytes:number)=>void}>{
 const store=app.getPath('userData'),hint=await listingHint(root,folders,backup,known,used);
 return {...(hint?{listingHint:hint}:{}),onListed:(files,bytes)=>{void rememberListing(store,root,folders,backup,files,bytes).catch(()=>{/* Only an estimate. */});}};
}
/** English text of an error, for reports and dialogs outside the renderer. */
function errorText(error:unknown){return error instanceof Error?error.message:String(error);}
function enqueue(source:Source,backup=false,automatic=false){
 const existing=state.jobs.find(j=>j.source.id===source.id&&isLive(j));
 if(existing){if(!automatic)automaticallyQueued.delete(existing.id);return;}
 // A paused import of this source continues: the same job, from where it stopped.
 const paused=state.jobs.find(j=>j.source.id===source.id&&j.phase==='stopped'&&j.paused&&!j.organization&&pausedImports.has(j.id));
 if(paused){reviveImport(paused);if(automatic)automaticallyQueued.add(paused.id);seen.add(source.id);return;}
 const job:Job={id:randomUUID(),source,phase:'queued',detail:message('job.waiting'),errors:[],backup};
 for(const previous of state.jobs)if(previous.source.id===source.id&&['complete','stopped','error'].includes(previous.phase))delete previous.inventory;
 state.jobs.unshift(job);if(automatic)automaticallyQueued.add(job.id);seen.add(source.id);
 const finished=state.jobs.filter(j=>['complete','stopped','error'].includes(j.phase));if(finished.length>30){const remove=new Set(finished.slice(30).map(j=>j.id));state.jobs=state.jobs.filter(j=>!remove.has(j.id));void dropPausedImports();}
}
/** The one way a job starts running: it can be stopped, and it holds the queue and the automatic checks. */
function startJob(job:Job):AbortController{
 const control=new AbortController();pauseCatalog();cancelAutomaticChecks();active.set(job.id,control);if(job.organization)organizationJobIds.add(job.id);return control;
}
/** The one way a running job ends: its libraries' duplicate scan goes stale, its holds are released and the queue moves on. */
function finishJob(job:Job){
 void duplicatesStale(touchedLibraries.get(job.id)??[]);forgetMisplaced(touchedMisplaced(state.misplacedFiles,touchedLibraries.get(job.id)??[]));touchedLibraries.delete(job.id);
 catalogStopped.clear();catalogCoordinator?.markDirty();requestCatalogRefresh();delete job.stopping;active.delete(job.id);organizationJobIds.delete(job.id);reservations.delete(job.id);automaticallyQueued.delete(job.id);
 // A job parked for its review, or queued again to ask later, is not over: it runs with the same choices.
 if(job.organization&&organizationRuns.has(job.id)&&job.phase!=='queued'&&!reviewed&&!state.busyReview)state.organizeOptions=freshOrganizeOptions(state.preferences);
 emit();pump();if(!active.size&&!state.jobs.some(item=>item.phase==='queued'))scheduleAutomaticChecks();void releaseIfIdle();
 void maybeAutoEject(job);
}

/** Ejecting a drive or removing a folder needs the app's own state and nothing else; the platform command is injected in tests. */
function holdsBackup(source:Source):boolean{return !!source.path&&chosenFolders(state.preferences,true).some(folder=>within(folder.path,source.path));}
/** Ids of drives being ejected now (published as state.ejecting). */
const ejectingIds=new Set<string>();
function setEjecting(source:Source,ejecting:boolean){if(ejecting)ejectingIds.add(source.id);else ejectingIds.delete(source.id);state.ejecting=[...ejectingIds];emit();}
/** Refuses work on a source, or on a folder inside it, while its drive is being ejected. */
function assertNotEjecting(target:{id?:string;path?:string}){const found=ejectingSource({sources:state.sources,ejecting:[...ejectingIds]},target);if(found)throw new MessageError('error.ejectInProgress',{name:found.name});}
/** What ejecting looks at: every job, scan, review and check, by path. */
function ejectView():EjectView{
 return {sources:state.sources,jobs:state.jobs,review:state.review,busyReview:state.busyReview,reviewSourceId:state.reviewSourceId,scanningSources:[...scanControls.keys()],duplicates:dup,ejecting:[...ejectingIds],
  busyPaths:[...(misplacedControl||misplacedTask?misplacedPaths:[]),...(residueControl||residueTask?residuePaths:[])]};
}
function forgetSource(source:Source){
 folders.delete(source.id);seen.delete(source.id);selection.drop(source.id);
 // A removed folder no longer grants access to its files (thumbnails, EXIF).
 approved.delete(source.path);
 state.sources=state.sources.filter(item=>item.id!==source.id);
 // A job that is running, queued, paused or deleting originals is never dropped.
 const gone=state.jobs.filter(job=>job.source.id===source.id&&!isLive(job)&&!job.deletingOriginals&&!(job.phase==='stopped'&&job.paused===true));
 for(const job of gone)importedOriginals.delete(job.id);
 state.jobs=state.jobs.filter(job=>!gone.includes(job));
 delete state.sourceInventories?.[source.id];delete state.sourceCameraInfo?.[source.id];
 publishDevices();emit();
}
function ejectDeps():EjectDeps{return {view:ejectView,holdsBackup,setEjecting,ejectVolume:async mountPath=>{await releaseIfIdle();return ejectVolume(mountPath,undefined,undefined,{destinations:chosenFolders(state.preferences,true).map(folder=>folder.path)});},forget:forgetSource};}
/** Auto-eject: a card or drive whose import finished clean and verified is ejected when Settings say so (after Delete originals, when that is offered). */
async function maybeAutoEject(job:Job){
 const source=state.sources.find(item=>item.id===job.source.id);
 const skipped=(reason:string)=>{log('normal','eject','auto-eject-skipped',{name:source?.name,reason},job.id);if(source)addHistory(text(source.name),message('history.autoEjectSkipped',{name:source.name}),'attention');};
 try{
  const decision=source?autoEjectDecision(ejectView(),job,source,state.preferences,holdsBackup):'no';
  if(decision==='busy')return skipped('in use');
  if(!source||decision!=='eject')return;
  await ejectSource(ejectDeps(),source);
  log('normal','eject','auto-ejected',{name:source.name,path:source.path},job.id);
  addHistory(text(source.name),message('history.autoEjected',{name:source.name}),'done');
 }catch(error){
  log('normal','eject','auto-eject-failed',{name:source?.name,error:error instanceof Error?error.message:String(error)},job.id);
  if(!source)return;
  if(error instanceof MessageError&&(error.key==='error.ejectBusy'||error.key==='error.ejectInUse'||error.key==='error.ejectInProgress'))return skipped(error.key);
  addHistory(text(source.name),message('history.autoEjectFailed',{name:source.name,error:error instanceof Error?error.message:String(error)}),'attention');
 }
}

function pump(){if(state.review||state.busyReview||organizationJobIds.size||duplicateControl)return;while(active.size<state.preferences.parallel){
 const running=state.jobs.filter(item=>active.has(item.id)).map(item=>item.source.drive);
 // Folders on one physical device share its stream limit; jobs on other devices still run in parallel.
 const job=nextRunnable(state.jobs,sourceOrder,item=>deviceHasRoom(item.source.drive,running)&&!(item.awaitingConfirmation&&(!!state.review||state.busyReview||active.size>0||!!duplicateControl)));if(!job)break;delete job.awaitingConfirmation;
 const organization=organizationQueue.get(job.id);if(organization&&active.size)break;
 organizationQueue.delete(job.id);if(organization)organizationRuns.set(job.id,organization);misplacedControl?.abort();residueControl?.abort();const control=startJob(job);
 const skip=skipRequests.get(job.id);skipRequests.delete(job.id);
 void settle(withJob(job.id,()=>run(job,control,organization??{prefs:jobPreferences(job),reorganize:false,...(job.useFileDate?{useFileDate:true}:{}),...(job.noMetadataHandling?{handling:job.noMetadataHandling}:{}),...(job.unknownConfirmed?{confirmed:true}:{}),...skip}))).finally(()=>{if(job.phase==='error')job.retryable=true;finishJob(job);});
 if(organization)break;
}}
// Nothing here may touch a drive once the work is done, so macOS can eject it at once. exiftool and the
// hashing threads start again on demand. Closed only while no job, scan, review, organization or check
// could use them; the idle test and the closing calls run in the same turn, so nothing starts in between.
let inspecting=0,releasing:Promise<void>|undefined;
const idle=()=>!hardwareTest&&!active.size&&!scanControls.size&&!misplacedControl&&!misplacedTask&&!residueControl&&!residueTask&&!state.busyReview&&!reviewControl&&!resumingOrganizations.size&&!recoveryRefresh.running&&!inspecting&&!duplicateControl&&!originalsControls.size;
function releaseIfIdle():Promise<void>{
 scheduleCatalogRefresh();if(releasing||!idle())return releasing??Promise.resolve();
 if(checksPending){scheduleAutomaticChecks();return Promise.resolve();}
 const work=Promise.allSettled([closeMetadata(),terminateHasher()]).then(()=>{});
 releasing=work.finally(()=>{releasing=undefined;});
 return releasing;
}
// Checks that read the whole library wait a while after the last job, scan or review ends, and
// never start once something new has begun.
const AUTOMATIC_CHECK_DELAY=30000;
let checkTimer:NodeJS.Timeout|undefined,checksPending=false;
function cancelAutomaticChecks(){if(checkTimer){clearTimeout(checkTimer);checksPending=true;}checkTimer=undefined;}
function scheduleAutomaticChecks(){
 if(qa||quitting)return;cancelAutomaticChecks();checksPending=false;
 checkTimer=setTimeout(()=>{checkTimer=undefined;scheduleOldRecordsCheck();scheduleResidueCheck(true);},AUTOMATIC_CHECK_DELAY);checkTimer.unref();
}
// A check reading a drive that was unplugged stops; mounts in the last refresh are remembered.
let knownMounts=new Set<string>();
function releaseMissingVolumes(volumes:MountedVolume[]){
 const mounts=new Set(volumes.map(volume=>volume.path));
 for(const mount of knownMounts)if(!mounts.has(mount)&&mount!==path.parse(mount).root){
  if(misplacedControl&&misplacedPaths.some(item=>within(item,mount)))misplacedControl.abort();
  if(residueControl&&residuePaths.some(item=>within(item,mount)))residueControl.abort();
 }
 knownMounts=mounts;
}
// Read-only check of each connected destination's backup folder for files outside the folder the
// rules give them. It runs only when the user clicks Check folder layout, and only while nothing else runs.
let misplacedControl:AbortController|undefined,misplacedTask:Promise<void>|undefined,misplacedPaths:string[]=[];
/** Where a destination's saved placement memory lives: one per volume and library, valid for the folder rules it was made under. */
function placementOf(prefs:Preferences,index:number,useFileDate=false){
 const single=slotPreferences(prefs,index),library=backupLibrary(single);
 return {library,id:placementId(single.destinationIds[0]!,library.root,library.videoRoot),scope:rulesScope(ruleOptions(single,useFileDate))};
}
// Files an import or organization placed are remembered as in place, so the next folder check does not read them
// again. This runs after the job is done, never holds it up, and the next check waits for it.
let placementWork:Promise<void>=Promise.resolve();
/** Outcomes of one job, by source: what each file actually came to at each destination. */
type Outcomes=Map<string,DestinationOutcome[]>;
/** Remembers where an import's files actually are as in place, and that the library was last filled under these rules (the record's
 * scope: a later import looks for files under other folders only when the rules differ). An organization's entries are dropped
 * instead (its plan is not where files ended up), keeping the scope; the next folder check reads that library again.
 * After a run with errors the scope is not claimed: another scope's record stays (an organization's is forgotten), so the next import looks. */
function rememberPlaced(plans:TransferPlan[],prefs:Preferences,outcomes:Outcomes|undefined,useFileDate=false,complete=true){
 if(qa)return;
 inspecting++;
 const work=placementWork.then(async()=>{
  try{
   for(const [index,plan] of plans.entries()){
    // Placement memory is kept per library; folders on two drives are not one library, so nothing is remembered for them.
    if(!prefs.destinations[index]||!libraryAnchor(prefs,index))continue;
    const {library,id,scope}=placementOf(prefs,index,useFileDate);
    if(!complete&&await placementScope(app.getPath('userData'),id)!==scope){if(!outcomes)await forgetPlacement(app.getPath('userData'),id);continue;}
    if(!outcomes){await replacePlacement(app.getPath('userData'),id,scope,[]);continue;}
    await rememberEntries(app.getPath('userData'),id,scope,library.source,[library.root,...(library.videoRoot?[library.videoRoot]:[])],placedOutcomes(outcomes.values(),index));
   }
  }finally{inspecting--;void releaseIfIdle();}
 }).catch(()=>{/* Only a cache: the next check reads everything. */});
 placementWork=work;
}
/** A result is never refreshed by itself: one a job touched, or computed for other rules or another drive, is dropped and the prompt returns. */
function forgetMisplaced(destinations:string[]){for(const destination of destinations)delete state.misplacedFiles?.[destination];}
function dropStaleMisplaced(){forgetMisplaced(staleMisplaced(state.misplacedFiles,state.preferences,state.destinationStatus,sessionRules));}
/** A click on Check folder layout wins over the automatic leftover-files check, which is stopped; other work makes it refuse. */
function checkBackupFolder(index:number){
 refuse('backupCheck');
 if(!state.preferences.destinations[index])throw new MessageError('error.chooseDestination');
 const prefs=state.preferences,control=new AbortController(),path0=prefs.destinations[index]!;
 const info=state.destinationStatus?.find(item=>item.path===path0);
 if(!info?.available||info.volumeId!==prefs.destinationIds?.[index])throw new MessageError('error.backupCheckDrive');
 misplacedControl=control;misplacedPaths=[path0];(state.misplacedProgress??={})[path0]=planningProgress(0,'',{step:'listing',total:0,bytes:0,totalBytes:0});
 const task:Promise<void>=(async()=>{
  await stopResidueCheck();
  const snapshot=snapshotPreferences(index),destination=snapshot.destinations[0]!,scope=misplacedScope(prefs,index,state.destinationStatus,sessionRules);
  const videoStatus=snapshot.mediaLayout==='video-root'?state.destinationStatus?.find(item=>item.path===snapshot.videoDestinations[0]):undefined;
  if(videoStatus&&(!videoStatus.available||videoStatus.volumeId!==snapshot.videoDestinationIds[0]))throw new MessageError('error.backupCheckDrive');
  const library=backupLibrary(snapshot);
  const status=state.destinationStatus?.find(item=>item.path===destination),folder=(item:string)=>fs.lstat(item).then(stat=>stat.isDirectory()&&!stat.isSymbolicLink(),()=>false);
  if(!status?.available||status.volumeId!==snapshot.destinationIds?.[0])throw new MessageError('error.backupCheckDrive');
  // Both backup folders must exist to be compared; the first import creates them. Say so instead of doing nothing.
  if(!await folder(library.root)||library.videoRoot&&!await folder(library.videoRoot)){(state.misplacedFiles??={})[destination]={count:0,bytes:0,checkedAt:new Date().toISOString(),scope,missing:true};return;}
  await placementWork;
  const place=placementOf(snapshot,0),memory=qa?undefined:await loadPlacement(app.getPath('userData'),place.id,place.scope);
  const found=await findMisplaced(library.source,library.root,{...(memory?{inPlace:(relative:string,size:number,mtimeNs:bigint,ino:bigint)=>placedMatches(memory,relative,size,mtimeNs,ino)}:{}),...ruleOptions(snapshot),...(library.videoRoot?{videoRoots:[library.videoRoot]}:{}),...(library.sourceFolders?{sourceFolders:library.sourceFolders}:{}),...await listingOptions(library.source,library.sourceFolders,false)},file=>metadata(file,{details:false}),control.signal,(count,file,detail)=>{(state.misplacedProgress??={})[destination]=planningProgress(count,file,detail);progressEmit();});
  if(control.signal.aborted)return;
  // A library with files outside their folders is not recorded as filled under rules it does not follow: an import must still look for them.
  if(!qa&&(found.count===0&&!found.failures||await placementScope(app.getPath('userData'),place.id)===place.scope))await replacePlacement(app.getPath('userData'),place.id,place.scope,found.placed).catch(()=>{/* Only a cache. */});
  (state.misplacedFiles??={})[destination]={count:found.count,bytes:found.bytes,checkedAt:new Date().toISOString(),scope};dropStaleMisplaced();emit();
 })().catch(error=>{if(!control.signal.aborted)state.error=message('error.backupFolderCheck',{error:toMessage(error)});}).finally(()=>{delete state.misplacedProgress?.[path0];if(misplacedControl===control)misplacedControl=undefined;if(misplacedTask===task)misplacedTask=undefined;emit();scheduleResidueCheck();void releaseIfIdle();});
 misplacedTask=task;emit();
}
// Leftovers of interrupted runs: staging files and receipts beside media, index and organization
// scratch files, and camera and preview folders in the system temporary folder. Looked for while
// nothing runs (after imports and organizations finish and when a destination connects) and
// removed at once; copies a re-import could continue wait for Clean up.
let residueItems:ResidueItem[]=[];
let residueControl:AbortController|undefined,residueTask:Promise<void>|undefined,residueScope='',residuePaths:string[]=[];
/** The backup folders of connected destinations, and folders organized in place on connected drives. */
async function residueRoots():Promise<string[]>{
 const prefs=state.preferences,roots:string[]=[];
 for(const folder of chosenFolders(prefs))if(folderOnline(folder))roots.push(folder.path);
 // Each photo folder's other-files folder beside it, once something went there: imports stage and publish there too.
 for(const folder of chosenFolders(prefs))if(folder.role==='photos'&&folderOnline(folder)){const other=siblingOtherFiles(folder.path);if(await fs.stat(other).then(stat=>stat.isDirectory(),()=>false))roots.push(other);}
 for(const location of organizationLocations){const status=location.folder?await volumeInfo(location.destination).catch(()=>undefined):locationStatus(location);if(status?.available&&status.volumeId===location.volumeId)roots.push(location.root);}
 // A folder inside another one is looked through with it.
 return [...new Set(roots)].filter((root,_index,all)=>!all.some(other=>other!==root&&within(root,other)));
}
// The automatic check also waits for the backup folder check, which rewrites index files; Clean up does not.
const residueIdle=(manual=false)=>!active.size&&!resumingOrganizations.size&&(manual||!misplacedControl)&&!state.review&&!state.busyReview&&!state.jobs.some(job=>job.phase==='queued');
function scheduleResidueCheck(force=false){
 if(qa||(!force&&checkTimer))return;
 // Something running now: look again once it is idle (any later refresh or finished job).
 if(!residueIdle()||residueTask){residueScope='';return;}
 const scope=JSON.stringify([chosenFolders(state.preferences),organizationLocations,state.destinationStatus?.map(info=>[info.path,info.available,info.volumeId])]);
 if(!force&&scope===residueScope)return;
 residueScope=scope;void checkResidue(false);
}
/** Find leftovers and remove them; `all` also removes copies a re-import could continue. */
function checkResidue(all:boolean):Promise<void>{
 const control=new AbortController();residueControl=control;
 state.residue={...state.residue??{files:0,bytes:0,resumable:{files:0,bytes:0}},checking:true};emit();
 const task:Promise<void>=(async()=>{
  const roots=await residueRoots();residuePaths=roots;
  // Looking is a share of the folders walked; removing counts the leftovers found. Both show in the settings row.
  const show=(progress:Progress)=>{if(state.residue)state.residue.progress=progress;progressEmit();};
  const found=await findResidue(roots,{temporary:os.tmpdir(),signal:control.signal,onProgress:scan=>show({phase:'planning',step:'scanning',completed:scan.looked,total:0,bytes:0,totalBytes:0,...(scan.total>0?{share:Math.min(.99,scan.done/scan.total)}:{}),speed:0,file:scan.file})});
  // Cleaned when something can go: files beyond the copies kept (automatic cleanup keeps resumable and kept copies, every cleanup recoverable ones), or receipts to close.
  const work=found.files>(all?0:found.resumable.files+found.kept.files)+found.recoverable.files||found.items.some(item=>item.kind==='receipt'&&!!item.rid);
  const {removed,left}=work?await cleanResidue(found,{keepResumable:!all,signal:control.signal,onProgress:(done,total,bytes,totalBytes,file)=>show({phase:'copying',step:'deleting',completed:done,total,bytes,totalBytes,speed:0,file})}):{removed:{files:0,bytes:0},left:found};
  const now=new Date().toISOString(),cleaned=removed.files?{...removed,at:now}:state.residue?.cleaned;
  residueItems=left.items;
  state.residue={files:left.files,bytes:left.bytes,resumable:left.resumable,...(left.kept.files?{kept:left.kept}:{}),recoverable:left.recoverable,...(left.unbound?.files?{unbound:left.unbound}:{}),checkedAt:now,...(cleaned?{cleaned}:{})};
  // Ended organizations the cleanup deleted leave the list.
  if(removed.files)void refreshOrganizations();
 })().catch(error=>{if(!control.signal.aborted)state.error=message('error.residueCleanup',{error:toMessage(error)});}).finally(()=>{if(residueControl===control)residueControl=undefined;if(residueTask===task)residueTask=undefined;if(control.signal.aborted)residueScope='';if(state.residue){delete state.residue.checking;delete state.residue.progress;}emit();void releaseIfIdle();});
 residueTask=task;return task;
}
/** Anything about to write waits for a running cleanup to stop. */
async function stopResidueCheck(){residueControl?.abort();await residueTask;}
// Clean up for one stopped or paused job: only what its runs provably left (receipts carrying its id, its journals'
// scratch, its temporary folders). It runs as the residue task, so anything about to write stops it first.
const jobCleanupFound=new Map<string,Residue>();
const emptyLeftovers=()=>({direct:{files:0,bytes:0},staged:{files:0,bytes:0},organization:{files:0,bytes:0},temporary:{files:0,bytes:0},receipts:0,recoverable:{files:0,bytes:0}});
function jobForCleanup(jobId:string):Job{
 const job=state.jobs.find(item=>item.id===jobId);
 if(!job||!cleanupOffered(job)||active.has(job.id)||originalsControls.has(job.id))throw new MessageError('error.cleanupStale');
 // Choices being applied to its same-name conflicts are writing for it: Clean up waits for them.
 if(cleanupLocked(state)||active.size||resumingOrganizations.size||duplicateControl||conflictRuns.has(job.id))throw new MessageError('error.cleanupBusy');
 return job;
}
function residueWork<T>(work:(signal:AbortSignal)=>Promise<T>):Promise<T>{
 const control=new AbortController();residueControl=control;
 const task=work(control.signal),settled=task.then(()=>{},()=>{}).finally(()=>{if(residueControl===control)residueControl=undefined;if(residueTask===settled)residueTask=undefined;void releaseIfIdle();});
 residueTask=settled;return task;
}
async function measureJobCleanup(jobId:string){
 jobForCleanup(jobId);await stopResidueCheck();const job=jobForCleanup(jobId);
 forgetTraces(id=>state.jobs.some(item=>item.id===id));
 const scope={job:job.id,...runTrace(job.id)??{roots:[],journals:[],temporary:[]}};
 job.leftovers={...emptyLeftovers(),checking:true};emit();
 try{
  const found=await residueWork(signal=>findRunResidue(scope,{signal}));
  jobCleanupFound.set(job.id,found);
  job.leftovers={...runLeftoverGroups(found),checkedAt:new Date().toISOString()};
  log('normal','job','cleanup-measured',{roots:scope.roots,journals:scope.journals.map(item=>item.id),folders:scope.temporary,...job.leftovers},job.id);
 }catch(error){job.leftovers={...emptyLeftovers(),...(isAbort(error)?{}:{error:toMessage(error)})};}
 finally{emit();}
}
async function cleanJob(jobId:string){
 jobForCleanup(jobId);await stopResidueCheck();const job=jobForCleanup(jobId);
 const found=jobCleanupFound.get(job.id);if(!found||!job.leftovers?.checkedAt)throw new MessageError('error.cleanupStale');
 jobCleanupFound.delete(job.id);
 // A paused import's kept copies are among what was measured: Clean up removes them, and the job no longer continues.
 const carry=pausedImports.get(job.id);if(carry){pausedImports.delete(job.id);releasePausedCopies(carry.copies);}
 const measured=job.leftovers;job.leftovers={...measured,cleaning:true};emit();
 try{
  // Exactly what the confirmation listed, each item only while it is still the file found.
  const {removed,left}=await residueWork(signal=>cleanResidue(found,{signal,onProgress:(done,total,bytes,totalBytes,file)=>{if(job.leftovers)job.leftovers.progress={phase:'copying',step:'deleting',completed:done,total,bytes,totalBytes,speed:0,file};progressEmit();}}));
  const at=new Date().toISOString(),wasPaused=!!job.paused;
  markCleaned(job);organizationQueue.delete(job.id);
  job.leftovers={...runLeftoverGroups(left),checkedAt:at,cleaned:{...removed,at}};
  job.detail=message('job.cleanedUp',{count:removed.files,size:{bytes:removed.bytes}});
  log('normal','job','cleaned-up',{removed,left:runLeftoverGroups(left),wasPaused},job.id);
 }catch(error){job.leftovers={...measured,...(isAbort(error)?{}:{error:toMessage(error)})};delete job.leftovers.checkedAt;}
 finally{emit();}
}
// Records v5: what an earlier version wrote on a connected destination is never read beyond telling whether this
// Mac wrote it, never changed and never deleted. A notice names the drive; Acknowledge stops it for those items.
/** Per connected, unchanged destination: the folders to look at (the destination, its backup folders, folders organized there). */
async function configuredOldRecordsDrives():Promise<DriveRoots[]>{
 const prefs=state.preferences,drives=new Map<string,{key:string;roots:string[]}>();
 const add=(drive:string,root:string,volumeId:string)=>{const entry=drives.get(drive)??{key:`${drive}\0${volumeId}`,roots:[]};if(!entry.roots.includes(root))entry.roots.push(root);drives.set(drive,entry);};
 for(const folder of chosenFolders(prefs)){
  if(!folderOnline(folder))continue;const base=recordsBase(folder.path);
  add(base,base,folder.volumeId);add(base,folder.path,folder.volumeId);
 }
 for(const location of organizationLocations){
  const status=location.folder?await volumeInfo(location.destination).catch(()=>undefined):locationStatus(location);
  if(status?.available&&status.volumeId===location.volumeId)add(location.destination,location.root,status.volumeId??location.volumeId);
 }
 return [...drives].map(([drive,entry])=>({drive,...entry}));
}
// The notice keeps the folders a refusal or an inventory named (an unconfigured sibling beside a library) with the configured ones.
const oldRecords=new OldRecordsNotice(configuredOldRecordsDrives);
let oldRecordsTask:Promise<void>|undefined;
/** Cheap: two folder checks per root, then one small file per old journal. Nothing is organized, converted or deleted. */
let oldRecordsPending=false;
function scheduleOldRecordsCheck(force=false){
 if(qa||hardwareTest||quitting)return;
 // One at a time; a forced request made meanwhile runs again right after.
 if(oldRecordsTask){if(force)oldRecordsPending=true;return;}
 const task:Promise<void>=(async()=>{
  const changed=await oldRecords.scan(force);
  if(!changed)return;
  if(oldRecords.drives.length)state.oldRecords=[...oldRecords.drives];else delete state.oldRecords;
  log('normal','records','old-records-found',{drives:oldRecords.drives.length});emit();
 })().catch(error=>{log('normal','records','old-records-check-failed',{error:toMessage(error)});}).finally(()=>{if(oldRecordsTask===task)oldRecordsTask=undefined;if(oldRecordsPending){oldRecordsPending=false;scheduleOldRecordsCheck(true);}});
 oldRecordsTask=task;
}
/** A receipt met while listing (the configured folders are looked at again), or a folder refused for old records (it is looked at too): once a second at most. */
let oldRecordsAgain:NodeJS.Timeout|undefined;
onOldRecordsFound(folder=>{if(folder)oldRecords.note(folder);if(oldRecordsAgain)return;oldRecordsAgain=setTimeout(()=>{oldRecordsAgain=undefined;scheduleOldRecordsCheck(true);},1000);oldRecordsAgain.unref();});
/** The user acknowledged the notice of a drive: its items, exactly as they are now, are written to the reviewed list. */
async function acknowledgeDrive(drive:string){
 // No scan may start again meanwhile and race the acknowledgement.
 oldRecordsPending=false;
 while(oldRecordsTask)await oldRecordsTask;
 const count=await oldRecords.acknowledge(drive);
 log('normal','records','old-records-acknowledged',{drive,items:count});
 if(oldRecords.drives.length)state.oldRecords=[...oldRecords.drives];else delete state.oldRecords;
 emit();
}
// Jobs still settling; quitting waits for them so a stopped job removes its staging files.
const settling=new Set<Promise<unknown>>();
function settle<T>(work:Promise<T>):Promise<T>{settling.add(work);work.finally(()=>settling.delete(work)).catch(()=>{});return work;}
function assertOrganizationIdle(){refuse('organize');}
/** The one way organization is queued: arrange `root`'s files into the folder structure under
 * request.prefs' single destination's backup folders with journaled, undoable moves, once imports finish. */
/** Runs a stopped or failed job again: an organization with its request changed by `change`, an import queued afresh with the file date and unknown-file choices carried over. `settled` clears the buttons once the rerun is queued (a refusal leaves them to try again); `queued` sets up the new import job. */
function rerun(failed:Job,change:Partial<RunRequest>,settled:()=>void,queued?:(job:Job)=>void){
 if(failed.organization){const request=organizationRuns.get(failed.id);if(!request)throw new MessageError('error.recoveryListStale');queueOrganization(failed.source.path,failed.source.name,{...request,...change});settled();return;}
 if(state.jobs.some(job=>job.source.id===failed.source.id&&isLive(job)))throw new MessageError('error.busy');
 // The source as it is connected now (it may be at another path), unless another card is in its place: that job then stops at its turn.
 enqueue(state.sources.find(source=>source.id===failed.source.id&&sameMedium(failed.source.medium,source.medium))??failed.source,failed.backup);const next=state.jobs.find(job=>job.source.id===failed.source.id&&job.phase==='queued');if(next){next.useFileDate=failed.useFileDate;next.noMetadataHandling=failed.noMetadataHandling;next.unknownConfirmed=failed.unknownConfirmed;queued?.(next);settled();}pump();
}
function queueOrganization(root:string,name:string,request:RunRequest){
 assertOrganizationIdle();
 const job:Job={id:randomUUID(),source:{id:'library:'+root,path:root,name,transport:'folder'},organization:true,...(request.sourceFolders?.length?{folders:request.sourceFolders}:{}),phase:'queued',detail:message('job.waitingForImports'),errors:[],backup:false};
 if(request.options)state.organizeOptions={...request.options};
 organizationQueue.set(job.id,request);state.jobs.unshift(job);emit();pump();
}
/** One destination's backup as a library: its backup folder, organized in place. In the video-root
 * layout files also move between the photo and video folders, so the library is the folder holding
 * both, read only inside those two folders; folders on two drives cannot be one library. */
function backupLibrary(prefs:Preferences):{source:string;root:string;videoRoot?:string;sourceFolders?:string[]}{
 const [root,videoRoot]=libraryRoots(prefs,0),source=libraryAnchor(prefs,0);
 if(!root)throw new MessageError('error.chooseDestination');
 if(!source)throw new MessageError('error.organizeVideoOtherDrive');
 return videoRoot?{source,root,videoRoot,sourceFolders:[root,videoRoot].map(folder=>posixRelative(source,folder))}:{source:root,root};
}
/** One destination of `prefs` as the only one, with its photo and video folders. */
function slotPreferences(prefs:Preferences,index:number):Preferences{
 return {...prefs,destinations:[prefs.destinations[index]??''],destinationIds:[prefs.destinationIds?.[index]??''],videoDestinations:[prefs.videoDestinations?.[index]??''],videoDestinationIds:[prefs.videoDestinationIds?.[index]??'']};
}
/** Where a destination is organized as a whole: the folder holding its photo and video folders, or its photo folder. */
function organizationRoot(prefs:Preferences,index:number):string{
 if(!prefs.destinations[index])throw new MessageError('error.chooseDestination');
 const root=libraryAnchor(prefs,index);if(!root)throw new MessageError('error.organizeVideoOtherDrive');
 return root;
}
/** Organize only the destination's photo folder (and its video folder) in place: the Organize backup button. */
function queueBackupOrganization(index:number){
 const prefs=snapshotPreferences(index),library=backupLibrary(prefs);
 queueOrganization(library.source,'Backup organization',{prefs,reorganize:true,options:takeOrganizeOptions(),...(library.sourceFolders?{sourceFolders:library.sourceFolders}:{})});
}
/** Preferences frozen for one operation. Organization always targets one chosen destination. */
/** The saved preferences for a job; a choice made in its review (keep or folder) replaces the unknown-files handling for this job only. */
function jobPreferences(job:Job):Preferences{const prefs=snapshotPreferences();if(job.noMetadataHandling)prefs.noMetadataHandling=job.noMetadataHandling;return prefs;}
function snapshotPreferences(organizationDestination?:number):Preferences{
 const prefs=structuredClone(state.preferences);prefs.unknownRules={...prefs.unknownRules,...sessionRules};
 if(organizationDestination===undefined)return prefs;
 if(organizationDestination!==0&&organizationDestination!==1)throw new Error('Invalid organization destination');
 if(!prefs.destinations[organizationDestination])throw new MessageError('error.chooseDestination');
 return {...slotPreferences(prefs,organizationDestination),copyMode:'single'};
}
/** The single path from a source to reserved destination plans. Reviews and
 * direct imports differ only in when the result is executed. */
/** Free space per destination after other jobs' reservations. */
function availableFor(owner:string,infos:DestinationStatus[],volumes:MountedVolume[]):number[]{
 return freeAfterReservations(owner,infos,volumes,reservations);
}
async function prepare(owner:string,source:Source,backup:boolean,request:RunRequest,signal:AbortSignal,onCamera:(done:number,total:number)=>void,onProgress:PlanProgress,onPlanning?:()=>void):Promise<Prepared>{
 const {prefs,reorganize,sourceFolders}=request;
 const {roots,videoRoots,infos,videoInfos,volumes}=await destinationRoots(prefs,state.sources,reorganize?undefined:source);
 if(!reorganize)await requireMedium(source);
 // A video folder on another volume than its photo folder has its own free space, checked and reserved apart.
 const apart=infos.map((info,index)=>!!videoInfos?.[index]&&reservationVolume(volumes,videoInfos[index]!.path)!==reservationVolume(volumes,info.path));
 const eta={source:etaDrive(volumes,source.path,source.transport),destinations:infos.map(info=>etaDrive(volumes,info.path,'storage'))};
 etaTracker.plan(owner,{kind:reorganize?'organization':'import',...eta,...(reorganize?{}:{publish:etaTracker.predictPublish(eta.destinations),direct:etaTracker.predictDirect(eta.destinations)})});
 let stage:Prepared['stage'],sourcePath=source.path;
 try{
  if(source.transport==='camera'){
   // The camera's files are listed, not downloaded: planning and the copy read them from the camera itself.
   stage=await prepareCamera(source,signal,onCamera);sourcePath=stage.path;approved.add(sourcePath);
  }
  // The folder for unknown files must not be one the app files into.
  if(!request.useFileDate&&prefs.noMetadataHandling==='folder')noMetadataFolderName(prefs.noMetadataFolder,[prefs.editedFolder??'']);
  onPlanning?.();
  // Card files copied before and still unchanged are recognised without reading them.
  // A camera's files are remembered the same way, by camera (and card slot), path, size and date: an unchanged one is not read again.
  const volume=reorganize?undefined:stage?cameraMemory(source):memoryVolume(source),sourceDigest=volume&&!qa?await loadImported(app.getPath('userData'),volume,sourcePath):undefined;
  const skipErrors=request.skipErrors===true||prefs.skipFileErrors!==false;
  // An earlier listing of this scope sizes the estimate; failing that a card's or drive's used space, or the files of its last scan.
  // Selected folders are sized from the files an earlier scan found inside them; the whole drive's used space would overestimate them.
  const previous=reorganize?undefined:reusableScan(source);
  const listing=await listingOptions(source.transport==='camera'?source.id:sourcePath,sourceFolders,backup,scopeHint(previous?.files,sourceFolders),reorganize||sourceFolders?.length?0:usedBytes(source));
  // One request per intent: an organization files by the rules and keeps unknown files where they are; an import files media by the
  // rules, and a Files & folders import (`backup`) takes every file: what is not media goes to Unknown files. Nothing keeps a drive's layout.
  const listed={...listing,reuse:reusableScan(source),sourceFolders,keepMacFiles:prefs.removeAppleDouble===false,conflictNaming:prefs.conflictNaming,...(request.exclude?.length?{exclude:request.exclude}:{})};
  const {unknownRules,unknownDefault,...folderRules}=ruleOptions(prefs,request.useFileDate),filed={...folderRules,...(videoRoots?{videoRoots}:{})};
  const copy={...listed,unknownRules,unknownDefault,sourceDigest,skipErrors,...(prefs.copyMode==='sequential'?{fillFirst:(first:TransferPlan)=>{
   // Disk 1's share is reserved as soon as it is chosen, so a job planning meanwhile does not count on the same space.
   const {kept,bytes,videoBytes}=fillFirst(first,availableFor(owner,infos,volumes)[0]!,apart[0]?availableFor(owner,videoInfos!,volumes)[0]!:undefined);reservations.set(owner,[{volume:reservationVolume(volumes,infos[0]!.path),bytes},...(apart[0]?[{volume:reservationVolume(volumes,videoInfos![0]!.path),bytes:videoBytes}]:[])]);return kept;
  }}:{})};
  const planning:PlanRequest=reorganize?{...filed,...listed,backup:false,reorganize:true,collectProblems:prefs.collectProblemFiles!==false}
   :{...filed,...copy,backup:false,duplicates:true,quickMatch:prefs.quickMatch!==false,...(backup?{everyFile:true}:{}),lookElsewhere:async paths=>qa||(await Promise.all(paths.map(async root=>{const index=Math.max(roots.indexOf(root),videoRoots?.indexOf(root)??-1);if(index<0)return true;const {id,scope}=placementOf(prefs,index,request.useFileDate);return await placementScope(app.getPath('userData'),id)!==scope;}))).some(changed=>changed)};
  const {inventory,listing:record,plans,failures,problems,duplicates,elsewhere,noMetadata}=await plan(sourcePath,roots,planning,p=>metadata(p,{details:false}),signal,onProgress);
  signal.throwIfAborted();
  // A FAT32 destination cannot hold a file over 4 GiB: the import is refused now, before anything is copied, not midway.
  if(!reorganize)checkFileSizes(plans,root=>volumeOf(volumes,root)?.fsType);
  const available=availableFor(owner,infos,volumes),videoAvailable=videoInfos?availableFor(owner,videoInfos,volumes):[];
  // A same-drive organization moves files; it never needs room for a second library.
  // A video folder on its own volume is checked against that volume: the photo folder's plan then counts its photos only.
  const photoParts=plans.map((item,index)=>apart[index]?{...item,videos:undefined}:item);
  const needed=reorganize?plans.map((item,index)=>{const bytes=requiredOrganizationSpace(item);if(bytes>available[index]!)throw new MessageError('error.organizeSpace',{index:index+1,size:{bytes:bytes}});return bytes;}):allocateDestinations(photoParts,available,prefs.copyMode);
  const videoNeeded=reorganize?[]:allocateVideoFolders(plans,videoAvailable,apart);
  // One reservation per destination, then one per video folder (nothing where it shares its photo folder's volume), by position.
  reservations.set(owner,[...infos.map((info,index)=>({volume:reservationVolume(volumes,info.path),bytes:needed[index]})),...(videoInfos??[]).map((info,index)=>({volume:reservationVolume(volumes,info.path),bytes:videoNeeded[index]??0}))]);
  log('detailed','plan','space-check',{destinations:infos.map((info,index)=>({path:info.path,freeBytes:info.free,availableAfterReservations:available[index],neededBytes:needed[index],...(apart[index]?{video:{path:videoInfos![index]!.path,freeBytes:videoInfos![index]!.free,availableAfterReservations:videoAvailable[index],neededBytes:videoNeeded[index]}}:{})})),reorganize});
  // Duplicates already on a destination are skipped, so only the bytes the plan writes are compared with free space.
  const space=reorganize?undefined:photoParts.map((item,index)=>destinationSpace(item,available[index]!,!!source.drive&&infos[index]?.volumeId===source.drive.volumeId));
  if(!stage)keepListing(source,record,!reorganize&&!backup);
  const options=request.options?{...request.options}:freshOrganizeOptions(state.preferences);
  // Which Remove confirmed duplicates setting applies: library organization, or an import from a drive or folder (a drive
  // transfer) or from a camera or camera card (a camera import, which never deletes anything on the camera).
  const operation=reorganize?undefined:importOperation(source,source.transport==='folder'&&await onCameraCard(sourcePath)),policy=sourcePolicy(reorganize?'reorganize':'import',options,prefs,operation);
  const sourceDuplicates=operation?plannedLibraryDuplicates(plans):undefined;
  const duplicateRemoval:DuplicateRemovalPlan=operation?importDuplicateRemoval(operation,policy,prefs,sourceDuplicates!):{operation:'organize',enabled:options.releaseDuplicates};
  return {eta,problems,request,...(request.useFileDate?{useFileDate:true}:{}),...(request.handling?{handling:request.handling}:{}),...(noMetadata?{noMetadata}:{}),review:{id:owner,source,backup,plans,problems,...(request.useFileDate?{noMetadataHandling:'fileDate' as const}:request.handling?{noMetadataHandling:request.handling}:{}),...(request.useFileDate&&request.earlier?{fileDated:{...request.earlier,files:request.earlier.files.slice(0,NO_METADATA_LIST_LIMIT)}}:{}),...(noMetadata?{noMetadata:{...noMetadata,files:noMetadata.files.slice(0,NO_METADATA_LIST_LIMIT)}}:{}),...(reorganize?{collectProblemFiles:prefs.collectProblemFiles!==false}:{}),kind:reorganize?'reorganize':'import',sourceAction:policy.sourceAction,duplicateRemoval,...(reorganize?{options}:{}),...(sourceFolders?{sourceFolders}:{})},prefs,options,inventory,stage,...(space?{space}:{}),skipErrors,failures:failures.map(item=>({path:item.path,error:toMessage(item.error),text:errorText(item.error)})),...(duplicates?{duplicates}:{}),...(elsewhere?{elsewhere}:{})};
 }catch(error){reservations.delete(owner);await stage?.cleanup().catch(()=>{});throw error;}
}
/** Hands a planned job over to the review screen, so unknown files are confirmed before anything runs. The job itself is dropped; Continue starts a new one from this plan. */
function parkForConfirmation(job:Job,prepared:Prepared){
 const id=randomUUID(),held=reservations.get(job.id);
 prepared.review={...prepared.review,id};
 if(held)reservations.set(id,held);
 reservations.delete(job.id);
 prepared.origin={jobId:job.id,...(job.organization?{organization:true,...(job.folders?{folders:job.folders}:{})}:{})};
 if(prepared.review.kind==='reorganize'){const index=state.preferences.destinations.indexOf(prepared.prefs.destinations[0]!);if(index>=0)prepared.review.destinationIndex=index;}
 reviewed=prepared;state.review=prepared.review;(state.sourceInventories??={})[job.source.id]=prepared.inventory;
 state.jobs=state.jobs.filter(item=>item!==job);
 log('normal','job','unknown-files-confirm',{jobId:job.id,reviewId:id,count:prepared.noMetadata!.count,handling:prepared.noMetadata!.handling});
 emit();
}
/** Another review is open or work is running: give the plan up (space, camera staging) and queue the job again to plan once that is over. */
async function deferForConfirmation(job:Job,prepared:Prepared,request:RunRequest){
 reservations.delete(job.id);
 await prepared.stage?.cleanup().catch(()=>{});
 job.phase='queued';job.detail=message('job.waiting');job.awaitingConfirmation=true;job.progress=undefined;
 if(job.organization)organizationQueue.set(job.id,request);
 log('normal','job','unknown-files-deferred',{jobId:job.id,count:prepared.noMetadata!.count},job.id);
 emit();
}
async function run(job:Job,control:AbortController,input:Prepared|RunRequest){
 let prepared:Prepared|undefined;
 let reporting=false;
 const saveReport=async(name:string,value:unknown)=>{if(reporting)await writeReport(job.id,name,value);};
 const signal=control.signal;
 const request='review' in input?undefined:input;job.excluded=request?.exclude;
 let book:ConflictBook|undefined;
 // Continue on a paused import: what its earlier runs kept. `copies` and `ledger` carry this run's on if it is paused again.
 const resumed=request&&!request.reorganize?pausedImports.get(job.id):undefined;pausedImports.delete(job.id);
 let copies:PausedCopies|undefined,ledger=resumed?new JobLedger(resumed.outcomes):undefined,reused=false;
 try{
  // A cleanup in progress stops first. The phase changes before this wait, so pump() never takes this job again.
  if('review' in input){
   await stopResidueCheck();
   prepared=input;
   // A review can sit open while other jobs fill the disk; recheck before writing.
   // A video folder on another volume than its photo folder is checked against its own.
   const volumes=await mountedVolumes(),parts=prepared.review.plans.flatMap(item=>item.videos&&reservationVolume(volumes,item.videos.root)!==reservationVolume(volumes,item.root)?[{...item,videos:undefined},item.videos]:[item]);
   const available=availableFor(job.id,await Promise.all(parts.map(item=>volumeInfo(item.root,volumes))),volumes);
   const required=prepared.review.kind==='reorganize'?requiredOrganizationSpace:requiredTransferSpace;
   if(parts.some((item,index)=>required(item)>available[index]!))throw new MessageError('error.reviewSpace');
  }
  else{
   job.phase='discovering';job.progress=undefined;job.importResult=undefined;job.detail=message(job.source.transport==='camera'?'job.listingCamera':'job.finding');emit();
   await stopResidueCheck();
   if(qaHooks)await qaHooks.gate(job.id,signal);
   // The plan it paused in is kept while every source file is as planned (and it is not a USB camera's listing, made anew each time):
   // nothing is listed, read or compared again. Otherwise it is planned again; what it verified still counts.
   if(resumed?.plan&&!resumed.plan.stage&&state.sources.some(source=>source.id===job.source.id&&source.path===job.source.path)&&await sourcesUnchanged(resumed.plan.review.plans)){
    prepared=resumed.plan;copies=resumed.copies;reused=true;
    reservations.set(job.id,structuredClone(resumed.reserved??prepared.review.plans.map(()=>({volume:'',bytes:0}))));
    log('normal','job','continue-plan',{decision:'kept',stagedKept:copies.stages.size,verifiedKept:copies.checked.size},job.id);
   }else{
    if(resumed){await discardPausedCopies(resumed.copies);log('normal','job','continue-plan',{decision:'planned again',reason:resumed.plan?'a source file changed or the source is not connected':'paused before it was planned'},job.id);}
   prepared=await prepare(job.id,job.source,job.backup,input,signal,done=>{job.detail=message('job.listing',{count:done});progressEmit();},(count,file,detail)=>{job.phase='verifying';job.detail=detail?.step==='listing'?message('job.listing',{count}):detail?.step==='locating'?(detail.total?message('job.lookingElsewhere',{count,total:detail.total,file:path.basename(file)}):message('job.listing',{count})):detail?.step==='candidates'?message('job.confirmingCandidates',{count,total:detail.total,file:path.basename(file)}):detail?.step==='reading'?message('job.readingToMove',{count,total:detail.total,file:path.basename(file)}):detail?.step==='comparing'?message('job.comparingDestination',{count,total:detail.total,file:path.basename(file)}):detail?message('job.checkingSourceOf',{count,total:detail.total,file:path.basename(file)}):message('job.checkingSource',{count,file:path.basename(file)});if(detail)job.progress={phase:'planning',step:detail.step,completed:count,total:detail.total,bytes:detail.bytes,totalBytes:detail.totalBytes,...(detail.share!==undefined?{share:detail.share}:{}),...(detail.matched!==undefined?{matched:detail.matched,matchedBytes:detail.matchedBytes??0}:{}),speed:0,file};progressEmit();},()=>{job.phase='verifying';job.detail=message('job.readingMetadata');emit();});
   }
  }
  // A job someone started (not an automatic one) that found unknown files stops at the review's confirmation first; nothing has been written.
  if(request&&!reused&&prepared.noMetadata){
   const decision=unknownDecision({found:true,automatic:request.automatic===true,confirmed:request.confirmed===true,queuedAutomatically:automaticallyQueued.has(job.id),reviewOpen:!!reviewed||!!state.review||!!state.busyReview,othersRunning:active.size>1||!!duplicateControl});
   if(decision==='park'){const parked=prepared;prepared=undefined;parkForConfirmation(job,parked);return;}
   if(decision==='defer'){const held=prepared;prepared=undefined;await deferForConfirmation(job,held,request);return;}
  }
  const {review:{plans,kind,sourceFolders},prefs,failures}=prepared,reorganize=kind==='reorganize';
  // Asked again after planning, which can take long: only the card the job was started for is copied and marked as imported.
  if(!reorganize)await requireMedium(job.source);
  if(!reorganize){copies??=new PausedCopies();ledger??=new JobLedger();}
  // Same-name conflicts: an import's (a folder backup mirrors a folder as it is, so the files it finds there are no conflicts).
  // Choices being applied for an earlier run of this job stop first: this run reads the same files.
  if(!reorganize&&!job.backup){book=conflictBooks.get(job.id)??new ConflictBook();conflictBooks.set(job.id,book);conflictRuns.get(job.id)?.abort();}
  const planned=new Map<string,{entry:PlanEntry;transfer:TransferPlan;index:number}>(),listings=new Map<string,Promise<string[]>>();
  if(book)for(const [index,item] of plans.entries())for(const part of destinationParts(item))for(const entry of part.entries)planned.set(`${part.root}\0${entry.id}`,{entry,transfer:part,index});
  // The one place that decides what happens to the source: imports copy and leave it alone, whatever the saved preferences say.
  const operation=prepared.review.duplicateRemoval?.operation,policy=sourcePolicy(kind,prepared.options,prefs,operation==='drive'||operation==='camera'?operation:undefined);
  job.skipErrors=prepared.skipErrors;
  // Files skipped while planning are listed with the job's errors, so the job never reads as fully passed.
  for(const item of failures)log('normal','plan','file-skipped',{path:item.path,reason:item.text});
  if(failures.length){job.failedFiles=failures.length;addErrors(job,...failures.map(item=>message('error.fileSkipped',{path:item.path,error:item.error})));}
  // Unknown files are left or filed apart on purpose; they are listed as a warning (never a failure), also after an automatic job.
  if(prepared.noMetadata){const issues=noMetadataIssues(prepared.noMetadata);recordIssues(job,issues);log('normal','job','warning',{code:issues[0]?.code,count:prepared.noMetadata.count,counts:prepared.noMetadata.counts,handling:prepared.noMetadata.handling});}
  job.inventory=prepared.inventory;job.space=prepared.space;if(prepared.problems.length)job.problemFiles=prepared.problems;if(state.sources.some(source=>source.id===job.source.id))(state.sourceInventories??={})[job.source.id]=prepared.inventory;emit();
  if(reorganize)for(const part of destinationParts(plans[0]))await rememberOrganization(part.root,prefs);
  reporting=true;
  const failed=failures.map(({path,text})=>({path,reason:text}));
  await saveReport('plan.json',{producer:'desktop-app',jobId:job.id,kind,sourceFolders,plans,skipped:job.inventory?.skipped??[],failed,inventory:job.inventory});
  await saveReport('context.json',{producer:'desktop-app',started:new Date().toISOString(),preferences:prefs,source:job.source});
  const reserved=reservations.get(job.id)!;
  touchedLibraries.set(job.id,plans.flatMap(item=>destinationParts(item).map(part=>part.root)));
  etaTracker.plan(job.id,{kind:reorganize?'organization':'import',verify:policy.verifyCopies,...prepared.eta,publish:etaTracker.predictPublish(prepared.eta.destinations),...(reorganize?{}:{direct:etaTracker.predictDirect(prepared.eta.destinations),totals:etaTotals(plans)})});
  job.phase='copying';
  // What each file actually came to at each destination: the one record duplicates, placement, the source checksums and Delete originals use.
  const outcomes:Outcomes=new Map(),volume=reorganize?undefined:prepared.stage?cameraMemory(job.source):memoryVolume(job.source),mount=prepared.stage?.path??job.source.path;
  let executed;
  // Formal planning may have just created a previously absent backup folder. Bind its read-only catalog now.
  await configureCatalog().catch(error=>log('normal','catalog','configure-warning',{error}));
  try{executed=await executeDestinations(plans,{
   signal,reorganize,removeAppleDouble:prefs.removeAppleDouble!==false,verify:policy.verifyCopies,keepSourceFolders:!policy.removeEmptySourceFolders,releaseDuplicates:policy.releaseDuplicates,...(copies?{paused:copies}:{}),onFileOutcome:found=>{const outcome=ledger?ledger.note(found):found;void catalogCoordinator?.observeOutcome(outcome);const list=outcomes.get(outcome.source);if(list)list.push(outcome);else outcomes.set(outcome.source,[outcome]);
    // A file already in the library under its planned name, with its bytes: a conflict, listed at once; the copy goes on.
    const hit=book&&planned.get(`${outcome.root}\0${outcome.entryId}`);if(book&&hit&&book.note(outcome,hit.entry,hit.transfer,hit.index)){
     const id=book.lastId!,noted=book;job.conflicts=book.summary();progressEmit();
     void nameOnDisk(outcome.destination,listings).then(real=>{if(noted.retarget(id,real)){job.conflicts=noted.summary();progressEmit();}}).catch(()=>{});
    }},
   validate:async index=>{await validateDestination(prefs.destinations[index],state.sources,{identity:prefs.destinationIds?.[index]??''});if(!reorganize&&plans[index]?.videos)await validateDestination(prefs.videoDestinations[index]!,state.sources,{identity:prefs.videoDestinationIds?.[index]??''});},
   progress:(index,progress,pending)=>{job.phase=progress.phase==='verifying'||progress.phase==='planning'?'verifying':'copying';job.progress=progress;reserved[index].bytes=pending;job.detail=recordsDetail(progress)??(progress.step==='existing'?message('job.confirmingExisting',{count:progress.completed,total:progress.total,file:path.basename(progress.file)}):(plans.length>1?message('job.destinationLabel',{index:index+1,count:plans.length}):undefined));progressEmit();},
   // A video folder's own reservation (after the destinations') is released with its destination.
   settled:index=>{reserved[index].bytes=0;const video=reserved[plans.length+index];if(video)video.bytes=0;}
  });}finally{
   // Checksums of the source files this job verified, remembered for the next plan even when it stops or fails. Only a cache.
   const sums=importedSums(outcomes);
   if(volume&&!qa&&Object.keys(sums).length)await rememberImported(app.getPath('userData'),volume,mount,sums).catch(()=>{});
  }
  // The whole job's counts: files published before a pause are copies of this job, not files already in the backup.
  if(ledger)executed=ledger.totals(executed);
  const {copied,skipped,routed,moved,retained,retainedBytes,released,releasedBytes,foldersRemoved=0,removed,errors,warnings=[],notes,appleDouble}=executed;
  addErrors(job,...errors.map(text));recordIssues(job,warnings);
  for(const error of errors)log('normal','job','error',{message:text(error)});for(const issue of warnings)log('normal','job',issue.severity==='error'?'error':'warning',{...issue});
  // "._" files kept or not checked are warnings too; recorded here so both reports below carry them.
  const sidecarIssues=appleDoubleIssues(appleDouble),reported=[...warnings,...sidecarIssues];
  if(appleDouble)log('normal','appledouble','summary',{removed:appleDouble.removed,kept:appleDouble.kept,orphans:appleDouble.orphans,dsStore:appleDouble.dsStore,warnings:appleDouble.warnings,folderWarnings:appleDouble.folderWarnings,failures:appleDouble.failures.slice(0,50),keptFiles:appleDouble.keptFiles.slice(0,50)});recordIssues(job,sidecarIssues);
  await recordDuplicates(plans,prepared.duplicates,outcomes);
  rememberPlaced(plans,prefs,reorganize?undefined:outcomes,prepared.useFileDate,errors.length===0);
  // Files actually verified where an older rule filed them (a family that failed is not counted).
  const olderRules=routed??0;
  await saveReport('execution.json',{copied,skipped,moved,retained,retainedBytes,released,releasedBytes,removed,errors,warnings:reported,notes,appleDouble,...(prepared.elsewhere?{olderRules:{files:olderRules,partialFamilies:prepared.elsewhere.partialFamilies,skippedSizeGroups:prepared.elsewhere.skipped.map(item=>({...item,reason:'skipped: too many same-size files'})),paths:olderRulesPaths(plans)}}:{}),skipErrors:prepared.skipErrors,failedCount:failed.length,failed});
  const entries=plans.reduce((sum,item)=>sum+destinationEntries(item).length,0);
  // Informational (a warning, never an error): a "._" file that could not be judged or removed is simply kept.
  const appleDoubleLine=!!appleDouble&&(appleDouble.removed+appleDouble.kept+appleDouble.orphans+appleDouble.warnings.length+appleDouble.folderWarnings.length>0)&&message('job.appleDouble',{removed:appleDouble.removed,kept:appleDouble.kept,orphans:appleDouble.orphans,failed:appleDouble.warnings.length,folders:appleDouble.folderWarnings.length}),dsStoreLine=!!appleDouble?.dsStore&&message('job.dsStore',{count:appleDouble.dsStore});
  job.alreadyImported=!reorganize&&entries>0&&copied===0&&!removed&&errors.length===0&&errorTotal(job)===0;
  await saveReport('summary.json',{producer:'desktop-app',...reportSummary(errors,reported,failed.length),retainedOriginals:true,jobId:job.id,kind,sourceFolders,finished:new Date().toISOString()});
  job.phase=errorTotal(job)?'error':'complete';
  if(!reorganize)job.importResult={copied,skipped,planned:entries,errors:errorTotal(job)};
  // Remove confirmed duplicates (drive transfers): only when this import's review was shown and applied with its box ticked
  // (never an automatic, queued or unreviewed run). After an import that finished clean and was not stopped, the source photos
  // and videos it found already in the library are read again at the source and in the library, and only those that still
  // match are deleted from the source. Never a camera import, and never on a camera or camera card (the core guard).
  let sourceDuplicatesLine:Message|undefined;const deletedDuplicates=new Set<string>();
  if(!reorganize&&operation==='drive'&&prepared.deleteSourceDuplicates===true&&job.phase==='complete'&&!errorTotal(job)&&!job.failedFiles&&!prepared.stage&&!signal.aborted){
   const files=libraryDuplicates(outcomes,plans);
   if(files.length){
    job.detail=message('job.removingSourceDuplicates',{count:files.length});progressEmit();
    try{
     const result=await deleteOriginals(job.source.path,files,{signal,purpose:'duplicates',protect:state.sources.map(item=>item.path)});
     for(const item of result.deleted)deletedDuplicates.add(item.source);
     await saveReport('source-duplicates-deleted.json',{producer:'desktop-app',jobId:job.id,source:job.source.path,finished:new Date().toISOString(),deleted:result.deleted,kept:result.kept,stopped:result.stopped===true,errors:result.errors});
     log('normal','duplicates','source-duplicates',{deleted:result.deleted.length,bytes:result.bytes,kept:result.kept.length,errors:result.errors.length},job.id);
     sourceDuplicatesLine=message('job.sourceDuplicatesDeleted',{count:result.deleted.length,size:{bytes:result.bytes},kept:result.kept.length});
    }catch(error){
     if(error instanceof CameraDeleteRefused)sourceDuplicatesLine=message('job.sourceDuplicatesCamera');
     else if(!signal.aborted){log('normal','duplicates','source-duplicates-failed',{error:errorText(error)},job.id);sourceDuplicatesLine=message('job.sourceDuplicatesFailed',{error:errorText(error)});}
    }
   }
  }
  // A finished folder import (and a card or drive import when Settings allow it) can later offer to delete the originals that are verified in the backup; nothing is removed now.
  // Files that failed or were skipped are simply not in `verified`, so they always stay on the source.
  if(!reorganize&&(job.phase==='complete'||job.phase==='error')&&offersOriginals(job.source,state.preferences)&&!prepared.stage&&!await onCameraCard(job.source.path)){
   const verified=verifiedOriginals(outcomes,plans),withheld=verified.withheld,files=verified.files.filter(file=>!deletedDuplicates.has(file.source));
   for(const item of withheld)log('detailed','originals','withheld',{path:item.source,reason:item.reason},job.id);
   if(files.length){importedOriginals.set(job.id,{root:job.source.path,files,...(job.source.drive?.volumeId?{volumeId:job.source.drive.volumeId}:{})});job.verifiedOriginals=files.length;}
   if(files.length||withheld.length)await saveReport('verified-originals.json',{root:job.source.path,files,withheld});
  }
  if(!reorganize&&job.phase==='complete'&&(prefs.verifyCopies!==false||job.alreadyImported))noteDevice(job.source,'import');
  job.detail=reorganize?joined(...organizedText(moved,retained,retainedBytes,errorTotal(job)),failed.length>0&&message('job.skippedErrors',{count:failed.length}),prepared.problems.some(item=>item.collected)&&message('job.problemsCollected',{count:prepared.problems.filter(item=>item.collected).length}),prepared.problems.some(item=>!item.collected)&&message('job.problemsSkipped',{count:prepared.problems.filter(item=>!item.collected).length}),!!released&&message('job.releasedDuplicates',{count:released,size:{bytes:releasedBytes??0}}),foldersRemoved&&message('job.foldersRemoved',{count:foldersRemoved}),appleDoubleLine,dsStoreLine,notes.length>0&&text(notes[0]!)):job.alreadyImported?joined(message('job.alreadyImported',{count:entries}),olderRules>0&&message('job.olderRules',{count:olderRules}),sourceDuplicatesLine):joined(message(policy.verifyCopies!==false?'job.copiedVerified':'job.copied',{copied,skipped}),sourceDuplicatesLine,olderRules>0&&message('job.olderRules',{count:olderRules}),failed.length>0&&message('job.skippedErrors',{count:failed.length}),prepared.problems.length>0&&message('job.problemsSkipped',{count:prepared.problems.length}),appleDoubleLine,message('job.errors',{count:errorTotal(job)}),prefs.copyMode==='mirror'&&message(errorTotal(job)?'job.mirrorIncomplete':'job.mirrorVerified'));addHistory(message(job.backup?'history.driveBackup':'history.import',{name:job.source.name}),job.detail,job.phase==='error'?'attention':'done');
 }catch(error){await saveReport('failure.json',{producer:'desktop-app',passed:false,error:errorText(error),aborted:signal.aborted,finished:new Date().toISOString()}).catch(()=>{});if(signal.aborted&&pausing.delete(job.id)){job.phase='stopped';job.paused=true;job.detail=message(job.organization?'job.organizationPaused':'job.paused');
   // An import keeps what Continue needs: its plan (not a USB camera's, listed anew), staged copies not yet verified, and what it verified.
   if(ledger){const held=reservations.get(job.id);pausedImports.set(job.id,{...(prepared&&!prepared.stage&&prepared.review.kind==='import'?{plan:prepared}:{}),copies:copies??new PausedCopies(),outcomes:ledger.outcomes,...(held?{reserved:structuredClone(held)}:{})});log('normal','job','paused-kept',{plan:!!prepared&&!prepared.stage,staged:copies?.stages.size??0,verified:copies?.checked.size??0,outcomes:ledger.outcomes.size},job.id);}
  }else{if(copies)await discardPausedCopies(copies).catch(()=>{});job.phase=signal.aborted?'stopped':'error';job.detail=signal.aborted?message('job.stopped'):toMessage(error);if(!signal.aborted)addErrors(job,job.detail);
  // A planning error about one file can be skipped by hand: never for a USB camera (staged anew each time).
  const file=signal.aborted?undefined:filePath(job.detail),prefs=prepared?.prefs??request?.prefs;if(file&&job.source.transport!=='camera'&&(!job.organization||organizationRuns.has(job.id)))job.skippablePath=file;addHistory(text(job.source.name),job.detail,signal.aborted?'stopped':'attention');}}
 if(prepared?.stage)await prepared.stage.cleanup().catch(()=>{});
 await writeExcerpt(job,reporting?path.join(app.getPath('userData'),'operation-reports',job.id):undefined,[prepared?.review.id,prepared?.origin?.jobId]);
 if(prepared?.review.kind==='reorganize'||('reorganize' in input&&input.reorganize))recoveryRefresh.request();else recoveryRefresh.resume();
 if(book){job.conflicts=book.summary();log('normal','conflicts','found',{count:book.size,toApply:book.hasWork()},job.id);}
 emit();
 // Keeps and overwrites chosen while it ran: applied now that it has ended (not after a stop or a pause).
 if(book?.hasWork()&&!signal.aborted)void applyConflicts(job);
}
/** Apply the keeps and overwrites chosen for an import's same-name conflicts: a short follow-up on the same card, only while
 * the import is not running (Continue or Retry stops it first). Choices made meanwhile are taken in the next round. */
async function applyConflicts(job:Job):Promise<void>{
 const book=conflictBooks.get(job.id);
 if(!book||book.applying||isLive(job)||(job.phase==='stopped'&&job.paused)||job.leftovers?.cleaning)return;
 const control=new AbortController(),prefs=state.preferences;conflictRuns.set(job.id,control);book.applying=true;
 try{
  for(let work=book.take();work.length&&!control.signal.aborted;work=book.take()){
   job.conflicts=book.summary();emit();
   log('normal','conflicts','apply',{files:work.length,keep:work.filter(item=>item.choice==='keep').length,overwrite:work.filter(item=>item.choice==='overwrite').length},job.id);
   let outcomes:ConflictOutcome[];
   // Written for this job: its trace (and so its Clean up) covers what a stopped round leaves.
   try{outcomes=await withJob(job.id,()=>applyConflictChoices(work,{signal:control.signal,onProgress:progress=>{book.progress=progress;job.conflicts=book.summary();progressEmit();},execution:{verify:prefs.verifyCopies!==false,removeAppleDouble:prefs.removeAppleDouble!==false}}));}
   // Stopped: what was not finished waits again (or is skipped, after Stop all). An error fails the round's items, each kept to retry.
   catch(error){outcomes=control.signal.aborted?[]:work.map(item=>({id:item.id,ok:false,error:errorText(error)}));}
   book.settle(outcomes);book.progress=undefined;
   for(const item of outcomes)if(!item.ok)log('normal','conflicts','not-applied',{id:item.id,error:item.error},job.id);
  }
 }finally{
  book.applying=false;book.progress=undefined;if(conflictRuns.get(job.id)===control)conflictRuns.delete(job.id);
  job.conflicts=book.summary();recoveryRefresh.request();emit();
 }
}
/** Undo of an overwrite: its journal puts the replaced library files back (the copies that took their names go back first). */
async function undoConflicts(job:Job,journal:string):Promise<void>{
 const book=conflictBooks.get(job.id),root=book?.journalRoot(journal);
 if(!book||!root)throw new MessageError('error.recoveryListStale');
 if(book.applying)throw new MessageError('error.busyResume');
 const control=new AbortController();conflictRuns.set(job.id,control);book.applying=true;job.conflicts=book.summary();emit();
 try{
  const undone=await withJob(job.id,()=>undoOrganization(root,journal,control.signal,progress=>{book.progress={phase:progress.step==='checking'?'verifying':'copying',step:progress.step,completed:progress.completed,total:progress.total,bytes:0,totalBytes:0,speed:0,file:progress.file};job.conflicts=book.summary();progressEmit();}));
  book.undone(journal);log('normal','conflicts','undone',{journal,restored:undone.restored,removed:undone.removed},job.id);
 }finally{
  book.applying=false;book.progress=undefined;if(conflictRuns.get(job.id)===control)conflictRuns.delete(job.id);
  job.conflicts=book.summary();recoveryRefresh.request();emit();
 }
}
/** The job's own lines of the diagnostic log, at the level now set, saved with its operation report. Never fails the job. */
async function writeExcerpt(job:Job,directory:string|undefined,alsoIds:(string|undefined)[]=[]){
 if(!directory)return;const logger=activeLogger();if(!logger)return;
 try{phaseLog.observe(state.jobs,Date.now());await logger.excerpt(job.id,path.join(directory,'log-excerpt.jsonl'),{...(job.startedAt?{since:Date.parse(job.startedAt)-60000}:{}),...(alsoIds.some(Boolean)?{alsoIds:alsoIds.filter((id):id is string=>!!id)}:{})});}catch{/* Logging never changes a job. */}
}
/** The source checksums this job verified, for the next plan to recognise unchanged sources: never a copy it did not read back. */
function importedSums(outcomes:Outcomes):Record<string,{sha256:string;identity:string}>{
 const sums:Record<string,{sha256:string;identity:string}>={};
 for(const [source,list] of outcomes){const found=list.find(item=>item.verification==='content-verified'&&item.sourceIdentity!==undefined);if(found)sums[source]={sha256:found.sha256,identity:found.sourceIdentity!};}
 return sums;
}
/** Duplicate detection, recorded only: the stage 1 findings of the plan, for the files this job verified where they
 * actually are. It never scans the library (stage 2 runs only from the Remove duplicates page), so the drive is not held
 * after the copy. Best effort; it never fails or changes a job and never deletes a file. */
async function recordDuplicates(plans:TransferPlan[],found:PlanDuplicates|undefined,outcomes:Outcomes){
 if(!found)return;
 try{
  for(const part of plans.flatMap(item=>destinationParts(item))){
   const placed=new Map<string,{destination:string;identity:string}>();
   for(const [source,list] of outcomes){const item=list.find(outcome=>outcome.root===part.root&&outcome.finalIdentity!==undefined);if(item)placed.set(source,{destination:item.destination,identity:item.finalIdentity!});}
   await recordPlanDuplicates(part.root,found,source=>placed.get(source));
  }
 }catch{/* Only a record. */}
}
async function discardReview(){reviewControl?.abort();reviewControl=undefined;const old=reviewed;reviewed=undefined;state.review=undefined;state.busyReview=false;state.reviewSourceId=undefined;reservations.delete(old?.review.id??'');if(old?.stage)await old.stage.cleanup().catch(()=>{});}
/** Queue an in-place organization of `folder`; `known` are the sources it must not overlap. */
async function organizeFolderInPlace(folder:string,known:Source[]){
 const root=await fs.realpath(folder),info=await validateDestination(root,known);
 if(!info.volumeId)throw new MessageError('error.folderUnidentified');
 approved.add(root);
 const prefs=snapshotPreferences();prefs.copyMode='single';prefs.destinations=[root];prefs.destinationIds=[info.volumeId];prefs.videoDestinations=[];prefs.videoDestinationIds=[];
 if(prefs.mediaLayout==='video-root')throw new MessageError('error.organizeFolderVideo');
 queueOrganization(root,`Organize ${path.basename(root)}`,{prefs,reorganize:true,options:takeOrganizeOptions()});
}
async function previewSource(source:Source,backup:boolean,organizationDestination?:number,collectProblemFiles?:boolean,sourceFolders?:string[],backupScope=false){
 if(busy())throw new MessageError('error.busyReview');
 const reorganize=organizationDestination!==undefined,prefs=snapshotPreferences(organizationDestination);if(reorganize&&collectProblemFiles!==undefined){prefs.collectProblemFiles=collectProblemFiles;if(state.review?.options)state.organizeOptions={...state.review.options};}
 const request:RunRequest={prefs,reorganize,...(reorganize?{options:takeOrganizeOptions()}:{}),sourceFolders:reorganize?(backupScope?sourceFolders:state.organizationFolders?.[prefs.destinations[0]!]?.slice()):undefined,...(backupScope?{backupScope:true}:{})};
 return openReview(source,backup,request,organizationDestination);
}
/** Plans `request` into a review and opens it; also how a review is planned again (with file dates). */
async function openReview(source:Source,backup:boolean,request:RunRequest,organizationDestination?:number){
 const reorganize=request.reorganize;
 pauseCatalog();cancelAutomaticChecks();misplacedControl?.abort();await stopResidueCheck();await discardReview();const control=new AbortController();reviewControl=control;state.busyReview=true;state.reviewSourceId=source.id;emit();
 try{
  const reviewId=randomUUID();log('normal','job','review-start',{source:source.name,path:source.path,reorganize},reviewId);reviewed=await withJob(reviewId,()=>prepare(reviewId,source,backup,request,control.signal,done=>{state.reviewProgress=planningProgress(done,'',{step:'listing',total:0,bytes:0,totalBytes:0});progressEmit();},(count,file,detail)=>{state.reviewProgress=planningProgress(count,file,detail);progressEmit();}));
  state.review=reviewed.review;if(reorganize){state.review.destinationIndex=organizationDestination;if(request.backupScope)state.review.scope='backup';}(state.sourceInventories??={})[source.id]=reviewed.inventory;
 }catch(error){if(!control.signal.aborted)throw error;}
 finally{if(reviewControl===control){state.busyReview=false;state.reviewSourceId=undefined;state.reviewProgress=undefined;reviewControl=undefined;}emit();recoveryRefresh.resume();void releaseIfIdle();}
}
async function applyReview(){
 if(!reviewed)return;
 if(busy()||state.busyReview)throw new MessageError('error.busy');
 const prepared=reviewed;reviewed=undefined;state.review=undefined;
 // The one way an import deletes from its source: this review, shown for this import, applied with its box ticked.
 if(reviewConfirmsDeletion(prepared.review))prepared.deleteSourceDuplicates=true;
 const {job,organization}=appliedReviewJob(randomUUID(),prepared);state.jobs.unshift(job);if(organization){organizationRuns.set(job.id,organization);state.organizeOptions={...prepared.options};}const control=startJob(job);
 reservations.set(job.id,reservations.get(prepared.review.id)!);reservations.delete(prepared.review.id);
 log('normal','job','review-applied',{reviewId:prepared.review.id,...(prepared.origin?{plannedBy:prepared.origin.jobId}:{})},job.id);void settle(withJob(job.id,()=>run(job,control,prepared))).finally(()=>{if(job.phase==='error')job.retryable=true;finishJob(job);});
}
// ---- Remove duplicates: scan one library, review, set the chosen copies aside (recovery store, with undo).
let duplicateGroups:DuplicateGroup[]=[],duplicateCompanions=new Map<string,string[]>(),duplicateControl:AbortController|undefined;
const dup:Omit<DuplicatesState,'scopes'>={status:'idle',revision:0,groups:0,files:0};
/** Unread files a scan names in the state (all are counted). */
const UNREAD_SAMPLE=20;
const chosenScopes=new Map<string,DuplicateScope>();
function duplicateScopes():DuplicateScope[]{
 const result:DuplicateScope[]=[];
 for(const folder of chosenFolders(state.preferences))if(!result.some(item=>item.root===folder.path))result.push({root:folder.path,name:path.basename(folder.path),destination:folder.path});
 for(const scope of chosenScopes.values())if(!result.some(item=>item.root===scope.root))result.push(scope);
 return result;
}
const duplicateScope=(root:string)=>duplicateScopes().find(item=>item.root===root);
/** Make a library's journals findable by Undo and Release (the organization recovery list). */
async function rememberLibrary(scope:DuplicateScope){
 const chosen=chosenFolders(state.preferences).find(folder=>folder.path===scope.destination),volumeId=chosen?chosen.volumeId:(await volumeInfo(scope.root)).volumeId;
 if(!volumeId)throw new MessageError('error.destinationUnidentified');
 if(!organizationLocations.some(item=>item.root===scope.root&&item.volumeId===volumeId))organizationLocations.push({root:scope.root,destination:chosen?recordsBase(chosen.path):scope.root,volumeId,...(chosen?{}:{folder:true})});
 await save();
}
async function scanDuplicatesAction(){
 const root=dup.root,scope=root?duplicateScope(root):undefined;
 if(!root||!scope)throw new MessageError('error.duplicatesScope');
 refuse('duplicates');
 pauseCatalog();const control=new AbortController();duplicateControl=control;cancelAutomaticChecks();misplacedControl?.abort();
 dup.status='scanning';dup.result=undefined;dup.unread=undefined;dup.progress=undefined;emit();
 try{
  await stopResidueCheck();
  const real=await fs.realpath(root).catch(()=>{throw new MessageError('error.duplicatesUnavailable');});
  const result=await scanDuplicates(real,{metadata:file=>metadata(file,{details:false}),index:await destinationIndex(real,await identity(real))},{editedFolder:state.preferences.editedFolder,signal:control.signal,onProgress:progress=>{dup.progress=progress;progressEmit();}});
  duplicateGroups=result.groups;duplicateCompanions=result.companions;
  if(result.failures.length){dup.unread={count:result.failures.length,sample:result.failures.slice(0,UNREAD_SAMPLE)};}
  const placedEarlier=await placedByEarlierJournals(real,control.signal,update=>{dup.progress={phase:'planning',step:'journals',completed:update.read,total:update.total,bytes:0,totalBytes:0,speed:0,file:update.file,journal:{index:update.journal,count:update.journals}};progressEmit();}).catch(()=>new Set<string>());
  for(const group of result.groups)for(const file of group.files)if(placedEarlier.has(file.path))file.earlier=true;
  Object.assign(dup,{files:result.files,groups:result.groups.length,scannedAt:new Date().toISOString(),revision:dup.revision+1,status:'ready' as const});
 }catch(error){
  duplicateGroups=[];Object.assign(dup,{groups:0,files:0,revision:dup.revision+1,status:'idle' as const});
  if(!control.signal.aborted)throw error;
 }finally{dup.progress=undefined;if(duplicateControl===control)duplicateControl=undefined;emit();pump();void releaseIfIdle();}
}
/** After a removal that ran cleanly: drop the removed files from the groups, and move carried companions, in memory. */
function applyRemoval(removal:RemovalResult){
 const next=afterRemoval(duplicateGroups,duplicateCompanions,removal);
 const gone=removal.report.filter(line=>line.role==='primary'&&line.result==='removed').length;
 duplicateGroups=next.groups;duplicateCompanions=next.companions;
 Object.assign(dup,{files:Math.max(0,dup.files-gone),groups:duplicateGroups.length,revision:dup.revision+1});
}
/** A job changed this library: the scan no longer describes it, so it must be run again before anything is removed. */
async function duplicatesStale(roots:string[]){
 if(!dup.root||dup.status!=='ready')return;
 const own=dup.root,mine=[own,await fs.realpath(own).catch(()=>own)];
 for(const root of roots){
  const real=await fs.realpath(root).catch(()=>root);
  if(mine.some(item=>within(item,real)||within(real,item))){duplicateGroups=[];Object.assign(dup,{status:'idle' as const,groups:0,files:0,unread:undefined,revision:dup.revision+1});emit();return;}
 }
}
async function removeDuplicatesAction(level:1|2,decisions:Record<string,string>){
 const root=dup.root,scope=root?duplicateScope(root):undefined;
 if(!root||!scope||dup.status!=='ready')throw new MessageError('error.duplicatesStale');
 refuse('duplicates');
 if(![1,2].includes(level)||!decisions||typeof decisions!=='object')throw new Error('Invalid request');
 const resolved=resolveGroups(duplicateGroups,level,Object.fromEntries(Object.entries(decisions).filter(([,value])=>typeof value==='string')),{template:state.preferences.template,editedFolder:state.preferences.editedFolder});
 if(!summarize(resolved).files)throw new MessageError('error.duplicatesNothing');
 const real=await fs.realpath(root);
 await rememberLibrary(scope);
 const job:Job={id:randomUUID(),source:{id:'duplicates:'+root,name:scope.name,path:root,transport:'folder'},organization:true,phase:'verifying',detail:message('job.removingDuplicates'),errors:[],backup:false};
 etaTracker.plan(job.id,{kind:'duplicates',destinations:[etaDrive(mounts,real,'storage')]});
 state.jobs.unshift(job);const control=startJob(job);dup.status='removing';emit();
 void settle(withJob(job.id,async()=>{
  const reports=path.join(app.getPath('userData'),'operation-reports',job.id);
  let removal:RemovalResult|undefined;
  try{
   await stopResidueCheck();
   const result=removal=await removeDuplicates(real,resolved,duplicateCompanions,{signal:control.signal,index:await destinationIndex(real,await identity(real)),onProgress:progress=>{job.phase=progress.phase==='verifying'?'verifying':'copying';job.progress=progress;job.detail=progress.step==='history'?message('job.readingHistory',{count:progress.completed,total:progress.total}):(recordsDetail(progress)??message('job.removingDuplicates'));progressEmit();}});
   addErrors(job,...(result.result?.errors??[]).map(text));
   await writeReport(job.id,'duplicates.json',{producer:'desktop-app',jobId:job.id,root:real,journal:result.id,groups:result.groups,removed:result.removed,carried:result.carried,left:result.left,bytes:result.bytes,errors:result.result?.errors??[],files:result.report});
   await writeReport(job.id,'summary.json',{producer:'desktop-app',passed:!job.errors.length,jobId:job.id,kind:'duplicates',retainedOriginals:true,finished:new Date().toISOString()});
   job.phase=job.errors.length?'error':'complete';await writeExcerpt(job,reports);
   job.detail=joined(message('job.duplicatesRemoved',{count:result.removed,size:{bytes:result.bytes}}),result.carried>0&&message('job.duplicatesCarried',{count:result.carried}),result.left>0&&message('job.duplicatesLeft',{count:result.left}),message('job.errors',{count:job.errors.length}));
   addHistory(message('history.duplicatesRemoved',{name:scope.name}),job.detail,job.phase==='error'?'attention':'done');
   dup.result={removed:result.removed,bytes:result.bytes,carried:result.carried,left:result.left,errors:job.errors.length,...(result.id?{id:result.id}:{})};
  }catch(error){job.phase=control.signal.aborted?'stopped':'error';job.detail=control.signal.aborted?message('job.stopped'):toMessage(error);if(!control.signal.aborted)addErrors(job,job.detail);}
  finally{catalogStopped.clear();catalogCoordinator?.markDirty();requestCatalogRefresh();delete job.stopping;active.delete(job.id);organizationJobIds.delete(job.id);await refreshOrganizations().catch(()=>{});
   // Changed only by this clean removal, the library's groups are updated in memory; after a failure it is looked through again.
   const result=dup.result,clean=dup.root===root&&!!removal&&!removal.result?.errors.length;
   if(clean){applyRemoval(removal!);dup.status='ready';}else dup.status='idle';
   if(dup.root===root&&!clean&&!active.size){await scanDuplicatesAction().catch(error=>{state.error=toMessage(error);});dup.result=result;}
   forgetMisplaced(touchedMisplaced(state.misplacedFiles,[root]));
   finishJob(job);}
 }));
}
/** Delete originals already in the backup: a separate step after a finished folder import. Only source files whose
 * checksum is confirmed again, now, at every backup copy are removed; anything else stays. Each file is reported. */
/** A different volume now mounted where an import's source was: its Delete originals offer is withdrawn, so its button is hidden. */
function dropStaleOriginals(volumes:MountedVolume[]){
 for(const [jobId,kept] of importedOriginals){
  const job=state.jobs.find(item=>item.id===jobId),current=volumeOf(volumes,kept.root);
  if(!job||job.deletingOriginals||!current||current.path!==job.source.drive?.mount||!originalsVolumeChanged(kept.volumeId,current.volumeId))continue;
  importedOriginals.delete(jobId);delete job.verifiedOriginals;
 }
}
async function removeOriginals(jobId:string){
 const job=state.jobs.find(item=>item.id===jobId),kept=importedOriginals.get(jobId);
 if(!job||!kept||(job.phase!=='complete'&&job.phase!=='error')||!job.verifiedOriginals)throw new MessageError('error.originalsStale');
 if(job.deletingOriginals||originalsBlocked(ejectView(),job,kept.root))throw new MessageError('error.originalsBusy');
 if(await onCameraCard(kept.root))throw new MessageError('error.originalsOnCard');
 // A different card at the same mount must never be offered this job's deletion.
 if(originalsVolumeChanged(kept.volumeId,volumeOf(await mountedVolumes(),kept.root)?.volumeId)){importedOriginals.delete(jobId);delete job.verifiedOriginals;emit();throw new MessageError('error.originalsStale');}
 job.deletingOriginals={completed:0,total:kept.files.length};state.originalsSize=undefined;
 // Each file is read at the source and at every backup copy.
 etaTracker.plan('originals:'+job.id,{kind:'originals',backups:Math.max(1,Math.round(kept.files.reduce((sum,file)=>sum+file.destinations.length,0)/Math.max(1,kept.files.length)))});
 emit();
 const control=new AbortController();originalsControls.set(job.id,control);
 try{
  // Only APFS and HFS+ keep change times that prove an unchanged source; on any other volume every source is read.
  const changeTimes=['apfs','hfs'].includes(volumeOf(await mountedVolumes(),kept.root)?.fsType??'');
  // The drive's capacity bar follows the files as they go, re-read about once a second.
  let capacityRead=0;
  const result=await withJob(jobId,()=>deleteOriginals(kept.root,kept.files,{signal:control.signal,changeTimes,protect:state.sources.map(item=>item.path),onFolders:(completed,total)=>{job.deletingOriginals={...job.deletingOriginals!,folders:{completed,total}};progressEmit();},onProgress:(completed,total,_file,bytes,totalBytes)=>{job.deletingOriginals={completed,total,bytes,totalBytes};const now=Date.now();if(now-capacityRead>=1000){capacityRead=now;void updateFolderCapacity(job.source).then(progressEmit,()=>{});}progressEmit();}}));
  const gone=new Set(result.deleted.map(item=>item.source));
  kept.files=kept.files.filter(file=>!gone.has(file.source));
  job.verifiedOriginals=kept.files.length||undefined;if(!kept.files.length)importedOriginals.delete(jobId);
  job.originalsDeleted={files:result.deleted.length,bytes:result.bytes,kept:result.kept.length,folders:result.folders,...(result.stopped?{stopped:true}:{})};
  await writeReport(job.id,`originals-deleted-${Date.now()}.json`,{producer:'desktop-app',jobId:job.id,source:job.source.path,finished:new Date().toISOString(),deleted:result.deleted,kept:result.kept,foldersRemoved:result.folders,stopped:result.stopped===true,errors:result.errors});
  addHistory(text(job.source.name),result.stopped?message('job.originalsStopped',{count:result.deleted.length,size:{bytes:result.bytes},kept:result.kept.length}):message('job.originalsDeleted',{count:result.deleted.length,size:{bytes:result.bytes},kept:result.kept.length,folders:result.folders}),result.stopped?'stopped':'done');
  if(result.errors.length)state.error=message('error.originalsDelete',{count:result.errors.length,error:result.errors[0]!});
 }catch(error){if(!control.signal.aborted)state.error=toMessage(error);}
 finally{originalsControls.delete(job.id);delete job.deletingOriginals;await updateFolderCapacity(job.source).catch(()=>{});emit();void releaseIfIdle();void maybeAutoEject(job);}
}
const scalar=(value:unknown)=>value===null||['string','number','boolean'].includes(typeof value);
/** Settings changes at normal: each key with its old and new value (structured values only by name), and keys the running jobs refused. */
function logSettings(before:Preferences,after:Preferences,patch:Partial<Preferences>,accepted:Partial<Preferences>){
 const changes:Record<string,unknown>={};
 for(const key of Object.keys(accepted) as (keyof Preferences)[]){const a=before[key],b=after[key];if(JSON.stringify(a)===JSON.stringify(b))continue;changes[key]=scalar(b)||Array.isArray(b)?{from:a,to:b}:'changed';}
 const refused=Object.keys(patch).filter(key=>!(key in accepted));
 if(Object.keys(changes).length)log('normal','settings','changed',{changes});
 if(refused.length)log('normal','settings','refused',{keys:refused,reason:'a job is running, queued, paused or under review'});
}
async function action(input:Action):Promise<void>{
 if(!input||typeof input.type!=='string')throw new Error('Invalid action');
 log('detailed','app','action',{type:input.type,...('jobId' in input&&typeof input.jobId==='string'?{target:input.jobId}:{})},'jobId' in input&&typeof input.jobId==='string'?input.jobId:undefined);
 switch(input.type){
  case 'catalogRefresh':{const coordinator=catalogAvailable();if(!coordinator.binding(input.libraryId))throw new Error('Unknown library.');await catalogSession?.reopen();catalogStopped.delete(input.libraryId);coordinator.markDirty(input.libraryId);requestCatalogRefresh();break;}
  case 'catalogStop':{for(const library of catalogCoordinator?.libraries??[])if(!input.libraryId||input.libraryId===library.libraryId)catalogStopped.add(library.libraryId);catalogCoordinator?.stop(input.libraryId);break;}
  case 'preview':{const source=state.sources.find(s=>s.id===input.sourceId);if(!source)throw new MessageError('error.sourceDisconnected');assertNotEjecting(source);await previewSource(source,folders.get(source.id)?.backup??false);break;}
  case 'scan':{
   refuse('scan');
   const sources=input.sourceId===undefined?state.sources.filter(item=>item.transport!=='camera'&&item.selected):state.sources.filter(item=>item.id===input.sourceId);
   if(input.sourceId!==undefined&&!sources.length)throw new MessageError('error.sourceDisconnected');
   for(const source of sources)assertNotEjecting(source);
   for(const source of sources)void scanSource(source).catch(error=>{state.error=toMessage(error);emit();});break;
  }
  case 'duplicatesScope':{if(!duplicateScope(input.root))throw new MessageError('error.duplicatesScope');if(duplicateControl||dup.status==='removing')throw new MessageError('error.busy');if(dup.root!==input.root){duplicateGroups=[];Object.assign(dup,{root:input.root,name:duplicateScope(input.root)!.name,status:'idle' as const,groups:0,files:0,scannedAt:undefined,result:undefined,unread:undefined,revision:dup.revision+1});}break;}
  case 'duplicatesChooseFolder':{if(duplicateControl||dup.status==='removing')throw new MessageError('error.busy');const result=await dialog.showOpenDialog(window!,{title:'Choose a library to look through for duplicates',properties:['openDirectory']});if(!result.canceled&&result.filePaths[0]){const root=await fs.realpath(result.filePaths[0]);const libraries=await Promise.all(duplicateScopes().filter(item=>item.destination).map(item=>fs.realpath(item.root).catch(()=>item.root)));if(overlappingLibraries(root,libraries).length>1)throw new MessageError('error.duplicatesLibraries');approved.add(root);chosenScopes.set(root,{root,name:path.basename(root)});duplicateGroups=[];Object.assign(dup,{root,name:path.basename(root),status:'idle' as const,groups:0,files:0,scannedAt:undefined,result:undefined,unread:undefined,revision:dup.revision+1});}break;}
  case 'duplicatesScan':await scanDuplicatesAction();break;
  case 'duplicatesStop':duplicateControl?.abort();break;
  case 'duplicatesRemove':await removeDuplicatesAction(input.level,input.decisions);break;
  case 'refreshOrganization':await refreshOrganizations();break;
  case 'removeReceipt':{
   if(!residueIdle(true))throw new MessageError('error.busy');await stopResidueCheck();if(!residueIdle(true))throw new MessageError('error.busy');
   // Only a receipt the last check listed; removeUnboundReceipt checks it again, and never touches the file.
   const item=residueItems.find(entry=>entry.kind==='unbound'&&entry.file===input.file);
   if(item)await removeUnboundReceipt(item);
   await checkResidue(false);break;
  }
  case 'measureJobCleanup':await measureJobCleanup(String(input.jobId));break;
  case 'cleanJob':await cleanJob(String(input.jobId));break;
  case 'conflictChoice':{
   const job=state.jobs.find(item=>item.id===input.jobId),book=conflictBooks.get(String(input.jobId));
   if(!job||!book||!['skip','overwrite','keep'].includes(input.choice))throw new MessageError('error.recoveryListStale');
   book.choose(input.choice,Array.isArray(input.ids)?input.ids.map(String):undefined);job.conflicts=book.summary();emit();
   if(!isLive(job))void applyConflicts(job);
   break;
  }
  case 'conflictStopAll':{
   const job=state.jobs.find(item=>item.id===input.jobId),book=conflictBooks.get(String(input.jobId));
   if(!job||!book)break;
   book.stopAll();conflictRuns.get(job.id)?.abort();job.conflicts=book.summary();emit();
   if(isLive(job))await action({type:'stop',jobId:job.id});
   break;
  }
  case 'conflictUndo':{const job=state.jobs.find(item=>item.id===input.jobId);if(!job)throw new MessageError('error.recoveryListStale');await undoConflicts(job,String(input.journal));break;}
  case 'cleanResidue':{if(!residueIdle(true))throw new MessageError('error.busy');await stopResidueCheck();if(!residueIdle(true))throw new MessageError('error.busy');await checkResidue(true);break;}
  case 'recovery':{if(!['resume','finalize','undo','delete'].includes(input.op))throw new Error('Invalid recovery operation');await resumeOrganizationJob(input.root,input.id,input.op,undefined,undefined,input.op==='resume'&&input.full===true);break;}
  case 'measureOrganizationRecovery':{
   // Read-only: what Delete recovery files would remove, shown in its confirmations.
   const {root,id}=input;if(!state.organizationRecovery?.some(item=>item.root===root&&item.id===id))throw new MessageError('error.recoveryListStale');
   state.recoverySize={root,id};emit();
   try{const size=await measureOrganizationRecovery(root,id,undefined,(files,estimate)=>{if(state.recoverySize?.root===root&&state.recoverySize.id===id){state.recoverySize={root,id,progress:{phase:'planning',step:'measuring',completed:files,total:estimate,share:Math.min(.99,files/Math.max(1,estimate)),bytes:0,totalBytes:0,speed:0,file:''}};progressEmit();}});if(state.recoverySize?.root===root&&state.recoverySize.id===id)state.recoverySize={root,id,...size};}
   catch(error){if(state.recoverySize?.root===root&&state.recoverySize.id===id)state.recoverySize={root,id,error:toMessage(error)};}
   break;
  }
  case 'chooseOrganizationFolders':{
   assertIdle();
   const index=input.destinationIndex;if(index!==0&&index!==1)throw new Error('Invalid organization destination');
   // Chosen under the folder the destination is organized as a whole from; saved under its photo folder.
   const root=organizationRoot(state.preferences,index),key=state.preferences.destinations[index]!;
   const result=await dialog.showOpenDialog(window!,{title:'Choose folders to organize',defaultPath:root,properties:['openDirectory','multiSelections']});
   if(!result.canceled&&result.filePaths.length){const selected:string[]=[];for(const file of result.filePaths){const actual=await fs.realpath(file);if(!await isOwnRealpath(path.resolve(file),actual)||!within(actual,root)||actual===root||!(await fs.lstat(actual)).isDirectory())throw new MessageError('error.foldersOutside');selected.push(path.relative(root,actual));}(state.organizationFolders??={})[key]=selected;state.organizeOptions=freshOrganizeOptions(state.preferences);await save();}break;
  }
  case 'organizeOptions':{
   // This run's choices; a run, or choosing folders again, puts them back to on.
   const options=state.organizeOptions;
   if(typeof input.removeEmptyFolders==='boolean')options.removeEmptyFolders=input.removeEmptyFolders;
   if(typeof input.releaseDuplicates==='boolean')options.releaseDuplicates=input.releaseDuplicates;
   state.organizeOptions=options;break;
  }
  case 'measureOriginals':{
   const kept=importedOriginals.get(input.jobId);if(!kept||!state.jobs.some(job=>job.id===input.jobId))throw new MessageError('error.originalsStale');
   state.originalsSize={jobId:input.jobId};emit();
   try{const size=await measureOriginals(kept.root,kept.files);if(state.originalsSize?.jobId===input.jobId)state.originalsSize={jobId:input.jobId,...size};}
   catch(error){if(state.originalsSize?.jobId===input.jobId)state.originalsSize={jobId:input.jobId,error:toMessage(error)};}
   break;
  }
  case 'deleteOriginals':await settle(removeOriginals(input.jobId));break;
  case 'resetOrganizationFolders':{assertIdle();state.organizeOptions=freshOrganizeOptions(state.preferences);const root=state.preferences.destinations[input.destinationIndex];if(root&&state.organizationFolders){delete state.organizationFolders[root];await save();}break;}
  case 'organize':{
   const prefs=snapshotPreferences(input.destinationIndex),root=organizationRoot(prefs,0);
   queueOrganization(root,'Library organization',{prefs,reorganize:true,options:takeOrganizeOptions(),sourceFolders:state.organizationFolders?.[prefs.destinations[0]!]?.slice()});break;
  }
  case 'organizeFolder':{
   // Arrange a folder's files into the folder structure inside that same folder: a folder source instead of copying it
   // onto its own drive, or a folder chosen here. Camera cards and removable flash are refused.
   assertOrganizationIdle();
   if(input.sourceId!==undefined){
    const source=state.sources.find(item=>item.id===input.sourceId&&item.transport==='folder');if(!source)throw new MessageError('error.selectDrive');assertNotEjecting(source);
    if(state.jobs.some(job=>!job.organization&&job.source.id===source.id&&isLive(job)))throw new MessageError('error.busy');
    if(state.review?.source.id===source.id)await discardReview();else if(state.review||state.busyReview)throw new MessageError('error.busy');
    await organizeFolderInPlace(source.path,state.sources.filter(item=>item.id!==source.id));pump();break;
   }
   const result=await dialog.showOpenDialog(window!,{title:'Choose a folder to organize in place',properties:['openDirectory']});
   if(result.canceled||!result.filePaths[0])break;
   assertNotEjecting({path:result.filePaths[0]});
   await organizeFolderInPlace(result.filePaths[0],state.sources);break;
  }
  case 'checkBackupFolder':{const index=input.destinationIndex;if(index!==0&&index!==1)throw new Error('Invalid destination');checkBackupFolder(index);break;}
  case 'organizeBackup':{const index=input.destinationIndex;if(index!==0&&index!==1)throw new Error('Invalid organization destination');queueBackupOrganization(index);break;}
  case 'previewOrganization':{if(input.scope==='backup'){const prefs=snapshotPreferences(input.destinationIndex),library=backupLibrary(prefs);await previewSource({id:'library:'+library.source,path:library.source,name:'Existing library',transport:'folder'},false,input.destinationIndex,typeof input.collectProblemFiles==='boolean'?input.collectProblemFiles:undefined,library.sourceFolders,true);break;}const root=organizationRoot(snapshotPreferences(input.destinationIndex),0);await previewSource({id:'library:'+root,path:root,name:'Existing library',transport:'folder'},false,input.destinationIndex,typeof input.collectProblemFiles==='boolean'?input.collectProblemFiles:undefined);break;}
  case 'reviewFileDate':case 'reviewNoMetadata':{
   // Plan the open review again with another choice for unknown files, for this job only; the saved preference never changes.
   if(!reviewed||busy()||state.busyReview)break;
   const handling=input.type==='reviewFileDate'?'fileDate':input.handling;
   if(handling!=='keep'&&handling!=='folder'&&handling!=='fileDate')break;
   const {request,review:{source,backup,destinationIndex}}=reviewed;
   const {handling:_old,earlier:_earlier,...rest}=request;
   const next:RunRequest=handling==='fileDate'
    ?{...rest,useFileDate:true,confirmed:true,...(reviewed.noMetadata??request.earlier?{earlier:(reviewed.noMetadata??request.earlier)!}:{})}
    :{...rest,useFileDate:false,confirmed:true,handling,prefs:{...request.prefs,noMetadataHandling:handling}};
   const origin=reviewed.origin;await openReview(source,backup,next,destinationIndex);if(origin&&reviewed)reviewed.origin=origin;break;
  }
  case 'applyReview':await applyReview();break;
  case 'reviewDuplicates':{const plan=reviewed?.review.kind==='import'?reviewed.review.duplicateRemoval:undefined;if(plan?.operation==='drive'&&(plan.files??0)>0){plan.remove=input.remove===true;state.review=reviewed!.review;emit();}break;}
  case 'discardReview':await discardReview();pump();break;
  case 'window': if(input.command==='minimize')window?.minimize();else if(input.command==='maximize'){if(window?.isMaximized())window.unmaximize();else window?.maximize();}else if(input.command==='close')window?.close();break;
  case 'acknowledgeErrors':{
   // Skipping only changes status: nothing is deleted, the reports keep every error, and Delete originals still uses only the verified list.
   const job=typeof input.jobId==='string'?state.jobs.find(item=>item.id===input.jobId):undefined;
   if(!job||active.has(job.id))throw new MessageError('error.acknowledgeInvalid');
   const codes=Array.isArray(input.codes)?input.codes.filter((code:unknown):code is string=>typeof code==='string'):undefined;
   let record;try{record=acknowledgeJob(job,codes);}catch{throw new MessageError('error.acknowledgeInvalid');}
   await acknowledgeSummary(path.join(app.getPath('userData'),'operation-reports',job.id),record).catch(()=>{});
   addHistory(message('history.issuesSkipped',{name:job.source.name,count:record.errorCount}),text(record.groups.map(group=>`${group.code}: ${group.count}`).join(', ')),'done');
   break;
  }
  case 'clearErrors':clearErrors(errorLog,state,{...(Array.isArray(input.ids)?{ids:input.ids.filter((id:unknown):id is string=>typeof id==='string')}:{}),...(input.severity==='error'||input.severity==='warning'?{severity:input.severity}:{})});break;
  case 'refresh':await refresh();break;
  case 'logOpenFolder':{const logger=activeLogger();if(!logger)break;const target=await logger.latest();if(target)shell.showItemInFolder(target);else await shell.openPath(logger.directory);break;}
  case 'acknowledgeOldRecords':{await acknowledgeDrive(input.drive);break;}
  // Only the listed drivers' pages, and only in the user's browser: the app never downloads or installs a driver.
  case 'openDriverLink':{if(!driverLinks().has(input.url))throw new Error('Unknown link');await shell.openExternal(input.url);break;}
  case 'logCopyPath':{const latest=await activeLogger()?.latest();if(latest)clipboard.writeText(latest);break;}
  case 'logExport':{
   const logger=activeLogger();if(!logger)break;await logger.flush();
   const stamp=new Date().toISOString().replace(/[-:]/g,'').slice(0,15).replace('T','-');
   const result=await dialog.showSaveDialog(window!,{title:'Export logs',defaultPath:path.join(app.getPath('documents'),`importer-logs-${stamp}.zip`),filters:[{name:'Zip archive',extensions:['zip']}]});
   if(result.canceled||!result.filePath)break;
   const done=await exportLogs(logger.directory,result.filePath);log('normal','app','logs-exported',{to:done.path,files:done.files,bytes:done.bytes});
   shell.showItemInFolder(done.path);break;
  }
  case 'preferences':{
   const patch=input.patch;
   // A folder name that saves can be planned.
   if(['editedFolder','noMetadataFolder'].some(key=>Object.hasOwn(patch,key)))checkFolderSettings({...state.preferences,...patch});
   // Display and queue settings apply at once. Settings a job reads are ignored without an error (the UI greys them out),
   // while any job runs, waits in the queue or is paused, or a review is open: stop it completely first.
   const before=state.preferences;
   const accepted=acceptedPreferences(patch,settingsLocked(state));
   state.preferences=normalizePreferences({...before,...accepted},before);applyLimits();
   logSettings(before,state.preferences,patch,accepted);setLogLevel(state.preferences.logLevel??'normal');
   // The Organize page's switch starts from Settings: a change shows there at once, unless an open review or a run holds this run's choice.
   if(before.removeDuplicatesOrganize!==state.preferences.removeDuplicatesOrganize&&!state.review&&!state.jobs.some(job=>job.organization&&isLive(job)))state.organizeOptions={...state.organizeOptions,releaseDuplicates:state.preferences.removeDuplicatesOrganize};
   nativeTheme.themeSource=state.preferences.appearance;
   if(before.automatic&&!state.preferences.automatic)for(const j of state.jobs)if(j.phase==='queued'&&automaticallyQueued.has(j.id)){j.phase='stopped';j.detail=message('job.automaticDisabled');}
   dropStaleMisplaced();
   await save();pump();break;
  }
  // A destination's photo folder and video folder are each chosen as a folder, on the same drive or on two.
  case 'chooseDestination':{assertIdle();if(input.index!==0&&input.index!==1)throw new Error('Invalid destination');const videos=input.kind==='videos',prefs=state.preferences;if(videos&&!prefs.destinations[input.index])throw new MessageError('error.chooseDestination');
   const result=await dialog.showOpenDialog(window!,{title:videos?`Choose the video backup folder for destination ${input.index+1}`:`Choose the photo backup folder for destination ${input.index+1}`,properties:['openDirectory','createDirectory'],...(videos?{defaultPath:path.dirname(prefs.destinations[input.index]!)}:{})});
   if(!result.canceled&&result.filePaths[0]){const root=await fs.realpath(result.filePaths[0]);const info=await validateDestination(root,state.sources);if(!info.volumeId)throw new MessageError('error.destinationUnidentified');
    const next=structuredClone(prefs);if(videos){next.videoDestinations[input.index]=root;next.videoDestinationIds[input.index]=info.volumeId;}else{next.destinations[input.index]=root;next.destinationIds[input.index]=info.volumeId;}
    for(const key of ['videoDestinations','videoDestinationIds'] as const)next[key]=Array.from({length:Math.max(next.destinations.length,next[key].length)},(_,position)=>next[key][position]??'');
    // The other folder of the destination is checked with it: neither may hold the other.
    checkFolderPair(next.destinations[input.index],next.videoDestinations[input.index]);
    state.preferences=next;approved.add(root);await save();await refresh();}break;}
  case 'removeDestination':{assertIdle();const prefs=state.preferences;if(input.kind==='videos'){if(prefs.videoDestinations[input.index]!==undefined){prefs.videoDestinations[input.index]='';prefs.videoDestinationIds[input.index]='';}}else for(const key of ['destinations','destinationIds','videoDestinations','videoDestinationIds'] as const)prefs[key]?.splice(input.index,1);await save();await refresh();break;}
  case 'ejectSource':{
   const source=state.sources.find(item=>item.id===input.sourceId);if(!source)throw new MessageError('error.ejectNotFound');
   const kind=await ejectSource(ejectDeps(),source);
   log('normal','eject',kind,{name:source.name,path:source.path});
   addHistory(text(source.name),message(kind==='ejected'?'history.ejected':'history.folderRemoved',{name:source.name}),'done');break;
  }
  case 'ejectDone':{
   const result=await ejectDone(ejectDeps());
   log('normal','eject','eject-done',{ejected:result.ejected,removed:result.removed,skipped:result.skipped,failed:result.failed.length});
   if(result.ejected+result.removed+result.skipped+result.failed.length)addHistory(message('history.finishedSources'),message('history.ejectDone',{ejected:result.ejected,removed:result.removed,skipped:result.skipped,failed:result.failed.length}),result.failed.length?'attention':'done');
   if(result.failed[0])throw new MessageError(result.failed[0].error.key,result.failed[0].error.params);break;
  }
  case 'browseFolderAdd':{
   const result=await dialog.showOpenDialog(window!,{title:'Choose a folder to browse',buttonLabel:'Browse',properties:['openDirectory']});
   if(result.canceled||!result.filePaths[0])break;
   const folder=await fs.realpath(result.filePaths[0]);if(!browseFolders.includes(folder))browseFolders=[...browseFolders,folder].slice(-50);
   await save();await configureCatalog();requestCatalogRefresh();emit();break;
  }
  case 'browseFolderRemove':{
   const root=catalogCoordinator?.binding(String(input.libraryId))?.root;if(!root||!catalogCoordinator?.binding(String(input.libraryId))?.library.browseOnly)break;
   browseFolders=browseFolders.filter(folder=>folder!==root);await save();await configureCatalog();emit();break;
  }
  case 'chooseSource':{const result=await dialog.showOpenDialog(window!,{title:input.backup?'Choose drives or folders to back up':'Choose media sources',properties:['openDirectory','multiSelections']});if(result.canceled||!result.filePaths.length)break;for(const chosen of result.filePaths)assertNotEjecting({path:chosen});const {sources,rejected}=await resolveFolderSources(result.filePaths,{sources:state.sources,registered:folders,backupRoots:chosenFolders(state.preferences).map(folder=>folder.path),backup:input.backup});for(const source of sources)if(source.transport!=='camera')source.medium=await mountedMedium(source.path).catch(()=>undefined);const now=new Date().toISOString();for(const source of sources){approved.add(source.path);folders.set(source.id,{source,backup:input.backup});selection.select(source,true,state.preferences.rememberedDevices??={},now,state.preferences.ignoredDevices??={});state.sources=[...state.sources.filter(s=>s.id!==source.id&&s.path!==source.path),source];}if(sources.length){state.sources=selection.apply(state.sources,state.preferences.rememberedDevices??={},state.preferences.ignoredDevices??={},state.preferences.deviceHistory??={});publishDevices();await save();}const [first]=rejected;if(first)throw new MessageError(first.key,first.params);break;}
  case 'start':{
   if(state.review){await applyReview();break;}
   if(input.sourceId)selection.dismissReconnected(input.sourceId);else for(const source of state.sources)if(source.selected)selection.dismissReconnected(source.id);publishDevices();
   if(input.sourceId&&state.sources.some(s=>s.id===input.sourceId&&!s.selected))throw new MessageError('error.selectDrive');
   for(const source of state.sources.filter(s=>input.sourceId?s.id===input.sourceId:s.selected))assertNotEjecting(source);
   for(const source of state.sources.filter(s=>input.sourceId?s.id===input.sourceId:s.selected))enqueue(source,folders.get(source.id)?.backup??false);pump();break;
  }
  case 'retryJob':{
   // Runs a job that ended with errors again, files it skipped included. Verified copies are recognised, not copied again.
   const failed=state.jobs.find(job=>job.id===input.jobId&&job.retryable&&job.phase==='error'&&!active.has(job.id));if(!failed)break;assertNotEjecting(failed.source);
   if(!failed.organization&&!state.sources.some(source=>source.id===failed.source.id))throw new MessageError('error.sourceDisconnected');
   rerun(failed,{exclude:undefined,skipErrors:undefined},()=>{delete failed.retryable;delete failed.skippablePath;});break;
  }
  case 'skip':{
   // Skip leaves the file that stopped the job out; Skip all also skips every other file that fails. Verified copies are recognised, not copied again.
   const failed=state.jobs.find(job=>job.id===input.jobId&&job.skippablePath&&(job.phase==='error'||job.phase==='stopped')&&!active.has(job.id));if(!failed)break;assertNotEjecting(failed.source);
   if(input.path!==undefined&&input.path!==failed.skippablePath)break;
   const skip={exclude:[...new Set([...(failed.excluded??[]),failed.skippablePath!])],...(input.all===true?{skipErrors:true}:{})};
   // The buttons go away only once the rerun is queued; a refusal leaves them to try again.
   for(const id of skipRequests.keys())if(!state.jobs.some(job=>job.id===id&&job.phase==='queued'))skipRequests.delete(id);
   rerun(failed,skip,()=>{delete failed.skippablePath;},queued=>{skipRequests.set(queued.id,skip);});break;
  }
  case 'pause':{
   // Pause stops at once like Stop; verified copies stay, and Start continues with the rest.
   // An organization pauses only when its own card asks; its journal keeps the moves made so far.
   for(const job of state.jobs)if(job.organization?job.source.id===input.sourceId:(!input.sourceId||job.source.id===input.sourceId)){
    if(job.phase==='queued'){job.phase='stopped';job.paused=true;job.detail=message(job.organization?'job.organizationPaused':'job.pausedQueued');}
    else if(active.has(job.id)){pausing.add(job.id);job.stopping='pause';active.get(job.id)!.abort();}
   }
   break;
  }
  case 'continueOrganization':{
   // A paused organization continues from its journal; one paused before any move was journaled runs again.
   const paused=state.jobs.find(job=>job.id===input.jobId&&job.organization&&job.paused&&job.phase==='stopped');if(!paused)throw new MessageError('error.recoveryListStale');
   if(organizationQueue.has(paused.id)){paused.phase='queued';paused.paused=false;paused.detail=message('job.waitingForImports');pump();break;}
   await refreshOrganizations();
   const journal=(state.organizationRecovery??[]).filter(item=>item.status==='pending'&&within(item.root,paused.source.path)).at(-1);
   paused.paused=false;
   if(journal){await resumeOrganizationJob(journal.root,journal.id,'resume',paused.source,paused.folders);break;}
   const request=organizationRuns.get(paused.id);if(!request)throw new MessageError('error.recoveryListStale');
   queueOrganization(paused.source.path,paused.source.name,request);break;
  }
  case 'moveToTop':{
   const source=state.sources.find(item=>item.id===input.sourceId);if(!source)throw new MessageError('error.sourceDisconnected');
   sourceOrder=moveToFront(sourceOrder,source.id);
   break;
  }
  case 'dismissReconnected':selection.dismissReconnected(input.sourceId);publishDevices();break;
  case 'selectSource':{
   const source=state.sources.find(s=>s.id===input.sourceId);if(!source)throw new MessageError('error.sourceDisconnected');selection.dismissReconnected(source.id);
   selection.select(source,Boolean(input.selected),state.preferences.rememberedDevices??={},new Date().toISOString(),state.preferences.ignoredDevices??={});
   state.sources=selection.apply(state.sources,state.preferences.rememberedDevices,state.preferences.ignoredDevices,state.preferences.deviceHistory??={});publishDevices();await save();break;
  }
  case 'forgetDevice':{
   selection.forget(String(input.deviceId),state.preferences.rememberedDevices??={},state.preferences.ignoredDevices??={});
   state.sources=selection.apply(state.sources,state.preferences.rememberedDevices,state.preferences.ignoredDevices,state.preferences.deviceHistory??={});publishDevices();await save();break;
  }
  case 'stopBackupCheck':misplacedControl?.abort();break;
  case 'unknownRule':{if(state.busyReview)throw new MessageError('error.rulesDuringReview');const ext=input.extension.replace(/^\.+/,'').trim().toLowerCase();const rule=rules({[ext]:input.folder})[ext];sessionRules[ext]=rule;if(input.remember){state.preferences.unknownRules[ext]=rule;await save();}dropStaleMisplaced();emit();if(reviewed?.review.kind==='import')await discardReview();break;}
  case 'stop':{if(input.jobId===undefined&&input.scope===undefined)misplacedControl?.abort();await stopOperations(input,{jobs:state.jobs,sources:state.sources,active,originalsControls,scanControls,pausing,seen,discardReview,organizationJobIds});await dropPausedImports();break;}
  case 'reveal':{
   // A file that is gone (moved, or its drive disconnected) shows the nearest folder that still exists, within the same allowed places.
   let target=input.path;
   for(;;)try{target=await allowed(target);break;}catch(error){const parent=path.dirname(target);if((error as NodeJS.ErrnoException).code!=='ENOENT'||parent===target)throw error;target=parent;}
   shell.showItemInFolder(target);break;
  }
  default:throw new Error('Unknown action');
 }
 emit();
}
async function boot(){
 // Soft memory governor: main plus the scan worker against the limit; above 90% new files wait, above 100% a warning shows.
 // The main process counts by private memory (refreshed each reading, so a value is at most one tick old); the child is the scan worker.
 let mainPrivate:{private?:number}|undefined;
 const refreshMainMemory=()=>{try{void (process as unknown as {getProcessMemoryInfo?:()=>Promise<{private?:number}>}).getProcessMemoryInfo?.().then(info=>{mainPrivate=info;},()=>{});}catch{/* RSS stays the fallback */}};
 setMainMemory(()=>{refreshMainMemory();return privateOrRss(mainPrivate,process.memoryUsage().rss);});
 setChildMemory(()=>childProcessMemory(app.getAppMetrics()));
 governor.observe({
  onChange:(usage,limit)=>{log('detailed','resources','memory',{usageMB:Math.round(usage),limitMB:limit,busy:busy()});const moved=Math.round(usage/16)!==Math.round(lastUsageMB/16);lastUsageMB=usage;const cleared=overLimit&&usage<limit*0.9;if(cleared)overLimit=false;if(busy()&&(moved||cleared))emit();},
  onWarn:(usage,limit)=>{overLimit=true;log('normal','resources','memory-over-limit',{usageMB:Math.round(usage),limitMB:limit});console.warn(`Memory use ${usage} MB is above the ${limit} MB limit; new files wait until it drops.`);if(busy())emit();},
 });
 governor.start();
 let hardwareReportRoot:string|undefined;
 if(hardwareTest){const requested=flagText(flags['hardware-report-root']);const temporary=await fs.realpath(os.tmpdir());hardwareReportRoot=await fs.realpath(requested??await fs.mkdtemp(path.join(os.tmpdir(),'photo-importer-a006-release-')));if(!within(hardwareReportRoot,temporary)||hardwareReportRoot===temporary)throw new Error('Hardware reports require a dedicated existing temporary folder.');app.setPath('userData',path.join(hardwareReportRoot,'user-data'));}
 if(qaFixtureRoot){const root=await fs.realpath(qaFixtureRoot);if(!within(root,await fs.realpath(os.tmpdir())))throw new Error('QA fixtures must be in the system temporary directory.');app.setPath('userData',path.join(root,'user-data'));}
 try{await initializeRecoveryKey();}catch(error){state.error=toMessage(error);}
 await load();
 {const logger=configureLogger({dir:path.join(app.getPath('userData'),'logs'),level:state.preferences.logLevel??'normal'});log('normal','app','start',{version:app.getVersion(),electron:process.versions.electron,node:process.versions.node,chrome:process.versions.chrome,platform:process.platform,arch:process.arch,osRelease:os.release(),cpus:os.cpus().length,totalMemMB:Math.round(os.totalmem()/MB),level:logger.getLevel(),qa,pid:process.pid});}
 {const priors=new PriorStore(path.join(app.getPath('userData'),'eta-priors.json'),()=>randomBytes(16).toString('base64url'));await priors.load();etaTracker.attach(priors);}
 if(hardwareReportRoot)state.preferences=normalizePreferences({destinations:[hardwareDestination.path],destinationIds:[hardwareDestination.volumeId]});
 nativeTheme.themeSource=state.preferences.appearance;
 try{try{const stored=JSON.parse(await fs.readFile(catalogManifest(),'utf8'));if(Array.isArray(stored))rememberedCatalogLibraries=stored.filter((entry:LibraryBinding)=>typeof entry?.root==='string'&&path.isAbsolute(entry.root)&&typeof entry.library?.libraryId==='string'&&typeof entry.library.relativeRoot==='string'&&typeof entry.library.mountPath==='string'&&entry.library.trustedVolumeId===true&&within(entry.root,entry.library.mountPath)).map((entry:LibraryBinding)=>({...entry,rootIdentity:undefined,library:{...entry.library,online:false}}));}catch{/* First local index. */}catalogSession=createCatalogSession(onError=>startCatalog(path.join(app.getPath('userData'),'catalog','library.sqlite'),{onError}),{onError:error=>{log('normal','catalog','worker-failed',{error});publishCatalog();}});catalog=catalogSession.catalog;catalogCoordinator=new CatalogCoordinator(catalog,{metadata:(file,options)=>metadata(file,{details:false,...options}),cachedMetadata:cachedRouting,options:()=>ruleOptions(state.preferences),validate:binding=>catalogVolumeValid(binding),changed:()=>publishCatalog(),warning:(error,libraryId)=>log('normal','catalog','index-warning',{error,libraryId})});}catch(error){log('normal','catalog','open-failed',{error});}
 if(qaFixtureRoot){const root=await fs.realpath(qaFixtureRoot);if(!within(root,await fs.realpath(os.tmpdir())))throw new Error('QA fixtures must be in the system temporary directory.');const destination=path.join(root,'destination');const info=await volumeInfo(destination);const drives=[destination,path.join(root,'destination-2')];state.preferences.destinations=drives.map(drive=>path.join(drive,'photobackup'));state.preferences.destinationIds=[info.volumeId??'',info.volumeId??''];state.preferences.videoDestinations=drives.map(drive=>path.join(drive,'videobackup'));state.preferences.videoDestinationIds=[info.volumeId??'',info.volumeId??''];for(let i=1;i<=6;i++){const folder=await fs.realpath(path.join(root,`source-${i}`));const source:Source={id:`fixture:${i}`,name:`Fixture card ${i}`,path:folder,transport:'folder',total:info.total,free:info.free};folders.set(source.id,{source,backup:true});approved.add(folder);}}
 session.defaultSession.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
 const renderer=path.join(__dirname,'../renderer/index.html');
 window=new BrowserWindow({frame:process.platform==='darwin',...(process.platform==='darwin'?{titleBarStyle:'hidden' as const,trafficLightPosition:{x:18,y:15}}:{}),title:'Automatic Photo Importer',width:1440,height:940,minWidth:1000,minHeight:720,backgroundColor:'#151c24',webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,scrollBounce:true,...(qa?{backgroundThrottling:false}:{})}});
 window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',event=>event.preventDefault());
 function trusted(event:Electron.IpcMainInvokeEvent|Electron.IpcMainEvent){if(!window||event.sender!==window.webContents||event.senderFrame?.url!==pathToFileURL(renderer).href)throw new Error('Untrusted request');}
 ipcMain.handle('importer:state',event=>{trusted(event);return stateChannel.snapshot(state);});
 ipcMain.handle('importer:action',async(event,value)=>{trusted(event);try{if(qaHooks?.beforeAction?.(value)===false)return;await action(value);}catch(e){state.error=toMessage(e);emit();}});
 ipcMain.handle('importer:catalogQuery',(event,query:CatalogQuery)=>{trusted(event);return catalogMember(query?.libraryId).catalog.query(query);});
 ipcMain.handle('importer:catalogDirectories',(event,query:CatalogQuery)=>{trusted(event);return catalogMember(query?.libraryId).catalog.directories(query);});
 ipcMain.handle('importer:catalogFacets',(event,query:CatalogQuery,field:CategoryField)=>{trusted(event);return catalogMember(query?.libraryId).catalog.facets(query,field);});
 ipcMain.handle('importer:catalogStatus',(event,libraryId:string)=>{trusted(event);return catalogMember(libraryId).status(libraryId);});
 ipcMain.handle('importer:catalogResolve',(event,libraryId:string,fileId:string)=>{trusted(event);const coordinator=catalogAvailable();return resolveCatalogFile(coordinator.catalog,coordinator.binding(libraryId),fileId,binding=>catalogVolumeValid(binding,true));});
 // Copy library files to the system clipboard as plain text (one absolute path per line), cross-platform: the user pastes in Finder's
 // Go to folder, in a shell, or in another app. A later version may add the platform-native file pasteboard (Finder paste copies the file).
 ipcMain.handle('importer:copyFilePaths',async(event,libraryId:unknown,fileIds:unknown)=>{trusted(event);if(typeof libraryId!=='string'||!Array.isArray(fileIds)||!fileIds.every((id):id is string=>typeof id==='string'))throw new Error('Invalid copy request.');const coordinator=catalogAvailable();const binding=coordinator.binding(libraryId);if(!binding||!await catalogVolumeValid(binding,true))throw new Error('Library is unavailable.');
  const paths:string[]=[];for(const id of fileIds){try{const p=await resolveCatalogFile(coordinator.catalog,binding,id,checked=>catalogVolumeValid(checked));if(p)paths.push(p);}catch{}}if(!paths.length)return 0;clipboard.writeText(paths.join('\n'));return paths.length;});
 // Dragging photos out (to Lightroom, a file manager): main resolves the files while the pointer is down, then starts the
 // system drag from the prepared list as soon as the renderer's dragstart arrives, so no path lookup delays the drag itself.
 ipcMain.handle('importer:prepareDrag',async(event,request:unknown)=>{trusted(event);if(!validDragRequest(request))throw new Error('Invalid drag.');const coordinator=catalogMember(request.libraryId),binding=coordinator.binding(request.libraryId);if(!binding||!await catalogVolumeValid(binding,true))throw new Error('Library is unavailable.');
  const payload=await collectDragFiles(request,{query:query=>coordinator.catalog.query(query),companions:(libraryId,fileIds)=>coordinator.catalog.companions(libraryId,fileIds),resolve:fileId=>resolveCatalogFile(coordinator.catalog,binding,fileId,checked=>catalogVolumeValid(checked))});
  const token=randomUUID();if(payload.files.length){preparedDrags.set(token,payload.files);while(preparedDrags.size>8)preparedDrags.delete(preparedDrags.keys().next().value!);}
  return {token,files:payload.files.length,photos:payload.photos,companions:payload.companions,skipped:payload.skipped,...(payload.tooMany?{tooMany:true}:{})};});
 ipcMain.on('importer:startDrag',(event,token:unknown,icon:unknown)=>{try{trusted(event);}catch{return;}const files=typeof token==='string'?preparedDrags.get(token):undefined;if(!files?.length)return;
  let image=typeof icon==='string'&&icon.startsWith('data:image/png;base64,')&&icon.length<2_000_000?nativeImage.createFromDataURL(icon):undefined;
  // macOS refuses a drag without a picture: a plain tile stands in when the renderer's could not be read.
  if(!image||image.isEmpty())image=nativeImage.createFromBitmap(Buffer.alloc(32*32*4,0xc0),{width:32,height:32});
  try{event.sender.startDrag({file:files[0]!,files,icon:image});}catch(error){log('normal','catalog','drag-failed',{error});}});
 ipcMain.handle('importer:summary',async(event,file:string)=>{trusted(event);if(qaHooks?.inspect)return qaHooks.inspect(file);inspecting++;try{return await metadata(await allowed(file),{details:false});}finally{inspecting--;void releaseIfIdle();}});
 ipcMain.handle('importer:exif',async(event,file:string)=>{trusted(event);if(qaHooks?.inspect)return qaHooks.inspect(file);inspecting++;try{return await metadata(await allowed(file));}finally{inspecting--;void releaseIfIdle();}});
 ipcMain.handle('importer:thumbnail',async(event,file:string,size?:unknown)=>{trusted(event);inspecting++;try{const allowedFile=await allowed(file);return await thumbnailSlots(()=>previewThumbnail(allowedFile,size,{cache:path.join(app.getPath('userData'),'thumbnails'),decoders:systemDecoders(embeddedPreview,electronNativeDecoder)}));}finally{inspecting--;void releaseIfIdle();}});
 ipcMain.handle('importer:errorPaths',(event,jobId:unknown,code:unknown)=>{trusted(event);const job=typeof jobId==='string'?state.jobs.find(item=>item.id===jobId):undefined;return job&&typeof code==='string'?issuePaths(job,code):[];});
 ipcMain.handle('importer:duplicateGroups',event=>{trusted(event);return duplicateGroups;});
 ipcMain.handle('importer:conflicts',(event,jobId:unknown)=>{trusted(event);return typeof jobId==='string'?conflictBooks.get(jobId)?.list()??[]:[];});
 await window.loadFile(renderer);await refresh();timer=setInterval(()=>void refresh(),5000);
 // A new sample rides along with the next publish; it forces one only when nothing else published for a second.
 if(driveSampler&&!hardwareTest){activityLoop=startActivityLoop({sampler:driveSampler,wanted:()=>!!window&&!window.isDestroyed()&&window.isVisible()&&!window.isMinimized()||busy()||scanControls.size>0||!!state.review||!!state.busyReview,publish:activity=>{state.driveActivity=activity;activityLog.observe(activity,Date.now());if(Date.now()-lastEmit>=1000)emit();}});window.on('show',()=>activityLoop?.wake());window.on('restore',()=>activityLoop?.wake());window.on('focus',()=>activityLoop?.wake());}
 if(hardwareReportRoot){const reports=hardwareReportRoot,owner=window;runA006HardwareTest(()=>state,action,reports,async source=>{const result=await dialog.showOpenDialog(owner,{title:`Authorize read access: ${source.name}`,defaultPath:source.path,properties:['openDirectory']});if(result.canceled||!result.filePaths[0]||await fs.realpath(result.filePaths[0])!==await fs.realpath(source.path))throw new Error(`Select the exact source root: ${source.path}`);}).catch(error=>{state.error=text(`A006 hardware test failed: ${errorText(error)}. Reports: ${reports}`);emit();});}
 if(qa&&qaFixtureRoot&&flags['codex-test']===true){if(!app.isPackaged)qaHooks=createQaHooks(state,emit);const passed=await runCodexSmoke(window,qaFixtureRoot,{uiOnly:flags['codex-ui-only']===true,organizationOnly:flags['codex-organization-only']===true,only:flagText(flags['codex-only']),deadline:Number(flagText(flags['codex-deadline']))||undefined,realDrives:flagText(flags['codex-real-drives'])},qaHooks);
  // exiftool can take minutes to end on a loaded machine; the QA result is already written, so its exit waits at most 15 s.
  const closing=Date.now();await Promise.race([closeMetadata(),sleep(15000)]);console.log(`QA exit: metadata reader closed in ${((Date.now()-closing)/1000).toFixed(1)} s`);app.exit(passed?0:1);}
}
if(!qa&&!hardwareTest&&!app.requestSingleInstanceLock())app.quit();else app.whenReady().then(boot).catch(error=>{dialog.showErrorBox('Unable to start',errorText(error));app.quit();});
app.on('second-instance',()=>{if(window?.isMinimized())window.restore();window?.focus();});
app.on('window-all-closed',()=>app.quit());
let quitting=false,closing:Promise<void>|undefined;
// Holding a system shutdown or logout would cancel it; jobs are then stopped without waiting. The camera
// helper is then only asked to end, and exiftool ends when its input closes with this process.
app.whenReady().then(()=>powerMonitor.on('shutdown',()=>{quitting=true;})).catch(()=>{});
app.on('before-quit',event=>{
 if(!quitting&&!closing)log('normal','app','quit',{runningJobs:active.size});
 catalogClosing=true;catalogCoordinator?.stop();catalogRefreshScheduler.close();if(catalogPublishTimer)clearTimeout(catalogPublishTimer);if(timer)clearInterval(timer);cancelAutomaticChecks();
 for(const control of [...active.values(),...originalsControls.values(),...scanControls.values()])control.abort();misplacedControl?.abort();residueControl?.abort();reviewControl?.abort();duplicateControl?.abort();
 // A quit the closing step started, or a system shutdown, goes through; another quit meanwhile waits for it.
 if(!quitting&&closing){event.preventDefault();return;}
 if(!quitting){
  // Stopped jobs, scans and an open review remove their staging files and camera downloads first, then
  // everything that holds a drive is closed (all within 10 s).
  event.preventDefault();
  const finish=async()=>{
   await Promise.allSettled([...settling,scansSettled(),misplacedTask,residueTask,oldRecordsTask,...(reviewed||reviewControl?[discardReview()]:[])]);
   // Paused imports cannot continue after the app quits: their kept staged copies are removed like a stopped job's.
   await Promise.allSettled([...pausedImports.values()].map(carry=>discardPausedCopies(carry.copies)));pausedImports.clear();
   await catalogCoordinator?.settled();await catalog?.close();
   closeDiskCounters();closeFileTimestamps();await Promise.allSettled([closeMetadata(),closeCameraBridge(),terminateHasher()]);
   await activeLogger()?.close();
  };
  closing=Promise.race([finish(),sleep(10000,undefined,{ref:false})]).finally(()=>{quitting=true;app.quit();});
  return;
 }
 closeDiskCounters();closeFileTimestamps();void closeMetadata();void closeCameraBridge();activeLogger()?.flushSync();
});
process.on('exit',()=>activeLogger()?.flushSync());
