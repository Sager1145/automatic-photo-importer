import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {ipcMain} from 'electron';
import type {Metadata} from '../../../shared';
import {formatMessage} from '../../../messages';
import type {Check,Harness} from '../harness';
import {digests,filedByFileDate,photoFolders,savedPreferences,type Context} from './context';
import {capacityLayoutChecks} from './capacity-layout';
import {otherFilesRoot} from '../../../core/other-files';

const english=(message?:Parameters<typeof formatMessage>[0])=>message?formatMessage(message,'en'):'';
const ended=(phase:string)=>['complete','error','stopped'].includes(phase);
/** Scans fixture:1 read-only unless its media summary is already known. */
export async function scanned(h:Harness,sourceId='fixture:1'){
 if((await h.state()).sourceInventories?.[sourceId])return;
 await h.action({type:'scan',sourceId});
 await h.waitFor(`media scan of ${sourceId}`,async()=>!!(await h.state()).sourceInventories?.[sourceId]);
}
/** A JPEG of over 128 KB with a capture time and camera, so quick match can take it by its details and its ends. */
const datedPhoto=(seed:number)=>{
 const text=(value:string)=>Buffer.from(value+'\0','latin1'),model=text('QA CAMERA'),date=text('2024:02:03 12:00:0'+seed);
 const tag=(id:number,type:number,count:number,value:number)=>{const out=Buffer.alloc(12);out.writeUInt16LE(id,0);out.writeUInt16LE(type,2);out.writeUInt32LE(count,4);out.writeUInt32LE(value,8);return out;};
 const table=(...tags:Buffer[])=>{const count=Buffer.alloc(2);count.writeUInt16LE(tags.length);return Buffer.concat([count,...tags,Buffer.alloc(4)]);};
 // TIFF header (8), IFD0 with two tags (30), Exif IFD with one tag (18), then the two texts.
 const exif=Buffer.concat([Buffer.from('Exif\0\0II*\0\x08\0\0\0','latin1'),table(tag(0x110,2,model.length,56),tag(0x8769,4,1,38)),table(tag(0x9003,2,date.length,56+model.length)),model,date]);
 const segment=(marker:number,body:Buffer)=>{const head=Buffer.from([0xff,marker,0,0]);head.writeUInt16BE(body.length+2,2);return Buffer.concat([head,body]);};
 return Buffer.concat([Buffer.from([0xff,0xd8]),segment(0xe1,exif),...Array.from({length:6},(_,index)=>segment(0xfe,Buffer.alloc(50000,seed*10+index))),Buffer.from([0xff,0xd9])]);
};
type Row={sourceId:string;height:number;width:number;controlsFit:boolean;outside:string[]};
const cardRows=`Array.from(document.querySelectorAll('article.source-row')).map(card=>{const box=card.getBoundingClientRect();const outside=Array.from(card.querySelectorAll('button')).filter(control=>{if(!control.checkVisibility())return false;const b=control.getBoundingClientRect();return !(b.left>=box.left-1&&b.right<=box.right+1&&b.top>=box.top-1&&b.bottom<=box.bottom+1);}).map(control=>(control.getAttribute('aria-label')||control.textContent||'').trim().slice(0,40)+' '+JSON.stringify(control.getBoundingClientRect()));return {sourceId:card.dataset.sourceId,height:box.height,width:box.width,controlsFit:outside.length===0,outside};})`;

export const importChecks=(ctx:Context):Check[]=>[
 ...capacityLayoutChecks(),
 {id:'import-destination-action-row',stage:'imports',title:'Check folder layout and its neighbour stay on the same row in the Import destination slot and in Library > Organize at large text sizes in every locale (Settings Storage no longer has the check)',covers:['related buttons share a row','destination action grouping','large text action layout'],run:async h=>{
  for(const width of [1000,1440]){await h.size(width,940);
   for(const language of ['en','zh-Hans','zh-Hant','ja'] as const)for(const textScale of [1,1.5,2]){
    await h.prefs({language,textScale});
    for(const page of ['Files & folders','Organization'] as const){await h.nav(page);
     const rows=await h.js<{sameLine:boolean;fits:boolean}[]>("[...document.querySelectorAll('.destination-check-actions,.backup-check-actions')].filter(group=>group.checkVisibility()).flatMap(group=>{const check=group.querySelector('.destination-check,[data-testid=check-backup-folder]'),open=group.querySelector('.button-icon-only');if(!check||!open)return [];const a=check.getBoundingClientRect(),b=open.getBoundingClientRect(),parent=group.closest('.destination-slot,.backup-check').getBoundingClientRect();return [{sameLine:Math.abs((a.top+a.height/2)-(b.top+b.height/2))<=1&&b.left>=a.right,fits:a.left>=parent.left&&b.right<=parent.right}]})");
     assert.ok(rows.length&&rows.every(row=>row.sameLine&&row.fits),`${page} ${language} ${textScale} ${width}: ${JSON.stringify(rows)}`);
    }
   }
  }
 }},
 {id:'import-compact-layout',stage:'imports',title:'Import uses a horizontal header and a destination strip below full-width source cards; source cards retain capacity and stage information in a compact layout',covers:['compact Import spacing','horizontal space','full-width capacity analysis','source density'],run:async h=>{
  await h.size(1440,940);await h.prefs({textScale:1.25,sourceLayout:'list',showDashboard:true});await h.nav('Import');await h.nav('Files & folders');
  await h.js("document.querySelectorAll('details.workspace-details').forEach(details=>details.open=false)");await h.settle();
  const layout=await h.js<{top:number;height:number;fullWidth:boolean;stripBelow:boolean;capacityVisible:boolean;stagesVisible:boolean}>("(()=>{const card=document.querySelector('article.source-row'),r=card.getBoundingClientRect(),sources=document.querySelector('.source-workspace').getBoundingClientRect(),destination=document.querySelector('.destination-strip').getBoundingClientRect();return {top:r.top,height:r.height,fullWidth:r.width>=sources.width-2,stripBelow:destination.top>=sources.bottom-1,capacityVisible:card.querySelector('[data-testid=storage-capacity]').checkVisibility(),stagesVisible:card.querySelector('[data-testid=source-steps]').checkVisibility()}})()");
  await fs.writeFile(path.join(h.report,'import-density.json'),JSON.stringify(layout,null,2));
  assert.ok(layout.fullWidth&&layout.stripBelow,`source cards take the full width and the destination strip sits below: ${JSON.stringify(layout)}`);assert.ok(layout.top<360,`source list starts too low: ${JSON.stringify(layout)}`);assert.ok(layout.height<260,`idle source card is too tall: ${JSON.stringify(layout)}`);
  assert.equal(await h.js<boolean>("document.querySelector('.import-dashboard')?.checkVisibility()&&document.querySelector('[data-testid=parallel-summary]')?.checkVisibility()"),true,'overview and parallel limit remain visible');
  const capacityWidths=await h.js<boolean>("[...document.querySelectorAll('article.source-row .storage-track')].every(track=>{const card=track.closest('article.source-row'),r=track.getBoundingClientRect(),c=card.getBoundingClientRect(),style=getComputedStyle(card);return Math.abs(r.left-(c.left+parseFloat(style.borderLeftWidth)+parseFloat(style.paddingLeft)))<2&&Math.abs(r.right-(c.right-parseFloat(style.borderRightWidth)-parseFloat(style.paddingRight)))<2;})");
  assert.equal(capacityWidths,true,'capacity analysis spans the full card content width');
  const summaryInline=await h.js<boolean>("[...document.querySelectorAll('article.source-row .storage-summary')].every(summary=>{const heading=summary.querySelector('.storage-heading').getBoundingClientRect(),legend=summary.querySelector('.storage-legend').getBoundingClientRect();return Math.abs(heading.top-legend.top)<5&&legend.left>=heading.right&&summary.scrollWidth<=summary.clientWidth+1;})");
  assert.equal(summaryInline,true,'capacity numbers and complete legend share one row when space permits');
  assert.equal(layout.capacityVisible,true,'capacity remains visible');assert.equal(layout.stagesVisible,true,'all stages remain visible');await h.shot('import-compact-layout');
 }},
 {id:'import-scan',stage:'imports',title:'Read-only drive scanning exposes media formats without copying files, and drive cards expand and collapse in place',covers:['scan flow','card disclosure','cancel and rescan'],run:async h=>{
  await h.until('source card disclosures',"document.querySelectorAll('details.source-disclosure').length===6");
  assert.equal(await h.js<boolean>("Array.from(document.querySelectorAll('details.source-disclosure')).every(details=>!details.open)"),true,'Drive details must start collapsed');
  assert.equal(await h.js<boolean>("document.querySelector('#parallel-source-limit')===null&&document.querySelector('.concurrency-control')===null"),true,'Parallel default belongs in Settings → Performance');
  const before=(await h.state()).jobs.length;
  await h.action({type:'scan',sourceId:'fixture:1'});await h.action({type:'stop'});await h.waitFor('scan cancellation',async()=>!(await h.state()).scanningSources?.length);
  await h.action({type:'scan',sourceId:'fixture:1'});await h.waitFor('media scan',async()=>!!(await h.state()).sourceInventories?.['fixture:1']);
  const scan=(await h.state()).sourceInventories!['fixture:1']!;assert.equal(scan.media,2);assert.equal((await h.state()).jobs.length,before,'Scanning starts no job');
  await h.until('scanned card content',"document.querySelector('[data-testid=source-media-summary][data-source-id=\"fixture:1\"]')");
  const layout:{label:string;rows:Row[]}[]=[];
  const measure=async(label:string)=>{const rows=await h.js<Row[]>(cardRows);layout.push({label,rows});await fs.writeFile(path.join(h.report,'source-card-layout.json'),JSON.stringify({measurements:layout},null,2));assert.ok(rows.every(row=>row.controlsFit),`Card controls overflow at ${label}: ${JSON.stringify(rows.filter(row=>!row.controlsFit))}`);return rows;};
  const compact=await measure('compact-125');await h.shot('source-cards-compact');
  assert.equal(await h.js<boolean>("Array.from(document.querySelectorAll('article.source-row')).every((card,index,cards)=>{const style=getComputedStyle(card);return parseFloat(style.borderTopWidth)>0&&parseFloat(style.borderBottomWidth)>0&&(!index||card.getBoundingClientRect().top>cards[index-1].getBoundingClientRect().bottom);})"),true,'Each source has a separate bordered surface and gap');
  assert.equal(await h.js<boolean>("document.querySelector('[data-testid=source-media-summary][data-source-id=\"fixture:1\"]')?.checkVisibility()"),false);
  await h.click('article[data-source-id="fixture:1"] .source-step-row > .source-disclosure-toggle');
  assert.equal(await h.js<boolean>("Array.from(document.querySelectorAll('article.source-row')).every(card=>card.querySelector('details.source-disclosure').open===(card.dataset.sourceId==='fixture:1'))"),true,'Expanding one card must leave the others collapsed');
  const summary="document.querySelector('[data-testid=source-media-summary][data-source-id=\"fixture:1\"]')";
  await h.until('media format summary',`${summary}?.textContent.includes('PNG')&&${summary}?.textContent.includes('MP4')&&${summary}?.checkVisibility()`);
  assert.equal(await h.js<boolean>("document.querySelector('[data-testid=media-pie]')===null"),true,'Pie chart has been removed');
  await h.settle();
  const expanded=await measure('expanded-125');assert.ok(expanded.find(row=>row.sourceId==='fixture:1')!.height>compact.find(row=>row.sourceId==='fixture:1')!.height);await h.shot('source-card-expanded');await h.shot('drive-details');
  const checked=(await h.state()).sourceCameraInfo?.['fixture:1']?.checked??0;
  await h.click('article[data-source-id="fixture:1"] .source-step-row > .source-disclosure-toggle');await h.settle();
  const collapsed=await measure('collapsed-125');assert.ok(collapsed.find(row=>row.sourceId==='fixture:1')!.height<expanded.find(row=>row.sourceId==='fixture:1')!.height);
  assert.equal((await h.state()).sourceInventories!['fixture:1']!.media,2);assert.ok(((await h.state()).sourceCameraInfo?.['fixture:1']?.checked??0)>=checked,'Collapsing must retain camera scan progress');
  assert.equal(await h.js<boolean>(`${summary}?.textContent.includes('PNG')&&${summary}?.textContent.includes('MP4')`),true,'Collapsing must retain scan results');
  await h.prefs({textScale:1.5});await measure('compact-150');await h.shot('source-cards-compact-150');
  await h.size(1000,760);
  for(const language of ['en','zh-Hans','zh-Hant','ja'] as const){
   await h.prefs({language});
   const misfits=await h.js<string[]>("Array.from(document.querySelectorAll('.titlebar-actions button,.titlebar-actions label,.titlebar-actions summary,.titlebar-page-title')).filter(control=>!control.closest('.overflow-menu-items')).map(control=>{const box=control.getBoundingClientRect(),bar=document.querySelector('.window-titlebar').getBoundingClientRect();return box.left>=104&&box.right<=bar.right&&box.bottom<=bar.bottom?'':(control.getAttribute('data-testid')||control.className||control.tagName)+' '+Math.round(box.left)+'-'+Math.round(box.right)+' of '+Math.round(bar.right);}).filter(Boolean)");
   assert.deepEqual(misfits,[],language+' titlebar controls must fit 1000px at 150%: '+misfits.join('; '));await h.shot('titlebar-1000-150-'+language);
  }
 }},
 {id:'import-storage-strips',stage:'imports',title:'Storage strips show continuous used/free segments and scanned media categories without overflow',covers:['capacity bars','bars never clip'],run:async h=>{
  await scanned(h);
  await h.until('media categories in the strip',"document.querySelector('article[data-source-id=\"fixture:1\"] [data-storage-kind=PNG]')&&document.querySelector('article[data-source-id=\"fixture:1\"] [data-storage-kind=MP4]')");
  const valid=await h.js<boolean>("Array.from(document.querySelectorAll('.storage-track')).every(track=>{const total=Array.from(track.children).reduce((sum,item)=>sum+parseFloat(item.style.width),0);return Math.abs(total-100)<.001&&track.scrollWidth<=track.clientWidth+1&&!!track.getAttribute('aria-valuetext');})");
  assert.equal(valid,true);
  assert.equal(await h.js<number>("document.querySelectorAll('article.source-row [data-testid=storage-capacity]').length"),6);
  await h.shot('storage-capacity-strips');
 }},
 {id:'import-source-layout',stage:'imports',title:'Source layout switches between a saved two-column grid and one-column list, adapting to narrow windows',covers:['grid and list layout','persisted layout','no horizontal overflow at large text'],run:async h=>{
  const rows=()=>h.js<{x:number;y:number;width:number}[]>("Array.from(document.querySelectorAll('article.source-row')).map(card=>{const r=card.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width};})");
  const columns=async(two:boolean)=>{const r=await rows();return r.length===6&&(two?Math.abs(r[0]!.y-r[1]!.y)<2&&r[1]!.x>r[0]!.x:Math.abs(r[0]!.x-r[1]!.x)<2&&r[1]!.y>r[0]!.y);};
  await h.size(1600,940);
  await h.click('[data-testid=source-layout-grid]');
  await h.until('grid selected',"document.querySelector('[data-testid=source-layout-grid]').getAttribute('aria-pressed')==='true'");
  await h.waitFor('two columns',()=>columns(true),{seen:rows});
  await h.waitFor('saved grid preference',async()=>(await savedPreferences(ctx.root)).sourceLayout==='grid');
  await h.shot('sources-grid');
  await h.click('article.source-row .source-step-row > .source-disclosure-toggle');
  assert.equal(await h.js<number>("document.querySelectorAll('details.source-disclosure[open]').length"),1);
  await h.shot('sources-grid-expanded');
  await h.click('article.source-row .source-step-row > .source-disclosure-toggle');
  await h.size(1000,760);await h.prefs({textScale:1.5});
  await h.waitFor('grid adapts to narrow workspace',()=>columns(false),{seen:rows});
  assert.equal(await h.js<boolean>("document.querySelector('.main-content').scrollWidth<=document.querySelector('.main-content').clientWidth"),true,'No horizontal overflow with large text');
  await h.shot('sources-grid-narrow');
  await h.size(1600,940);
  await h.click('[data-testid=source-layout-list]');
  await h.waitFor('one-column list',()=>columns(false),{seen:rows});
  await h.waitFor('saved list preference',async()=>(await savedPreferences(ctx.root)).sourceLayout==='list');
  await h.shot('sources-list');
 }},
 {id:'import-metadata',stage:'imports',title:'Photo metadata is readable and collapsed; video summaries omit shutter count in every language',covers:['per-file review preview','metadata sheet','4 locales'],run:async h=>{
  // Fixture-only: the real preview UI runs through its bridge, without native dialogs or user files.
  const photo:Metadata={camera:'Fixture camera',date:'2025-06-26T13:50:35+08:00',exposure:{lens:'Fixture 24–70mm',aperture:2.8,iso:400,exposureTime:1/125,focalLength:35,exposureCompensation:0.3},shutterCount:123,shutterNote:'total',fields:{'EXIF:Model':'Fixture camera','EXIF:ISO':400}};
  let selected={path:path.join(ctx.root,'source-1','photo.png'),metadata:photo};
  // Through the QA hook when there is one, so the real handler stays for later checks; else replaced for the rest of the run.
  if(h.hooks)h.hooks.inspect=()=>selected.metadata;else for(const channel of ['importer:summary','importer:exif']){ipcMain.removeHandler(channel);ipcMain.handle(channel,()=>selected.metadata);}
  const open=async(name:string)=>{await h.js(`Array.from(document.querySelectorAll('.review-source-button')).find(button=>button.textContent.includes(${JSON.stringify(name)})).click()`);await h.until('metadata dialog',"document.querySelector('.metadata-dialog')?.open===true");};
  const close=async()=>{await h.click('[data-testid=metadata-close]');await h.until('animated metadata close',"document.querySelector('.metadata-dialog')===null");};
  try{
   await h.action({type:'preview',sourceId:'fixture:1'});await h.until('per-file review preview',"document.querySelector('.review-source-button')");
   await open('photo.png');
   assert.equal(await h.js<string>("document.querySelector('[data-testid=metadata-timezone]').textContent"),'UTC+08:00');
   assert.equal(await h.js<string>("document.querySelector('[data-testid=metadata-capture-time]').textContent"),'13:50:35');assert.ok(await h.js<boolean>("document.querySelector('.capture-summary').textContent.includes('Jun 26, 2025')"));
   const exposure=await h.js<string>("document.querySelector('[data-testid=metadata-exposure]').textContent");for(const expected of ['Fixture 24–70mm','2.8','400','1/125','35','+0.3'])assert.ok(exposure.includes(expected),exposure);
   assert.equal(await h.js<string>("document.querySelector('[data-testid=metadata-shutter-count]').textContent"),'123');
   assert.equal(await h.js<boolean>("document.querySelector('[data-testid=metadata-details]').open"),false);
   assert.equal(await h.js<boolean>("document.querySelector('.metadata-fields').checkVisibility()"),false,'Full metadata fields must not be visible before expanding');
   assert.equal(await h.js<boolean>("document.querySelector('[data-testid=metadata-details] summary').getBoundingClientRect().bottom<=document.querySelector('.metadata-inspector').getBoundingClientRect().bottom"),true,'The metadata disclosure must fit in the initial summary without scrolling');
   await h.shot('photo-metadata-collapsed');
   await h.click('[data-testid=metadata-details] summary');
   assert.equal(await h.js<boolean>("document.querySelector('[data-testid=metadata-details]').open"),true);
   await h.until('full metadata fields after animated expansion',"document.querySelector('.metadata-fields').checkVisibility()");
   await h.shot('photo-metadata-expanded');await close();
   selected={path:path.join(ctx.root,'source-1','clip.mp4'),metadata:{...photo,shutterCount:999,shutterNote:'mechanical'}};
   for(const language of ['en','zh-Hans','zh-Hant','ja'] as const){
    await h.prefs({language});await open('clip.mp4');
    assert.equal(await h.js<boolean>("document.querySelector('[data-testid=metadata-details]').open"),false);
    assert.equal(await h.js<boolean>("document.querySelector('[data-testid=metadata-shutter-count]')===null"),true);
    assert.equal(await h.js<boolean>("document.querySelector('.shutter-note')===null"),true);
    assert.equal(await h.js<string>("document.querySelector('[data-testid=metadata-timezone]').textContent"),'UTC+08:00');
    await h.shot('video-metadata-'+language);await close();
   }
  }finally{if(h.hooks)h.hooks.inspect=undefined;}
 }},
 {id:'import-rule-invalidates-review',stage:'imports',title:'Changing an unknown-file rule invalidates a ready import review',covers:['review invalidation'],run:async h=>{
  const ready=await h.action({type:'preview',sourceId:'fixture:1'});assert.ok(ready.review);const before=ready.jobs.length;
  const changed=await h.action({type:'unknownRule',extension:'dat',folder:null,remember:false});assert.equal(changed.review,undefined);assert.equal(changed.jobs.length,before);
 }},
 {id:'import-review-footer',stage:'imports',title:'Review actions Copy reviewed files and Discard review stay fully inside the viewport at every window and text size',covers:['sticky review footer','no clipping'],run:async h=>{
  const bad:Record<string,unknown>[]=[];
  await h.action({type:'preview',sourceId:'fixture:1'});await h.until('review footer',"document.querySelector('.review-footer button')");
  for(const [w,height] of [[1000,720],[1440,940]] as const){await h.size(w,height);
   for(const scale of [1,2]){await h.prefs({textScale:scale});await h.settle();
    const found=await h.js<Record<string,unknown>[]>("Array.from(document.querySelectorAll('.review-footer button')).map(b=>{const r=b.getBoundingClientRect();return {text:b.textContent.trim(),top:r.top,bottom:r.bottom,height:r.height,vh:window.innerHeight,ok:r.top>=0&&r.bottom<=window.innerHeight+0.5&&r.height>=28};})");
    if(found.length<2)bad.push({window:`${w}x${height}`,scale,found});for(const f of found)if(!f.ok)bad.push({window:`${w}x${height}`,scale,...f});}}
  assert.deepEqual(bad,[],'Review actions not fully visible');
 }},
 {id:'import-stop',stage:'imports',suite:'import',title:'Five sources run and the sixth queues; an organization queues behind them; Stop stops every one of them',covers:['parallel limit','queue','Stop','organization queue'],skip:async h=>h.hooks?undefined:'needs the QA hook (unpackaged --codex-test build)',run:async h=>{
  // Imports wait at the QA gate, so Stop always meets running and queued jobs, however fast or slow the machine is.
  await h.prefs({parallel:5});
  const earlier=new Set((await h.state()).jobs.map(j=>j.id));
  h.releaseHold=h.hooks!.hold();
  await h.action({type:'start'});
  await h.waitFor('five imports held at the start',()=>h.hooks!.held().size===5,{seen:async()=>(await h.state()).jobs.map(j=>j.phase)});
  const started=await h.state(),fresh=started.jobs.filter(j=>!earlier.has(j.id));
  assert.equal(fresh.filter(j=>['discovering','verifying','copying'].includes(j.phase)).length,5,JSON.stringify(fresh.map(j=>j.phase)));assert.equal(fresh.filter(j=>j.phase==='queued').length,1);
  const queued=await h.action({type:'organize',destinationIndex:0});assert.equal(queued.jobs.find(job=>job.organization&&!earlier.has(job.id))?.phase,'queued','Organization waits behind existing imports');
  await fs.writeFile(path.join(h.report,'queue.json'),JSON.stringify(queued,null,2));
  await h.action({type:'stop'});h.releaseHold();h.releaseHold=undefined;
  await h.waitFor('every job settles after Stop',async()=>(await h.state()).jobs.every(j=>ended(j.phase)),{seen:async()=>(await h.state()).jobs.map(j=>j.phase)});
  const settled=(await h.state()).jobs.filter(j=>!earlier.has(j.id));
  assert.equal(settled.length,7,'six imports and the organization');
  assert.deepEqual(settled.map(j=>j.phase),Array(7).fill('stopped'),'Stop stops running and queued jobs alike');
  await h.until('organization listed in import dashboard',"document.querySelector('.import-dashboard .progress-jobs')?.textContent.includes('Library organization')");await h.shot('queued-organization-progress');
 }},
 {id:'import-retry-duplicates',stage:'imports',suite:'import',title:'Importing copies all source contents and a second run verifies duplicates without copying',covers:['import flow end to end','duplicate detection on re-import'],budgetMs:150000,run:async h=>{
  await h.prefs({parallel:5});
  await filedByFileDate(h,async()=>{
  const run=async()=>{const before=new Set((await h.state()).jobs.map(j=>j.id));await h.action({type:'start'});
   await h.waitFor('copy completion',async()=>{const jobs=(await h.state()).jobs.filter(j=>!before.has(j.id));return jobs.length===6&&jobs.every(j=>ended(j.phase));},{timeoutMs:60000,seen:async()=>(await h.state()).jobs.filter(j=>!before.has(j.id)).map(j=>j.phase)});
   const jobs=(await h.state()).jobs.filter(j=>!before.has(j.id));assert.ok(jobs.every(j=>j.phase==='complete'),JSON.stringify(jobs.map(j=>({phase:j.phase,detail:j.detail,errors:j.errors.slice(0,2)}))));return jobs;};
  await run();
  const backup=path.join(ctx.root,'destination','photobackup');
  // Videos go to the video folder (the fixture's layout keeps them apart), and files that are not photos or videos to the
  // library's other-files folder beside it.
  const videos=(await h.state()).preferences.videoDestinations![0]!;
  const library=async()=>[...await digests(backup),...await digests(videos),...await digests(await otherFilesRoot(backup)).catch(()=>[])];
  const copied=await library();for(const [file,hash] of ctx.originals)if(file.startsWith(path.join(ctx.root,'source-')))assert.ok(copied.includes(hash),`Missing copied content: ${file}`);
  const repeated=await run();assert.ok(repeated.every(j=>j.alreadyImported||english(j.detail).startsWith('0 copied')),'Repeated imports must not copy duplicates');
  assert.equal((await library()).length,copied.length,'Repeated imports must not add files to the backup');
  });
 }},
 {id:'import-nested-folder',stage:'imports',suite:'import',title:'Concurrent sources create a fresh nested backup folder without directory races',covers:['parallel imports into a new folder'],budgetMs:120000,run:async h=>{
  const before=new Set((await h.state()).jobs.map(job=>job.id));
  const nested=path.join(ctx.root,'destination','fresh-backup','nested');
  assert.equal(await fs.stat(nested).then(()=>true,()=>false),false);
  await filedByFileDate(h,async()=>{try{
   await h.prefs({...photoFolders(ctx,'fresh-backup/nested'),parallel:5});
   await h.action({type:'start'});
   await h.waitFor('concurrent new destination folders',async()=>{const jobs=(await h.state()).jobs.filter(job=>!before.has(job.id));return jobs.length===6&&jobs.every(job=>ended(job.phase));},{timeoutMs:60000});
   const jobs=(await h.state()).jobs.filter(job=>!before.has(job.id));assert.ok(jobs.every(job=>job.phase==='complete'),JSON.stringify(jobs.map(job=>({phase:job.phase,errors:job.errors.slice(0,2)}))));
   assert.ok((await fs.stat(nested)).isDirectory());
   const hashes=new Set([...await digests(nested),...await digests((await h.state()).preferences.videoDestinations![0]!),...await digests(await otherFilesRoot(nested))]);for(const [file,hash] of ctx.originals)if(file.startsWith(path.join(ctx.root,'source-')))assert.ok(hashes.has(hash),`Concurrent import missing ${file}`);
  }finally{await h.prefs(photoFolders(ctx,'photobackup'));}});
 }},
 {id:'import-quick-match',stage:'imports',suite:'import',title:'Photos that Quick match finds in the backup are never called verified: in the review, on the card, in the job details and in the job record',covers:['quick match wording','no verified import without a full read'],budgetMs:120000,run:async h=>{
  // One match in 50 is read in full anyway: with three photos at least one stays a quick match.
  const photos=[1,2,3].map(seed=>({file:path.join(ctx.root,'source-1',`QUICK_${seed}.JPG`),bytes:datedPhoto(seed)})),copies:string[]=[];
  try{
   for(const photo of photos)await fs.writeFile(photo.file,photo.bytes);
   await filedByFileDate(h,async()=>{
    const review=async()=>{await h.action({type:'preview',sourceId:'fixture:1'});await h.waitFor('review',async()=>!!(await h.state()).review);return (await h.state()).review!.plans[0]!.entries.filter(entry=>photos.some(photo=>photo.file===entry.source));};
    // Copies the app didn't make, at the places it would file these photos: it has no checksum for them.
    for(const entry of await review()){copies.push(entry.destination);await fs.mkdir(path.dirname(entry.destination),{recursive:true});await fs.copyFile(entry.source,entry.destination);}
    assert.equal(copies.length,3);await h.action({type:'discardReview'});
    assert.ok((await review()).every(entry=>entry.skip)&&(await review()).some(entry=>entry.quick),'the review finds them by quick match');
    await h.until('quick matches in the review',"document.querySelector('[data-testid=review-quick-matched]')?.textContent.includes('not read in full')");await h.shot('quick-match-review');
    await h.action({type:'discardReview'});
    const run=async()=>{const before=new Set((await h.state()).jobs.map(job=>job.id));await h.action({type:'start',sourceId:'fixture:1'});
     await h.waitFor('import',async()=>(await h.state()).jobs.some(job=>!before.has(job.id)&&ended(job.phase)),{timeoutMs:60000});
     const job=(await h.state()).jobs.find(item=>!before.has(item.id))!;assert.equal(job.phase,'complete',JSON.stringify(job.errors));assert.ok(job.importResult?.quick,JSON.stringify(job.importResult));return job;};
    await run();
    // Nothing is left to copy now: everything was found in the backup, and the quick matches are named.
    const job=await run(),quick=job.importResult!.quick!;
    assert.equal(job.alreadyImported,true);assert.match(english(job.detail),new RegExp(`were found in the backup · ${quick} matched by name, size and ends, not read in full`));assert.doesNotMatch(english(job.detail),/verified/);
    await h.until('the card names them',`document.querySelector('article[data-source-id="fixture:1"] [data-testid=quick-matched]')?.textContent==='${quick} not read in full'`);
    assert.equal(await h.js<boolean>("/verified/i.test(document.querySelector('article[data-source-id=\"fixture:1\"]').textContent)"),false,'the card claims no verification');
    await h.shot('quick-match-card');
   });
  }finally{for(const file of [...photos.map(photo=>photo.file),...copies])await fs.rm(file,{force:true});}
 }},
];
