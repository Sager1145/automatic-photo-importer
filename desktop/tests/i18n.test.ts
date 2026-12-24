import { freshOrganizeOptions } from '../run-policy';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator, formatBytes, formatNumber, I18nProvider, languages, localeNames, translationCatalogs, useTranslation } from '../renderer/i18n';
import type {AppState, Inventory, Job, SourceCameraInfo} from '../shared';
import { formatMessage, joined, message, text, toMessage } from '../messages';
import { ErrorLog, gatherErrors } from '../error-log';
import { gated } from './gated';
import {withFigures} from '../core/inventory';
import { defaultPreferences } from '../preferences';
// The Settings path examples pick a random camera and capture; 0 pins the first: NIKON Z 9, DSC_0001.NEF, DSC_0002.MOV.
Math.random = () => 0;
/** What main publishes: the log of every error, built from the state. */
const logged = (value: AppState) => (value.errorLog = new ErrorLog().update(gatherErrors(value)), value);

test('all four languages have readable names and translate primary UI', () => {
  assert.deepEqual(languages, ['en', 'zh-Hans', 'zh-Hant', 'ja']);
  assert.deepEqual(languages.map(language => createTranslator(language)('Settings')), ['Settings', '设置', '設定', '設定']);
  assert.equal(localeNames['zh-Hant'], '繁體中文');
  for (const catalog of Object.values(translationCatalogs)) {
    assert.ok(Object.keys(catalog).length > 200);
    for (const [key, value] of Object.entries(catalog)) {
      assert.ok(value, `Missing translation for ${key}`);
      assert.deepEqual([...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort(), [...key.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort(), `Placeholders differ for ${key}`);
    }
  }
});
test('fallback and interpolation preserve filenames, EXIF tokens and unmatched placeholders', () => {
  const t = createTranslator('ja');
  assert.equal(t('Unknown technical message: {name}', { name: 'DSC_0001.NEF' }), 'Unknown technical message: DSC_0001.NEF');
  assert.equal(t('Preview of {name}', { name: 'Nikon Z6III <RAW>' }), 'Nikon Z6III <RAW> のプレビュー');
  assert.equal(t('{count} files', { count: 0 }), '0 ファイル');
  assert.equal(t('{count} files'), '{count} ファイル');
  assert.equal(t('toString'), 'toString');
  assert.equal(t('__proto__'), '__proto__');
  assert.equal(t('Available tokens: {year}, {yyyymm}, {month}, {monthName}, {yearMonthName}, {day}, {yyyyMMdd}, {camera}'), '使用可能なトークン：{year}、{yyyymm}、{month}、{monthName}、{yearMonthName}、{day}、{yyyyMMdd}、{camera}');
});
test('provider selects the persisted language and escapes user data through React', () => {
  function Label() { const { t } = useTranslation(); return createElement('span', null, t('Preview of {name}', { name: '<camera>' })); }
  assert.equal(renderToStaticMarkup(createElement(I18nProvider, { language: 'zh-Hant', children: createElement(Label) })), '<span>&lt;camera&gt; 的預覽</span>');
});
test('byte formatting uses consistent decimal units and safe empty values', () => {
  assert.equal(formatBytes(1_500_000, 'ja'), '1.5 MB');
  assert.equal(formatBytes(Infinity, 'en'), '0 B');
  assert.equal(formatBytes(0, 'zh-Hans'), '0 B');
});

test('copy and discovery labels describe destinations, media types and mounted storage in every language', () => {
  const labels = [
    ['Copy to both destinations','复制到两个目标','複製到兩個目的地','両方の保存先にコピー'],
    ['Folder backup','文件夹备份','資料夾備份','フォルダーバックアップ'],
    ['Media layout','媒体文件布局','媒體檔案配置','メディアの配置'],
    ['A separate video backup folder','单独的视频备份文件夹','獨立的影片備份資料夾','動画用の別のバックアップフォルダー'],
  ];
  for (const values of labels) for (const [index,language] of languages.entries()) assert.equal(createTranslator(language)(values[0]),values[index]);
});

test('every literal UI translation key has translations in all supported languages', () => {
  const source = ['RootApp.tsx', 'ui.tsx', 'progress.tsx'].map(name => readFileSync(new URL(`../renderer/${name}`, import.meta.url), 'utf8')).join('\n');
  const keys = [...source.matchAll(/\bt\("([^"\n]+)"/g)].map(match => match[1]);
  for (const key of keys) for (const [language, catalog] of Object.entries(translationCatalogs)) {
    assert.ok(Object.hasOwn(catalog, key), `${language}: ${key}`);
  }
});

test('camera information renders multiple EXIF models separately from unconfirmed hints in every language', async () => {
  const { SourceCameraInformation } = await import('../renderer/RootApp');
  const info = {
    status: 'reading' as const,
    hints: [{ name: 'NIKON Z6III card', evidence: 'drive-name' as const }, { name: 'Canon', evidence: 'file-type' as const }],
    models: [{ name: 'NIKON Z6III', files: 2, bytes: 1_500_000 }, { name: 'Canon EOS R5', files: 1, bytes: 900_000 }],
    checked: 4, total: 7, unknown: 1,
  };
  for (const language of languages) {
    const t = createTranslator(language);
    const markup = renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(SourceCameraInformation, { sourceId: 'test-card', info }) }));
    assert.ok(markup.includes('data-testid="source-camera-info"'));
    assert.ok(markup.includes('data-source-id="test-card"'));
    assert.ok(markup.includes(t('Camera hints — unconfirmed')));
    assert.ok(markup.includes(t('Drive name')));
    assert.ok(markup.includes(t('Confirmed by EXIF metadata')));
    assert.ok(markup.includes('<li>NIKON Z6III</li>'));
    assert.ok(markup.includes('<li>Canon EOS R5</li>'));
    assert.ok(markup.includes(t('Reading camera metadata: {checked}/{total}', { checked: 4, total: 7 })));
    assert.ok(!markup.includes('1.5 MB') && !markup.includes(t('{count} files', { count: 2 })), 'Only names are shown, no counts');
  }
});

test('camera information reports partial, stopped and empty results accurately', async () => {
  const { SourceCameraInformation } = await import('../renderer/RootApp');
  for (const status of ['complete', 'stopped', 'error'] as const) {
    const markup = renderToStaticMarkup(createElement(I18nProvider, { ...defaultPreferences, language:'en', children: createElement(SourceCameraInformation, { sourceId: 'empty-card', info: { status, hints: [], models: [], checked: 0, total: 2, unknown: 0, ...(status === 'error' ? { error: 'Read failure' } : {}) } }) }));
    assert.ok(markup.includes('No camera models confirmed in checked files.'));
    assert.ok(!markup.includes('Camera hints — unconfirmed'));
    assert.ok(markup.includes(status === 'complete' ? 'Camera metadata checked: 0/2' : status === 'stopped' ? 'Camera metadata scan stopped: 0/2' : 'Camera metadata scan incomplete: 0/2'));
    if (status === 'error') assert.ok(!markup.includes('Read failure'), 'Error details belong in All errors');
  }
});

test('edited-export folder settings localize the default and custom preview without changing the regular template', async () => {
  const {SettingsPage}=await import('../renderer/RootApp');
  const labels=['Edited exports folder','编辑导出文件夹','編輯匯出資料夾','編集済み書き出しフォルダー'];
  for(const folder of [undefined,'finished'])for(const [index,language] of languages.entries()){
    const state:AppState={preferences:{...defaultPreferences, language,appearance:'system',textScale:1.25,accent:'coral',automatic:false,parallel:2,destinations:['/Volumes/A/photobackup'],copyMode:'single',template:'{camera}/{year}/{yyyymm}',mediaLayout:'flat',videoTemplate:'',unknownRules:{},...(folder===undefined?{}:{editedFolder:folder})},sources:[],jobs:[],history:[],platform:'darwin',organizeOptions:freshOrganizeOptions()};
    const markup=renderToStaticMarkup(createElement(I18nProvider,{language,children:createElement(SettingsPage,{state,act:()=>{},busy:false})}));
    assert.ok(markup.includes(labels[index]));
    assert.ok(markup.includes(`placeholder="editied" value="${folder??'editied'}"`));
    const previewStart=markup.indexOf('data-testid="edited-export-preview"');assert.ok(previewStart>=0);
    const regular=markup.slice(0,previewStart).replace(/<[^>]+>/g,'');
    const edited=markup.slice(previewStart).replace(/<[^>]+>/g,'');
    assert.ok(regular.includes('photobackupNIKON Z 92026202610DSC_0001.NEF'),'The regular template must retain its configured camera/year/month order');
    assert.ok(edited.includes(`photobackup2026202610${folder??'editied'}NIKON Z 9DSC_0001.jpg`),'Only the edited-export example uses the year/month/export-folder/camera order');
    assert.ok(markup.includes(createTranslator(language)('Edited exports go here, inside each month folder.')));
  }
});

test('folder settings show the other-files folder beside the library and its folders, in every language', async () => {
  const {SettingsPage}=await import('../renderer/RootApp');
  for(const language of languages){
    const state={preferences:{...defaultPreferences,language,destinations:['/Volumes/A/photobackup'],template:'{camera}/{year}/{yyyymm}',mediaLayout:'flat'},sources:[],jobs:[],errors:[]} as unknown as AppState;
    const markup=renderToStaticMarkup(createElement(I18nProvider,{language,children:createElement(SettingsPage,{state,act:()=>{},busy:false})}));
    const t=createTranslator(language);
    assert.ok(markup.includes(t('Other files')),language);
    assert.ok(markup.includes(t('Files that are not camera photos or videos go to {folder}, beside the library on the same drive.',{folder:'/Volumes/A/photobackup-otherfiles'})),language);
    const folders=markup.slice(markup.indexOf('data-testid="other-files-folders"')).replace(/<[^>]+>/g,'');
    for(const name of ['Screenshots','Chat images','Broken files','Unknown files','Other files'])assert.ok(folders.includes(name),`${language}: ${name}`);
    // The template's date levels, without the camera.
    const preview=markup.slice(markup.indexOf('data-testid="other-files-preview"')).replace(/<[^>]+>/g,'');
    assert.ok(preview.includes('photobackup-otherfilesScreenshots2026202601Screenshot_20260115-093000.png'),preview.slice(0,200));
  }
});

test('organization shows the exact selected folder scope and retains an explicit whole-destination option', async () => {
  const { Organization, ReviewPanel } = await import('../renderer/RootApp');
  for (const language of languages) {
    const state: AppState = { preferences: { ...defaultPreferences, language, appearance:'system', textScale:1.25, accent:'coral', automatic:true, parallel:2, destinations:['/Volumes/A006/photobackup'], copyMode:'single', template:'{year}/{yyyymm}/{camera}', mediaLayout:'flat',videoTemplate:'', unknownRules:{} }, sources:[], jobs:[], history:[], platform:'darwin',organizeOptions:freshOrganizeOptions(), organizationFolders:{'/Volumes/A006/photobackup':['2024','2025','2026']} };
    const t = createTranslator(language);
    const render = () => renderToStaticMarkup(createElement(I18nProvider, {language, children:createElement(Organization, {state, act:()=>{}, busy:false})}));
    const selected = render();
    assert.ok(selected.includes(t('Choose folders…')));
    assert.ok(selected.includes(t('Use whole destination')));
    assert.ok(selected.includes(t('Only the selected folders will be scanned.')));
    assert.ok(selected.includes('<li>2024</li><li>2025</li><li>2026</li>'));
    assert.ok(selected.includes('/Volumes/A006/photobackup'));
    assert.ok(!selected.includes('settings-fieldset'),'Organization must not duplicate the Settings configurator');
    state.organizationFolders = {};
    const whole = render();
    assert.ok(whole.includes(t('Whole destination')) && whole.includes(t('Chosen folders')) && !whole.includes('<li>2024</li>'));
    assert.ok(!whole.includes(t('Use whole destination')));
    state.busyReview = true; state.reviewProgress = {phase:'planning', step:'checking', completed:123, total:400, bytes:0, totalBytes:0, speed:0, file:'/Volumes/A006/2024/photo.JPG'};
    const checking = renderToStaticMarkup(createElement(I18nProvider, {language, children:createElement(ReviewPanel, {state,act:()=>{},inspect:()=>{}})}));
    assert.ok(checking.includes(t('Building your file review…')) && checking.includes('/Volumes/A006/2024/photo.JPG'));
    assert.ok(checking.includes('aria-valuenow="31"') && checking.includes(t('{completed} of {total} files checked', {completed:(123).toLocaleString(language), total:(400).toLocaleString(language)})), `${language}: organization review shows a determinate bar`);
  }
});

test('unknown formats prompt is visible before opening rules and keeps imports available', async () => {
  const { UnknownFilesPrompt } = await import('../renderer/RootApp');
  const inventory: Inventory = withFigures({files:[{path:'/card/NOTES.DAT',relative:'NOTES.DAT',kind:'Other' as const,size:3,included:false}],media:0,companions:0,unknown:1,bytes:0,unknownExtensions:{dat:1},elapsedMs:0});
  for (const language of languages) {
    const t = createTranslator(language);
    const render = (scan=inventory) => renderToStaticMarkup(createElement(I18nProvider, {language,children:createElement(UnknownFilesPrompt, {sourceName:'Test card',inventory:scan,act:()=>{}})}));
    const markup = render();
    assert.ok(markup.includes('data-testid="unknown-files-prompt"'));
    assert.ok(markup.includes(t('Keep unknown files excluded')));
    assert.ok(markup.includes(t('Copy to camera folders')));
    assert.ok(markup.includes(t('Remember for these extensions')));
    assert.ok(markup.includes('type="checkbox" checked=""'));
    assert.ok(!markup.includes('unknown-explanation'), 'The prompt stays short: no explanation block');
    assert.ok(markup.includes(t('{name}: {count} unknown files skipped.', {name:'Test card',count:1})));
    assert.ok(!markup.includes('<select'));
    assert.ok(!markup.includes('disabled=""'));
    assert.equal(render({...inventory,unknown:0,unknownExtensions:{}}),'');
    assert.equal(renderToStaticMarkup(createElement(I18nProvider, {language, children:createElement(UnknownFilesPrompt, {sourceName:'Test card', inventory, knownRules:{dat:null}, act:()=>{}})})), '', 'Remembered exclusions should not prompt again');
  }
});


test('saved camera rules render as camera mode while custom folders and Ignore remain supported', async () => {
  const { SettingsPage } = await import('../renderer/RootApp');
  for (const language of languages) {
    const state: AppState = { preferences: { ...defaultPreferences, language, appearance:'system', textScale:1.25, accent:'coral', automatic:true, parallel:2, destinations:[], copyMode:'single', template:'{year}/{yyyymm}/{camera}', mediaLayout:'flat',videoTemplate:'', unknownRules:{dat:{action:'camera'},pdf:'Documents',txt:null} }, sources:[], jobs:[], history:[], platform:'darwin',organizeOptions:freshOrganizeOptions() };
    const t = createTranslator(language);
    const markup = renderToStaticMarkup(createElement(I18nProvider, {language,children:createElement(SettingsPage,{state,act:()=>{},busy:false})}));
    assert.ok(markup.includes(`<span class="extension-name">.dat</span><span>${t('Copy to camera folders')}</span>`));
    assert.ok(markup.includes(`<span class="extension-name">.pdf</span><span>${t('Copy to {folder}',{folder:'Documents'})}</span>`));
    assert.ok(markup.includes(`<span class="extension-name">.txt</span><span>${t('Ignore')}</span>`));
    assert.ok(markup.includes(`<option value="camera">${t('Copy to camera folders')}</option>`));
    assert.ok(markup.includes(`<option value="ignore" selected="">${t('Ignore')}</option>`));
    assert.ok(!markup.includes('[object Object]'));
  }
});


test('global controls stay independent of pages and source error details are isolated in the errors panel', async () => {
  const {TitlebarControls, ImportDesk, ActivityPanel, collectErrors} = await import('../renderer/RootApp');
  const state: AppState = {preferences:{...defaultPreferences, language:'en',appearance:'system',textScale:1.5,accent:'coral',automatic:true,parallel:2,destinations:['/backup'],copyMode:'single',template:'{year}/{yyyymm}/{camera}',mediaLayout:'flat',videoTemplate:'',unknownRules:{}},sources:[{id:'one',name:'Card one',path:'/one',transport:'storage'},{id:'two',name:'Card two',path:'/two',transport:'storage'}],jobs:[{id:'failed',source:{id:'one',name:'Card one',path:'/one',transport:'storage'},phase:'error',detail:text('copy failure detail'),errors:[text('copy failure detail')],backup:false as const}],history:[],platform:'darwin',organizeOptions:freshOrganizeOptions(),error:text('application failure detail'),sourceCameraInfo:{two:{status:'error',hints:[],models:[],checked:0,total:1,unknown:0,error:'camera failure detail'}},organizationRecovery:[{id:'r',root:'/backup',status:'pending',files:1,completed:0,error:'recovery failure detail'}]};
  const errors=collectErrors(logged(state),['connection failure detail']);assert.equal(errors.length,5);
  for(const language of languages){
    const t=createTranslator(language);
    const render=(child:ReturnType<typeof createElement>)=>renderToStaticMarkup(createElement(I18nProvider,{language,children:child}));
    const controls=render(createElement(TitlebarControls,{state,act:()=>{},errorCount:errors.length,onErrors:()=>{}}));
    for(const label of ['Start all selected','Stop imports','All errors'])assert.ok(controls.includes(t(label)));
    assert.ok(!controls.includes('global-automatic')&&!controls.includes('titlebar-overview'));
    assert.ok(!controls.includes('show-progress'));
    assert.ok(!controls.includes('Preview photo'));
    const desk=render(createElement(ImportDesk,{state,act:()=>{},inspect:()=>{},onOrganization:()=>{},onSettings:()=>{}}));
    assert.equal((desk.match(/<article data-source-id=/g)??[]).length,2);
    assert.ok(desk.includes(`aria-label="${t('Import dashboard')}"`),'The dashboard lives on the Import desk');
    for(const error of errors)assert.ok(!desk.includes(t(error.message)));
    const panel=render(createElement(ActivityPanel,{state,errors,act:()=>{}}));
    for(const error of errors)assert.ok(panel.includes(t(error.message)));
    assert.ok(panel.includes('Card one'));
  }
});

test('Organize now can queue behind imports and the desk dashboard lists organization jobs', async () => {
  const {Organization, ImportDashboard}=await import('../renderer/RootApp');
  const source={id:'card',name:'Card',path:'/card',transport:'storage' as const};
  const state: AppState={preferences:{...defaultPreferences, language:'en',appearance:'system',textScale:1.25,accent:'coral',automatic:true,parallel:2,destinations:['/backup'],copyMode:'single',template:'{year}/{yyyymm}/{camera}',mediaLayout:'flat',videoTemplate:'',unknownRules:{}},sources:[source],jobs:[{id:'import',source,phase:'copying',detail:text('Copying photos'),errors:[],backup:false as const}],history:[],platform:'darwin',organizeOptions:freshOrganizeOptions(),organizationFolders:{'/backup':['2024','2025','2026']}};
  for(const language of languages){
    const t=createTranslator(language),render=(child:ReturnType<typeof createElement>)=>renderToStaticMarkup(createElement(I18nProvider,{language,children:child}));
    const markup=render(createElement(Organization,{state,act:()=>{},busy:true}));
    const primary=markup.match(/<button[^>]*button-primary[^>]*data-testid="organize-now"[^>]*>[\s\S]*?<\/button>/)?.[0];assert.ok(primary?.includes(t('Organize now')));assert.ok(!primary?.includes('disabled'));
    const job={id:'organize',source:{id:'library',name:'Existing library',path:'/backup',transport:'folder' as const},phase:'queued' as const,detail:message('job.waitingForImports'),errors:[],backup:false,organization:true};state.jobs.push(job);
    const progress=render(createElement(ImportDashboard,{state,act:()=>{}}));assert.ok(progress.includes(t('Library organization')));assert.ok(progress.includes(t('Queued')));assert.ok(progress.includes(t(job.detail)));
    const queued=render(createElement(Organization,{state:gated(state),act:()=>{},busy:true}));assert.ok(queued.match(/<button[^>]*button-primary[^>]*data-testid="organize-now"[^>]*disabled/));state.jobs.pop();
  }
});

test('format problems and metadata read issues are isolated in All errors; acknowledged exclusions disappear',async()=>{
 const {collectErrors,ActivityPanel,ImportDesk}=await import('../renderer/RootApp');
 const state:AppState={preferences:{...defaultPreferences, language:'en',appearance:'system',textScale:1.25,accent:'coral',automatic:false,parallel:2,destinations:[],copyMode:'single',template:'{year}/{yyyymm}/{camera}',mediaLayout:'flat',videoTemplate:'',unknownRules:{},unknownDefault:'ask'},sources:[{id:'card',name:'Card',path:'/card',transport:'storage'}],jobs:[],history:[],platform:'darwin',organizeOptions:freshOrganizeOptions(),sourceInventories:{card:withFigures({files:[{path:'/card/NOTE.DAT',relative:'NOTE.DAT',size:10,kind:'Other',included:false}],media:0,companions:0,unknown:1,unknownExtensions:{dat:1},bytes:0,elapsedMs:0,issues:[{path:'/card/BROKEN.NEF',message:'Invalid file format'}]})}};
 const errors=collectErrors(logged(state));assert.equal(errors.length,2);
 const render=(child:ReturnType<typeof createElement>)=>renderToStaticMarkup(createElement(I18nProvider,{language:'en',children:child}));
 const desk=render(createElement(ImportDesk,{state,act:()=>{},inspect:()=>{},onOrganization:()=>{},onSettings:()=>{}}));
 assert.ok(!desk.includes('unknown-files-prompt'));assert.ok(!desk.includes('Invalid file format'));
 const panel=render(createElement(ActivityPanel,{state,errors,act:()=>{}}));
 assert.ok(panel.includes('unknown-files-prompt'));assert.ok(panel.includes('Invalid file format'));assert.ok(panel.includes('BROKEN.NEF'));
 state.sessionUnknownRules={dat:null};assert.equal(collectErrors(logged(state)).length,1);assert.equal(state.preferences.unknownRules.dat,undefined,'Session choices must not become persistent rules');
 state.preferences.unknownRules.dat=null;assert.equal(collectErrors(logged(state)).length,1);
});

test('metadata disclosure does not repeat parser error messages outside the error panel',async()=>{
 const {MetadataDialog}=await import('../renderer/RootApp');
 const markup=renderToStaticMarkup(createElement(I18nProvider,{language:'en',children:createElement(MetadataDialog,{preview:{path:'/card/broken.NEF',loading:false,metadata:{fields:{'ExifTool:Error':'Invalid media payload'}},fields:{'ExifTool:Error':'Invalid media payload','EXIF:Model':'Camera'}},onClose:()=>{},act:()=>{}})}));
 assert.ok(!markup.includes('Invalid media payload'));assert.ok(markup.includes('EXIF:Model'));
});

test('unknown files are skipped quietly by default and only become errors when the user chose Ask', async () => {
  const {collectErrors, SkippedFilesNotice, SettingsPage}=await import('../renderer/RootApp');
  const inventory=withFigures({files:[
    {path:'/card/PRIVATE/SONY/SONYCARD.IND',relative:'PRIVATE/SONY/SONYCARD.IND',size:10,kind:'Other',included:false,system:{id:'sony-card-index',vendor:'Sony',label:'Card index'}},
    {path:'/card/AVF_INFO/AVIN0001.BNP',relative:'AVF_INFO/AVIN0001.BNP',size:10,kind:'Other',included:false,system:{id:'sony-avf',vendor:'Sony',label:'AVF info'}},
    {path:'/card/NOTE.XYZ',relative:'NOTE.XYZ',size:10,kind:'Other',included:false},
  ],media:0,companions:0,unknown:1,unknownExtensions:{xyz:1},system:2,systemKinds:{'sony-card-index':1,'sony-avf':1},bytes:0,elapsedMs:0}) as Inventory;
  const preferences={...defaultPreferences, language:'en',appearance:'system',textScale:1.25,accent:'coral',automatic:false,parallel:2,destinations:['/backup'],copyMode:'single',template:'{year}/{yyyymm}/{camera}',mediaLayout:'flat',videoTemplate:'',unknownRules:{}} as AppState['preferences'];
  const state:AppState={preferences,sources:[{id:'card',name:'Card',path:'/card',transport:'storage'}],jobs:[],history:[],platform:'darwin',organizeOptions:freshOrganizeOptions(),sourceInventories:{card:inventory}};
  assert.equal(collectErrors(logged(state)).length,0,'Skip is the default and raises no error');
  state.preferences={...preferences,unknownDefault:'other'};assert.equal(collectErrors(logged(state)).length,0);
  state.preferences={...preferences,unknownDefault:'ask'};assert.equal(collectErrors(logged(state)).length,1);
  for(const language of languages){
    const t=createTranslator(language),render=(child:ReturnType<typeof createElement>)=>renderToStaticMarkup(createElement(I18nProvider,{language,children:child}));
    const notice=render(createElement(SkippedFilesNotice,{inventory}));
    assert.ok(notice.includes(t('Skipped {count} camera system files ({names})',{count:2,names:'Sony Card index, Sony AVF info'})));
    assert.ok(notice.includes(t('{count} unknown files skipped',{count:1})));
    assert.ok(notice.includes('.xyz')&&notice.includes('Card index'));
    assert.ok(!notice.includes('unknown-files-prompt'),'The notice is informational, not the error prompt');
    for(const unknownDefault of ['skip','other','ask'] as const){
      const settings=render(createElement(SettingsPage,{state:{...state,preferences:{...preferences,unknownDefault}},act:()=>{},busy:false}));
      assert.ok(settings.includes('data-testid="unknown-default"'));
      for(const label of ['Skip automatically','Copy to Other files folder','Ask me'])assert.ok(settings.includes(t(label)));
      const pressed=settings.match(/data-testid="unknown-default"[\s\S]*?aria-pressed="true"[^>]*>([^<]*)</)?.[1];
      assert.equal(pressed,t({skip:'Skip automatically',other:'Copy to Other files folder',ask:'Ask me'}[unknownDefault]));
    }
  }
  assert.equal(renderToStaticMarkup(createElement(I18nProvider,{language:'en',children:createElement(SkippedFilesNotice,{inventory:{...inventory,files:[],unknown:0,unknownExtensions:{},system:0,systemKinds:{},formats:{},unknownFiles:{copied:0,skipped:0}}})})),'');
});

test('companions of empty primary files are listed with a localized skipped summary', async () => {
  const { SkippedFilesNotice } = await import('../renderer/RootApp');
  const inventory = withFigures({ files: [], media: 0, companions: 0, unknown: 0, unknownExtensions: {}, bytes: 0, elapsedMs: 0,
    skipped: [{ path: '/card/DCIM/100NIKON/DSC_0001.XMP', reason: 'emptyPrimary' }] }) as Inventory;
  const summaries = {
    en: '1 skipped: companion to an empty file',
    'zh-Hans': '已跳过 1 个：空文件的伴随文件',
    'zh-Hant': '已略過 1 個：空檔案的隨附檔案',
    ja: '1 件をスキップ：空のファイルの関連ファイル',
  } as const;
  for (const language of languages) {
    const markup = renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(SkippedFilesNotice, { inventory }) }));
    assert.ok(markup.includes(summaries[language]), `${language}: localized empty-primary summary`);
    assert.ok(markup.includes('DSC_0001.XMP'), `${language}: companion filename`);
    if (language !== 'en') assert.ok(!markup.includes(summaries.en), `${language}: no English fallback`);
  }
});

test('drive details list camera and lens names from EXIF without counts in every language', async () => {
  const { SourceCameraInformation } = await import('../renderer/RootApp');
  const info = { status: 'complete', hints: [], checked: 4, total: 4, unknown: 0,
    models: [{ name: 'Nikon Z6III', files: 3, bytes: 90_000_000 }, { name: 'Sony ILCE-7M4', files: 1, bytes: 30_000_000 }],
    lenses: [{ name: 'NIKKOR Z 24-70mm f/4 S', files: 2, bytes: 60_000_000 }, { name: 'FE 35mm F1.8', files: 1, bytes: 30_000_000 }], noLens: 1 } satisfies SourceCameraInfo;
  for (const language of languages) {
    const t = createTranslator(language);
    const markup = renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(SourceCameraInformation, { sourceId: 'card', info }) }));
    assert.ok(markup.includes('<li>Nikon Z6III</li>') && markup.includes('<li>Sony ILCE-7M4</li>'));
    assert.ok(markup.includes('NIKKOR Z 24-70mm f/4 S') && markup.includes('FE 35mm F1.8'));
    assert.ok(!markup.includes('90 MB') && !markup.includes('60 MB') && !markup.includes('source-camera-counts'), `${language}: no counts or sizes`);
  }
  const empty = renderToStaticMarkup(createElement(I18nProvider, { ...defaultPreferences, language:'en', children: createElement(SourceCameraInformation, { sourceId: 'card', info: { ...info, lenses: [], noLens: 0 } as typeof info }) }));
  assert.ok(empty.includes('No lens information in checked files.'));
});

test('source scans show listing progress, then determinate camera-metadata progress, in every language', async () => {
  const { ScanProgress } = await import('../renderer/RootApp');
  for (const language of languages) {
    const t = createTranslator(language), render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, { language, children: child }));
    const listing = render(createElement(ScanProgress, { sourceName: 'Card', listing: { files: 1200, bytes: 3_000_000_000 } }));
    assert.ok(listing.includes(t('Listing files…')) && listing.includes('progress-discovering'), `${language}: listing is indeterminate`);
    assert.ok(listing.includes(t('{count} files found · {size}', { count: (1200).toLocaleString(language), size: formatBytes(3_000_000_000, language) })));
    const reading = render(createElement(ScanProgress, { sourceName: 'Card', cameraInfo: { status: 'reading', hints: [], models: [], checked: 30, total: 120, unknown: 0 } }));
    assert.ok(reading.includes(t('Reading camera metadata: {checked}/{total}', { checked: 30, total: 120 })));
    assert.ok(reading.includes('aria-valuenow="25"') && !reading.includes('progress-discovering'), `${language}: metadata phase is determinate`);
  }
});

test('new drives prompt for a choice, unselected drives are excluded on their cards, and remembered drives can be forgotten', async () => {
  const { NewDrivePrompt, ImportDesk, TitlebarControls, RememberedDrives } = await import('../renderer/RootApp');
  const preferences = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/backup'], copyMode: 'single', template: '{year}/{yyyymm}/{camera}', mediaLayout:'flat',videoTemplate:'', unknownRules: {},
    rememberedDevices: { 'uuid-card': { name: 'NIKON Z6III', lastSelected: '2026-10-20T08:00:00.000Z' } } };
  const sources = [
    { id: 'card', name: 'NIKON Z6III', path: '/Volumes/NIKON', transport: 'storage', camera: true, total: 128_000_000_000, selected: true },
    { id: 'usb', name: 'Work stick', path: '/Volumes/WORK', transport: 'storage', camera: false, total: 64_000_000_000, selected: false },
  ];
  const state = { preferences, sources, jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions(), newDevices: ['usb'] } as unknown as AppState;
  const actions: unknown[] = [];
  const act = (action: unknown) => { actions.push(action); };
  const html = (text: string) => text.replaceAll("'", '&#x27;');
  for (const language of languages) {
    const t = createTranslator(language), render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, { language, children: child }));
    const prompt = render(createElement(NewDrivePrompt, { state, act }));
    assert.ok(prompt.includes('data-testid="new-drive-prompt"') && prompt.includes(html(t('Import from {name}?', { name: 'Work stick' }))) && !prompt.includes('NIKON Z6III'), `${language}: only unanswered new drives`);
    assert.ok(prompt.includes(t('No camera folders (DCIM) found.')));
    assert.ok(prompt.includes(t('Import from this drive')) && prompt.includes(html(t("Don't import"))));
    const desk = render(createElement(ImportDesk, { state, act, inspect: () => {}, onOrganization: () => {}, onSettings: () => {} }));
    const usbCard = desk.match(/<article data-source-id="usb"[\s\S]*?<\/article>/)?.[0] ?? '';
    const cardCard = desk.match(/<article data-source-id="card"[\s\S]*?<\/article>/)?.[0] ?? '';
    assert.ok(usbCard.includes('source-unselected') && usbCard.includes(html(t("Not selected · won't be imported"))), `${language}: excluded card is marked`);
    assert.ok(/<input[^>]*data-testid="source-select"/.test(usbCard) && !/<input[^>]*data-testid="source-select"[^>]*checked/.test(usbCard), `${language}: unselected drive has an unchecked box`);
    assert.ok(/<input[^>]*data-testid="source-select"[^>]*checked/.test(cardCard) && cardCard.includes('source-included'), `${language}: selected drive is marked`);
    assert.ok(/<button[^>]*disabled[^>]*>(?:(?!<\/button>)[\s\S])*?<\/svg>[^<]*<\/button>/.test(usbCard) && (usbCard.match(/<button[^>]*disabled/g) ?? []).length >= 3, `${language}: scan, review and import are disabled`);
    const controls = render(createElement(TitlebarControls, { state, act, errorCount: 0, onErrors: () => {} }));
    assert.ok(controls.includes(t('Start all selected ({count})', { count: 1 })), `${language}: Start counts only selected drives`);
    const settings = render(createElement(RememberedDrives, { preferences: state.preferences, act }));
    assert.ok(settings.includes('data-testid="remembered-devices"') && settings.includes('NIKON Z6III') && settings.includes(t('Forget')));
  }
  const empty = renderToStaticMarkup(createElement(I18nProvider, { ...defaultPreferences, language:'en', children: createElement(RememberedDrives, { preferences: { ...state.preferences, rememberedDevices: {} } as AppState['preferences'], act }) }));
  assert.ok(empty.includes('No remembered drives.'));
});

test('the import overview shows total progress and sizes keep their decimals', async () => {
  const { ImportDashboard } = await import('../renderer/RootApp');
  assert.equal(formatBytes(1_000_000_000_000, 'en'), '1.00 TB');
  assert.equal(formatBytes(994_700_000_000, 'en'), '994.7 GB');
  assert.equal(formatBytes(2_000_000_000, 'ja'), '2.0 GB');
  const source = { id: 'card', name: 'Card', path: '/card', transport: 'storage' as const };
  const state: AppState = { preferences: { ...defaultPreferences, language: 'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/backup'], copyMode: 'single', template: '{year}/{yyyymm}/{camera}', mediaLayout:'flat',videoTemplate:'', unknownRules: {} }, sources: [source],
    jobs: [{ id: 'job', source, phase: 'copying', errors: [], backup: false, fraction: .375, progress: { phase: 'copying', completed: 10, total: 40, bytes: 1_250_000_000, totalBytes: 5_000_000_000, speed: 100_000_000, file: 'a.NEF' } },
      { id: 'other', source: { ...source, id: 'other', name: 'Other', path: '/other' }, phase: 'copying', errors: [], backup: false, progress: { phase: 'copying', completed: 20, total: 40, bytes: 2_500_000_000, totalBytes: 5_000_000_000, speed: 100_000_000, file: 'b.NEF' } }], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() };
  for (const language of languages) {
    const t = createTranslator(language);
    const markup = renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(ImportDashboard, { state, act: () => {} }) }));
    assert.ok(markup.includes('data-testid="total-progress"') && markup.includes(t('Total progress')) && markup.includes('37%'), `${language}: total progress`);
    // Two sources: each at its own copy counter (25% and 50% of their bytes), weighted by size.
    assert.ok(markup.includes(t('of {size} planned', { size: formatBytes(10_000_000_000, language) })) && markup.includes('aria-valuenow="38"'));
  }
});

test('drives pause and continue individually, Start becomes Pause while importing, and ignored drives can be restored', async () => {
  const { ImportDesk, TitlebarControls, RememberedDrives, IgnoredDrives } = await import('../renderer/RootApp');
  const card = { id: 'card', name: 'Card', path: '/Volumes/CARD', transport: 'storage' as const, selected: true };
  const usb = { id: 'usb', name: 'Work stick', path: '/Volumes/WORK', transport: 'storage' as const, selected: false };
  const base: AppState = { preferences: { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/backup'], copyMode: 'single', template: '{year}/{yyyymm}/{camera}', mediaLayout:'flat',videoTemplate:'', unknownRules: {},
    ignoredDevices: { usb: { name: 'Work stick', ignoredAt: '2026-10-21T08:00:00.000Z' } }, rememberedDevices: { card: { name: 'Card', lastSelected: '2026-10-21T08:00:00.000Z' } } }, sources: [card, usb], jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() };
  const running: AppState = { ...base, jobs: [{ id: 'j', source: card, phase: 'copying', errors: [], backup: false }] };
  const paused: AppState = { ...base, jobs: [{ id: 'j', source: card, phase: 'stopped', paused: true, errors: [], backup: false }] };
  for (const language of languages) {
    const t = createTranslator(language), render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, { language, children: child }));
    const desk = (state: AppState) => render(createElement(ImportDesk, { state, act: () => {}, inspect: () => {}, onOrganization: () => {}, onSettings: () => {} })).match(/<article data-source-id="card"[\s\S]*?<\/article>/)?.[0] ?? '';
    assert.ok(desk(running).includes(t('Pause {name}', { name: 'Card' })), `${language}: running drive offers Pause`);
    assert.ok(desk(paused).includes(t('Paused')) && desk(paused).includes(t('Continue')), `${language}: paused drive offers Continue`);
    const controls = render(createElement(TitlebarControls, { state: running, act: () => {}, errorCount: 0, onErrors: () => {} }));
    assert.ok(controls.includes(t('Pause')) && !controls.includes(t('Start imports')), `${language}: Start becomes Pause`);
    const drives = render(createElement(Fragment, null, createElement(RememberedDrives, { preferences: base.preferences, act: () => {} }), createElement(IgnoredDrives, { preferences: base.preferences, act: () => {} })));
    assert.ok(drives.includes('data-testid="ignored-devices"') && drives.includes(t('Stop ignoring')) && drives.includes('data-testid="remembered-devices"'));
  }
});

test('completed organizations explain retained originals and confirm before releasing them', async () => {
  const { RetainedOriginals } = await import('../renderer/RootApp');
  const { ReleaseConfirm } = await import('../renderer/ui');
  type Recovery = NonNullable<AppState['organizationRecovery']>[number];
  const job: Recovery = { id: 'o1', root: '/backup/photobackup', status: 'complete', files: 2592, completed: 2592, retainedFiles: 2592, retainedBytes: 49_000_000_000, finalizable: true, undoable: true };
  for (const language of languages) {
    const t = createTranslator(language), render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, { language, children: child }));
    const html = (text: string) => text.replaceAll("'", '&#x27;');
    const size = formatBytes(49_000_000_000, language);
    const card = render(createElement(RetainedOriginals, { job, act: () => {}, busy: false }));
    assert.ok(card.includes('data-testid="organization-retained"') && card.includes(t('{count} originals ({size}) kept for undo.', { count: (2592).toLocaleString(language), size })), `${language}: retained explanation`);
    assert.ok(card.includes(t('Undo organization')) && card.includes(t('Release {size}', { size })));
    const confirm = render(createElement(ReleaseConfirm, { size, root: job.root, onCancel: () => {}, onConfirm: () => {} }));
    assert.ok(confirm.includes('data-testid="release-confirm"') && confirm.includes(html(t("This deletes the kept originals. Undo won't be possible."))) && confirm.includes(t('Cancel')));
  }
  const renamed = renderToStaticMarkup(createElement(I18nProvider, { ...defaultPreferences, language:'en', children: createElement(RetainedOriginals, { job: { ...job, retainedFiles: 0, retainedBytes: 0, finalizable: false }, act: () => {}, busy: false }) }));
  assert.ok(renamed.includes('Undo organization') && !renamed.includes('Release') && !renamed.includes('kept for undo'), 'Same-volume renames keep nothing but can be undone');
  const none = renderToStaticMarkup(createElement(I18nProvider, { ...defaultPreferences, language:'en', children: createElement(RetainedOriginals, { job: { ...job, retainedFiles: 0, undoable: false }, act: () => {}, busy: false }) }));
  assert.ok(none.includes('Delete recovery files') && !none.includes('Undo organization') && !none.includes('Release'), 'Nothing kept and nothing to undo leaves only Delete recovery files');
  const pendingNone = renderToStaticMarkup(createElement(I18nProvider, { ...defaultPreferences, language:'en', children: createElement(RetainedOriginals, { job: { ...job, status: 'pending', retainedFiles: 0, undoable: false }, act: () => {}, busy: false }) }));
  assert.equal(pendingNone, '', 'An unfinished organization with nothing kept and nothing to undo shows no card');
  const interrupted = renderToStaticMarkup(createElement(I18nProvider, { ...defaultPreferences, language:'en', children: createElement(RetainedOriginals, { job: { ...job, status: 'pending', completed: 900, retainedFiles: 0, finalizable: false }, act: () => {}, busy: false }) }));
  assert.ok(interrupted.includes('Undo organization'), 'A partly moved or interrupted undo can always be finished');
  const noUndo = renderToStaticMarkup(createElement(I18nProvider, { ...defaultPreferences, language:'en', children: createElement(RetainedOriginals, { job: { ...job, undoable: false }, act: () => {}, busy: false }) }));
  assert.ok(!noUndo.includes('Undo organization'));
});

test('copy verification is a Settings toggle that defaults on, with a dashboard notice when off', async () => {
  const { SettingsPage, ImportDashboard } = await import('../renderer/RootApp');
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/backup'], copyMode: 'single', template: '{year}/{yyyymm}/{camera}', mediaLayout:'flat',videoTemplate:'', unknownRules: {} };
  const state: AppState = { preferences, sources: [], jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() };
  for (const language of languages) {
    const t = createTranslator(language), render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, { language, children: child }));
    const toggle = (markup: string) => markup.split('<label class="switch-row').slice(1).map(chunk => chunk.slice(0, chunk.indexOf('</label>'))).find(row => row.includes(t('Verify each copy after copying'))) ?? '';
    const on = render(createElement(SettingsPage, { state, act: () => {}, busy: false }));
    assert.ok(on.includes(t('Verify each copy after copying')) && /checked=""/.test(toggle(on)), `${language}: defaults on`);
    const offState = { ...state, preferences: { ...preferences, verifyCopies: false } };
    assert.ok(!/checked=""/.test(toggle(render(createElement(SettingsPage, { state: offState, act: () => {}, busy: false })))), `${language}: can be off`);
    assert.ok(render(createElement(ImportDashboard, { state: offState, act: () => {} })).includes(t('Verification after copy is off')));
    assert.ok(!render(createElement(ImportDashboard, { state, act: () => {} })).includes('verification-off'));
  }
});

test('the per-drive file counter names its phase', async () => {
  const { ImportDesk } = await import('../renderer/RootApp');
  const source = { id: 'card', name: 'Card', path: '/card', transport: 'storage' as const, selected: true };
  const job = (phase: 'copying' | 'verifying', completed: number, failed = 0) => ({ id: 'j', source, phase, errors: [], backup: false, progress: { phase, completed, total: 40, bytes: 1, totalBytes: 2, speed: 1, file: 'a', failed } });
  for (const language of languages) {
    const t = createTranslator(language);
    const render = (phase: 'copying' | 'verifying', completed: number, failed = 0) => renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(ImportDesk, { state: { preferences: { ...defaultPreferences, language, appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/b'], copyMode: 'single', template: '{year}', mediaLayout:'flat',videoTemplate:'', unknownRules: {} }, sources: [source], jobs: [job(phase, completed, failed)], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() }, act: () => {}, inspect: () => {}, onOrganization: () => {}, onSettings: () => {} }) }));
    assert.ok(render('copying', 12).includes(t('{completed} of {total} files copied', { completed: 12, total: 40 })), `${language}: copying`);
    assert.ok(render('verifying', 5).includes(t('{completed} of {total} files verified', { completed: 5, total: 40 })), `${language}: verifying`);
    assert.ok(!render('copying', 12).includes('progress-failed'), `${language}: no failed note without failures`);
    assert.ok(render('verifying', 30, 2).includes(t('{count} failed', { count: 2 })), `${language}: failures are shown`);
  }
});

test('every card shows Scanning, Copying and Verifying with a checkmark after each finished step', async () => {
  const { sourceStepStates, SourceSteps } = await import('../renderer/RootApp');
  const source = { id: 'card', name: 'Card', path: '/card', transport: 'storage' as const };
  const job = (phase: Job['phase'], progressPhase?: 'copying' | 'verifying', paused = false): Job => ({ id: 'j', source, phase, paused, errors: [], backup: false, ...(progressPhase ? { progress: { phase: progressPhase, completed: 1, total: 2, bytes: 1, totalBytes: 2, speed: 1, file: 'a' } } : {}) });
  const inventory = { files: [], media: 0, companions: 0, unknown: 0, bytes: 0, unknownExtensions: {}, elapsedMs: 0 } as unknown as Inventory;
  assert.deepEqual(sourceStepStates(undefined, undefined, false, false), ['pending', 'pending', 'pending']);
  assert.deepEqual(sourceStepStates(undefined, undefined, true, false), ['active', 'pending', 'pending']);
  assert.deepEqual(sourceStepStates(undefined, inventory, false, false), ['done', 'pending', 'pending']);
  assert.deepEqual(sourceStepStates(job('discovering'), undefined, false, false), ['active', 'pending', 'pending']);
  assert.deepEqual(sourceStepStates(job('copying', 'copying'), inventory, false, false), ['done', 'active', 'pending']);
  assert.deepEqual(sourceStepStates(job('verifying', 'verifying'), inventory, false, false), ['done', 'done', 'active']);
  assert.deepEqual(sourceStepStates(job('complete', 'verifying'), inventory, false, false), ['done', 'done', 'done']);
  assert.deepEqual(sourceStepStates(job('stopped', 'copying', true), inventory, false, false), ['done', 'paused', 'pending']);
  assert.deepEqual(sourceStepStates(job('error', 'verifying'), inventory, false, false), ['done', 'done', 'error']);
  assert.deepEqual(sourceStepStates(job('complete', 'copying'), inventory, false, true), ['done', 'done', 'skipped'], 'Verification turned off is shown as skipped');
  for (const language of languages) {
    const t = createTranslator(language);
    const markup = renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(SourceSteps, { job: job('verifying', 'verifying'), inventory, scanning: false, verifyOff: false }) }));
    for (const label of ['Scanning', 'Copying', 'Verifying']) assert.ok(markup.includes(t(label)), `${language}: ${label}`);
    assert.equal((markup.match(/data-state="done"/g) ?? []).length, 2);
    assert.equal((markup.match(/lucide-check\b/g) ?? []).length, 2, `${language}: a checkmark after each finished step`);
    assert.ok(markup.includes('aria-current="step"'));
  }
});

test('a card with nothing new finishes as Already imported, and a backup inside the source is noted', async () => {
  const { ImportDesk } = await import('../renderer/RootApp');
  const source = { id: 'a006', name: 'A006', path: '/Volumes/A006', transport: 'storage' as const, selected: true };
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/Volumes/A006/photobackup'], copyMode: 'single', template: '{year}', mediaLayout:'flat',videoTemplate:'', unknownRules: {} };
  const job: Job = { id: 'j', source, phase: 'complete', alreadyImported: true, detail: message('job.alreadyImported', { count: 12 }), errors: [], backup: false, progress: { phase: 'verifying', completed: 12, total: 12, bytes: 0, totalBytes: 0, speed: 0, file: '' } };
  for (const language of languages) {
    const t = createTranslator(language);
    const markup = renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(ImportDesk, { state: { preferences: { ...preferences, language }, sources: [source], jobs: [job], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() }, act: () => {}, inspect: () => {}, onOrganization: () => {}, onSettings: () => {} }) }));
    assert.ok(markup.includes(t('Already imported')) && markup.includes('data-testid="already-imported"') && markup.includes('aria-valuenow="100"'), `${language}: calm completed state`);
    assert.ok(markup.includes(t('All {count} files are in the backup and verified', { count: 12 })));
    // Taken by quick match, never read in full: its counts show instead, and nothing calls it verified.
    const quick: Job = { ...job, importResult: { copied: 0, skipped: 12, quick: 5, planned: 12, errors: 0 }, detail: joined(message('job.alreadyFound', { count: 12 }), message('job.quickMatched', { count: 5 })) };
    const matched = renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(ImportDesk, { state: { preferences: { ...preferences, language }, sources: [source], jobs: [quick], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() }, act: () => {}, inspect: () => {}, onOrganization: () => {}, onSettings: () => {} }) }));
    assert.ok(matched.includes(t('Complete')) && matched.includes('aria-valuenow="100"') && matched.includes(t('{copied} copied · {skipped} already in the backup', { copied: 0, skipped: 12 })), `${language}: finished, with its counts`);
    assert.ok(matched.includes(t('{count} not read in full', { count: 5 })), `${language}: quick matches named`);
    assert.ok(matched.includes(formatMessage(message('job.quickMatched', { count: 5 }), language)), `${language}: the details say how they were matched`);
    for (const claim of [t('All {count} files are in the backup and verified', { count: 12 }), `>${t('Verified')}<`, formatMessage(message('job.alreadyImported', { count: 12 }), language)]) assert.ok(!matched.includes(claim), `${language}: ${claim}`);
    assert.ok(markup.includes(t("The backup folder {folder} isn't scanned as a source", { folder: 'photobackup' }).replaceAll("'", '&#x27;')), `${language}: backup exclusion note`);
  }
  const other = renderToStaticMarkup(createElement(I18nProvider, { ...defaultPreferences, language:'en', children: createElement(ImportDesk, { state: { preferences: { ...preferences, destinations: ['/Volumes/A0060/photobackup'] }, sources: [source], jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() }, act: () => {}, inspect: () => {}, onOrganization: () => {}, onSettings: () => {} }) }));
  assert.ok(!other.includes('backup-excluded'), 'A sibling path with the same prefix is not inside the source');
});

test('one drive can be continued or started while another drive is importing; an open review still blocks it', async () => {
  const { ImportDesk } = await import('../renderer/RootApp');
  const busy = { id: 'busy', name: 'Busy', path: '/Volumes/BUSY', transport: 'storage' as const, selected: true };
  const paused = { id: 'paused', name: 'Paused', path: '/Volumes/PAUSED', transport: 'storage' as const, selected: true };
  const idle = { id: 'idle', name: 'Idle', path: '/Volumes/IDLE', transport: 'storage' as const, selected: true };
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/backup'], copyMode: 'single', template: '{year}', mediaLayout:'flat',videoTemplate:'', unknownRules: {} };
  const jobs: Job[] = [
    { id: 'b', source: busy, phase: 'copying', errors: [], backup: false, progress: { phase: 'copying', completed: 1, total: 9, bytes: 1, totalBytes: 9, speed: 1, file: 'a' } },
    { id: 'p', source: paused, phase: 'stopped', paused: true, errors: [], backup: false },
  ];
  const card = (markup: string, id: string) => markup.match(new RegExp(`<article data-source-id="${id}"[\\s\\S]*?</article>`))?.[0] ?? '';
  const startButton = (html: string, label: string) => html.match(new RegExp(`<button[^>]*>(?:(?!</button>)[\\s\\S])*?${label}</button>`))?.[0] ?? '';
  const render = (state: AppState) => renderToStaticMarkup(createElement(I18nProvider, { ...defaultPreferences, language:'en', children: createElement(ImportDesk, { state, act: () => {}, inspect: () => {}, onOrganization: () => {}, onSettings: () => {} }) }));
  const running = render({ preferences, sources: [busy, paused, idle], jobs, history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() });
  assert.ok(startButton(card(running, 'paused'), 'Continue') && !/disabled/.test(startButton(card(running, 'paused'), 'Continue')), 'Continue stays available while another drive imports');
  assert.ok(startButton(card(running, 'idle'), 'Import') && !/disabled/.test(startButton(card(running, 'idle'), 'Import')), 'Import stays available while another drive imports');
  const reviewing = render({ preferences, sources: [busy, paused, idle], jobs, history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions(), busyReview: true });
  assert.ok(/disabled/.test(startButton(card(reviewing, 'idle'), 'Import')), 'An open review still blocks starting');
});

test('any folder can be organized in place from the Organization page', async () => {
  const { Organization } = await import('../renderer/RootApp');
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/backup'], copyMode: 'single', template: '{year}', mediaLayout:'flat',videoTemplate:'', unknownRules: {} };
  for (const language of languages) {
    const t = createTranslator(language), html = (text: string) => text.replaceAll("'", '&#x27;');
    const idle = renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(Organization, { state: { preferences, sources: [], jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() }, act: () => {}, busy: false }) }));
    const card = idle.match(/data-testid="organize-folder"[\s\S]*?<\/section>/)?.[0] ?? '';
    assert.ok(card.includes(t('Organize a folder')) && card.includes(html(t("Sorts a folder's files into your folder structure, inside that folder."))), `${language}: card text`);
    assert.ok(/<button[^>]*>(?:(?!<\/button>)[\s\S])*?Choose folder|<button(?![^>]*disabled)[^>]*>/.test(card) && !/<button[^>]*disabled/.test(card), `${language}: enabled when idle`);
    const busy = renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(Organization, { state: gated({ preferences, sources: [], jobs: [{ id: 'o', source: { id: 'l', name: 'Library organization', path: '/backup', transport: 'folder' }, phase: 'copying', organization: true, errors: [], backup: false }], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() }), act: () => {}, busy: true }) }));
    assert.ok(/<button[^>]*disabled/.test(busy.match(/data-testid="organize-folder"[\s\S]*?<\/section>/)?.[0] ?? ''), `${language}: disabled while another organization runs`);
  }
});

test('sidebar drives show capacity, free space and a 1·2·3 status; destinations show a green or red dot', async () => {
  const { SidebarSources, SidebarDestinations } = await import('../renderer/RootApp');
  const GB = 1e9;
  const card = { id: 'card', name: 'Card', path: '/Volumes/CARD', transport: 'storage' as const, selected: true, total: 128 * GB, free: 40 * GB };
  const usb = { id: 'usb', name: 'USB camera', path: '', transport: 'camera' as const, selected: true };
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/Volumes/BACKUP', '/Volumes/SECOND'], copyMode: 'mirror', template: '{year}', mediaLayout:'flat',videoTemplate:'', unknownRules: {} };
  const state: AppState = { preferences, sources: [card, usb], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions(),
    jobs: [{ id: 'j', source: card, phase: 'copying', errors: [], backup: false, progress: { phase: 'copying', completed: 1, total: 4, bytes: 1, totalBytes: 4, speed: 1, file: 'a' } }],
    destinationStatus: [{ path: '/Volumes/BACKUP', available: true, total: 2000 * GB, free: 812.4 * GB }, { path: '/Volumes/SECOND', available: false }] };
  for (const language of languages) {
    const t = createTranslator(language), render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, { language, children: child }));
    const sources = render(createElement(SidebarSources, { state, onOpen: () => {} }));
    assert.ok(sources.includes(t('{free} free of {total}', { free: formatBytes(40 * GB, language), total: formatBytes(128 * GB, language) })), `${language}: free of total`);
    assert.ok(sources.includes('aria-valuenow="69"'), `${language}: capacity meter`);
    assert.ok(sources.includes(t('Capacity unavailable over USB')), `${language}: camera without capacity`);
    const cardSteps = sources.match(/<li[^>]*data-testid="sidebar-source"[\s\S]*?<\/li>/)?.[0] ?? '';
    assert.deepEqual([...cardSteps.matchAll(/<i data-state="(\w+)"/g)].map(match => match[1]), ['done', 'active', 'pending'], `${language}: 1·2·3 status`);
    assert.ok(cardSteps.includes(t('In progress')), `${language}: localized status label`);
    const destinations = render(createElement(SidebarDestinations, { state }));
    assert.ok(destinations.includes('status-dot is-online') && destinations.includes('status-dot is-offline'), `${language}: green and red dots`);
    assert.ok(destinations.includes(t('{free} free of {total}', { free: formatBytes(812.4 * GB, language), total: formatBytes(2000 * GB, language) })) && destinations.includes(t('Drive offline')));
  }
});

test('organizing removes emptied source folders by default, and a run can turn it off', async () => {
  const { Organization } = await import('../renderer/RootApp');
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/Volumes/A006/photobackup'], copyMode: 'single', template: '{year}', mediaLayout:'flat',videoTemplate:'', unknownRules: {} };
  const toggle = (markup: string, id = 'remove-empty-folders') => markup.match(new RegExp(`data-testid="${id}"[\\s\\S]*?</label>`))?.[0] ?? '';
  for (const language of languages) {
    const t = createTranslator(language), render = (organizeOptions?: AppState['organizeOptions']) => renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(Organization, { state: { preferences, sources: [], jobs: [], history: [], platform: 'darwin', organizeOptions: organizeOptions ?? freshOrganizeOptions() }, act: () => {}, busy: false }) }));
    assert.ok(toggle(render()).includes(t('Remove emptied source folders')) && /checked=""/.test(toggle(render())), `${language}: on by default`);
    assert.ok(/checked=""/.test(toggle(render(), 'release-duplicates')), `${language}: releasing duplicates is on by default`);
    assert.ok(!/checked=""/.test(toggle(render({ removeEmptyFolders: false, releaseDuplicates: true }))), `${language}: this run can turn it off`);
    assert.ok(render().includes(t('Organize: move, source removed')), `${language}: mode label`);
  }
});

test('while an organize review is building or open, the switches show the options that review will run with', async () => {
  const { Organization } = await import('../renderer/RootApp');
  const preferences: AppState['preferences'] = { ...defaultPreferences, language: 'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/Volumes/A006/photobackup'], copyMode: 'single', template: '{year}', mediaLayout:'flat',videoTemplate:'', unknownRules: {} };
  const toggle = (markup: string, id: string) => markup.match(new RegExp(`data-testid="${id}"[\\s\\S]*?</label>`))?.[0] ?? '';
  const off = { removeEmptyFolders: false, releaseDuplicates: false };
  const review: NonNullable<AppState['review']> = { id: 'r', kind: 'reorganize', source: { id: 'library:/Volumes/A006', path: '/Volumes/A006', name: 'Existing library', transport: 'folder' }, plans: [], backup: false, options: off };
  const render = (state: Partial<AppState>) => renderToStaticMarkup(createElement(I18nProvider, { language: 'en', children: createElement(Organization, { state: { preferences, sources: [], jobs: [], history: [], platform: 'darwin', organizeOptions: { removeEmptyFolders: true, releaseDuplicates: true }, ...state }, act: () => {}, busy: true }) }));
  const open = render({ review });
  assert.ok(!/checked=""/.test(toggle(open, 'remove-empty-folders')) && !/checked=""/.test(toggle(open, 'release-duplicates')), 'an open review shows its own options, not fresh defaults');
  const imports = render({ review: { ...review, kind: 'import', options: undefined } });
  assert.ok(/checked=""/.test(toggle(imports, 'remove-empty-folders')), 'an import review leaves the switches alone');
});

test('main.ts keeps the chosen organize options until the run that uses them ends, so the card never shows defaults mid-run', async () => {
  const source = readFileSync(new URL('../main.ts', import.meta.url), 'utf8');
  const take = source.slice(source.indexOf('function takeOrganizeOptions'), source.indexOf('\n', source.indexOf('function takeOrganizeOptions')));
  assert.ok(take && !take.includes('state.organizeOptions=freshOrganizeOptions()'), 'starting a review or a run no longer resets the switches');
  const finish = source.slice(source.indexOf('function finishJob'), source.indexOf('\nfunction pump'));
  assert.match(finish, /if\(job\.organization&&organizationRuns\.has\(job\.id\)&&job\.phase!=='queued'&&!reviewed&&!state\.busyReview\)state\.organizeOptions=freshOrganizeOptions\(state\.preferences\);/, 'the run ending puts them back to the Settings defaults, unless it was parked for a review');
  const queue = source.slice(source.indexOf('function queueOrganization'), source.indexOf('\n}', source.indexOf('function queueOrganization')));
  assert.match(queue, /if\(request\.options\)state\.organizeOptions=\{\.\.\.request\.options\};/, 'a queued run (Retry, Continue too) shows its own options');
  const apply = source.slice(source.indexOf('async function applyReview'), source.indexOf('\n}', source.indexOf('async function applyReview')));
  assert.match(apply, /if\(organization\)\{organizationRuns\.set\(job\.id,organization\);state\.organizeOptions=\{\.\.\.prepared\.options\};\}/, 'an applied organize review shows the options it runs with');
});

test('scans show a percentage of used space, organizations show n of x with %, and unanswered new drives are marked', async () => {
  const { ScanProgress, ImportDesk } = await import('../renderer/RootApp');
  const { OrganizationProgress } = await import('../renderer/progress');
  const source = { id: 'stick', name: 'Work stick', path: '/Volumes/WORK', transport: 'storage' as const, selected: false, total: 100e9, free: 60e9 };
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/b'], copyMode: 'single', template: '{year}', mediaLayout:'flat',videoTemplate:'', unknownRules: {} };
  const org = (progress?: Job['progress']): Job => ({ id: 'o', source: { id: 'library:/b', name: 'Library organization', path: '/b', transport: 'folder' }, organization: true, phase: 'copying', errors: [], backup: false, ...(progress ? { progress } : {}) });
  for (const language of languages) {
    const t = createTranslator(language), render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, { language, children: child }));
    const scan = render(createElement(ScanProgress, { sourceName: 'Card', listing: { files: 500, bytes: 10e9, share: .25 } }));
    assert.ok(scan.includes('25%') && scan.includes('aria-valuenow="25"'), `${language}: listing % of used space`);
    const planning = render(createElement(OrganizationProgress, { job: org() }));
    assert.ok(planning.includes(t('Starting…')), `${language}: planning label`);
    const moving = render(createElement(OrganizationProgress, { job: { ...org({ phase: 'copying', completed: 30, total: 120, bytes: 1, totalBytes: 4, speed: 0, file: '' }), fraction: .25 } }));
    assert.ok(moving.includes(t('{completed} of {total} files organized', { completed: 30, total: 120 })) && moving.includes('25%'), `${language}: n of x and %`);
    const desk = render(createElement(ImportDesk, { state: { preferences: { ...preferences, language }, sources: [source], jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions(), newDevices: ['stick'] }, act: () => {}, needsChoice: ['stick'], inspect: () => {}, onOrganization: () => {}, onSettings: () => {} }));
    assert.ok(desk.includes('source-needs-choice') && desk.includes('data-testid="needs-choice"') && desk.includes(t('Choose whether to import this drive.')), `${language}: red card after dismissing`);
  }
});

test('errors are explained in plain language, grouped by drive, and keep the technical details', async () => {
  const { explainError, collectErrors, ActivityPanel } = await import('../renderer/RootApp');
  assert.equal(explainError(toMessage(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }))).title, 'Not enough space on the destination.');
  assert.equal(explainError(message('error.sourceChanged', { path: '/card/A.NEF' })).title, 'Files on the drive changed during the import.');
  assert.equal(explainError(text('Something odd happened. More text.')).title, 'Something odd happened.');
  const card = { id: 'card', name: 'Card one', path: '/card', transport: 'storage' as const };
  const state: AppState = { preferences: { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/b'], copyMode: 'single', template: '{year}', mediaLayout:'flat',videoTemplate:'', unknownRules: {} }, sources: [card], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions(),
    jobs: [{ id: 'j', source: card, phase: 'error', errors: [toMessage(Object.assign(new Error('EIO: i/o error, read /card/DSC_1.NEF'), { code: 'EIO' })), toMessage(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }))], backup: false }] };
  const errors = collectErrors(logged(state));
  assert.ok(errors.every(error => error.kind === 'source' && error.sourceId === 'card'));
  for (const language of languages) {
    const t = createTranslator(language);
    const panel = renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(ActivityPanel, { state, errors, act: () => {}, onOpenSource: () => {} }) }));
    assert.ok(panel.includes(t('The drive reported a read or write error.')) && panel.includes(t('Free up space or choose another destination.')), `${language}: plain explanations`);
    assert.ok(panel.includes(t('{count} issues', { count: 2 })) && panel.includes(t('Show drive')), `${language}: grouped with a jump to the drive`);
    assert.ok(panel.includes('EIO: i/o error, read /card/DSC_1.NEF') && panel.includes(t('Copy all details')), `${language}: technical details kept`);
  }
});

test('the backup folder can be organized by button, shows misplaced files, and the check is a button, not a setting', async () => {
  const { Organization, ImportDesk } = await import('../renderer/RootApp');
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/Volumes/A006/photobackup'], copyMode: 'single', template: '{year}', mediaLayout:'flat',videoTemplate:'', unknownRules: {} };
  const misplaced = { '/Volumes/A006/photobackup': { count: 1234, bytes: 5.6e9, checkedAt: '2026-10-21T10:00:00Z' } };
  const card = (markup: string) => markup.match(/data-testid="backup-check"[\s\S]*?<\/section>/)?.[0] ?? '';
  for (const language of languages) {
    const t = createTranslator(language), render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, { language, children: child }));
    const actions: unknown[] = [];
    const page = (state: Partial<AppState>, busy = false) => card(render(createElement(Organization, { state: { preferences, sources: [], jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions(), ...state }, act: action => actions.push(action), busy })));
    const clean = page({ misplacedFiles: { '/Volumes/A006/photobackup': { count: 0, bytes: 0, checkedAt: '2026-10-21T10:00:00Z' } } });
    assert.ok(!/button-primary/.test(clean), `${language}: nothing is emphasized when in order`);
    assert.ok(clean.includes(t('Backup folder is in order.')), `${language}: in order`);
    assert.ok(!clean.includes('aria-pressed') && !clean.includes('segmented'), `${language}: no Off/Ask/Automatic modes`);
    const found = page({ misplacedFiles: misplaced });
    assert.ok(found.includes(t('{count} files outside your folder structure', { count: formatNumber(1234, language) })) && found.includes(formatBytes(5.6e9, language)), `${language}: count and size`);
    const running = render(createElement(Organization, { state: gated({ preferences, sources: [], jobs: [{ id: 'o', source: { id: 'l', name: 'Backup organization', path: '/Volumes/A006', transport: 'folder' }, phase: 'copying', organization: true, errors: [], backup: false }], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() }), act: () => {}, busy: true }));
    assert.ok(/<button[^>]*data-testid="organize-now"[^>]*disabled/.test(running), `${language}: disabled while organizing`);
    const desk = render(createElement(ImportDesk, { state: { preferences, sources: [], jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions(), misplacedFiles: misplaced }, act: () => {}, inspect: () => {}, onOrganization: () => {}, onSettings: () => {} }));
    assert.ok(/data-testid="destination-misplaced"/.test(desk), `${language}: destination shows misplaced files on the desk`);
  }
});

test('planning shows files checked or read with a percentage, and jobs show elapsed time while running and when finished', async () => {
  const { ImportDesk } = await import('../renderer/RootApp');
  const { OrganizationProgress, formatDuration } = await import('../renderer/progress');
  const card = { id: 'card', name: 'Card', path: '/Volumes/CARD', transport: 'storage' as const, selected: true, total: 128e9, free: 40e9 };
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/b'], copyMode: 'single', template: '{year}', mediaLayout:'flat',videoTemplate:'', unknownRules: {} };
  const start = '2026-10-21T10:00:00.000Z', end = '2026-10-21T11:02:05.000Z';
  assert.equal(formatDuration(3725000), '1:02:05'); assert.equal(formatDuration(65000), '1:05'); assert.equal(formatDuration(4000), '0:04');
  for (const language of languages) {
    const t = createTranslator(language), render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, { language, children: child }));
    const desk = (job: Job) => render(createElement(ImportDesk, { state: { preferences, sources: [card], jobs: [job], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() }, act: () => {}, inspect: () => {}, onOrganization: () => {}, onSettings: () => {} }));
    const planning = desk({ id: 'j', source: card, phase: 'verifying', errors: [], backup: false, fraction: .25, startedAt: new Date(Date.now() - 65000).toISOString(), progress: { phase: 'planning', step: 'checking', completed: 50, total: 200, bytes: 1, totalBytes: 4, speed: 0, file: 'a' } });
    assert.ok(planning.includes(t('{completed} of {total} files checked', { completed: '50', total: '200' })), `${language}: files checked`);
    assert.ok(planning.includes('aria-valuenow="25"'), `${language}: planning bar follows files checked`);
    assert.match(planning, /data-testid="elapsed"/, `${language}: elapsed while running`);
    const done = desk({ id: 'j', source: card, phase: 'complete', errors: [], backup: false, startedAt: start, phaseStartedAt: end, progress: { phase: 'verifying', completed: 4, total: 4, bytes: 4, totalBytes: 4, speed: 0, file: '' } });
    assert.ok(done.includes(t('Took {time}', { time: '1:02:05' })), `${language}: total time when finished`);
    const organizing: Job = { id: 'o', source: { id: 'l', name: 'Backup organization', path: '/b', transport: 'folder' }, phase: 'verifying', organization: true, errors: [], backup: false, startedAt: start, fraction: .75, progress: { phase: 'planning', step: 'reading', completed: 3, total: 10, bytes: 30, totalBytes: 40, speed: 0, file: 'x' } };
    const reading = render(createElement(OrganizationProgress, { job: organizing }));
    assert.ok(reading.includes(t('{completed} of {total} files read · {size} of {totalSize}', { completed: '3', total: '10', size: formatBytes(30, language), totalSize: formatBytes(40, language) })) && reading.includes('75%'), `${language}: reading shows bytes, and the bar the job's share`);
    const checking = render(createElement(OrganizationProgress, { job: { ...organizing, fraction: .3, progress: { ...organizing.progress!, step: 'checking' } } }));
    assert.ok(checking.includes(t('{completed} of {total} files checked', { completed: '3', total: '10' })) && checking.includes('30%'), `${language}: checking counts files, and the bar the job's share`);
  }
});

test('the drive popup shows when a reconnected drive last finished a scan or a verified import', async () => {
  const { NewDrivePrompt, formatWhen } = await import('../renderer/RootApp');
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/b'], copyMode: 'single', template: '{year}', mediaLayout:'flat',videoTemplate:'', unknownRules: {},
    deviceHistory: { known: { name: 'Known', lastScanCompleted: '2026-10-19T08:30:00Z', lastImportVerified: '2026-10-20T21:15:00Z' }, fresh: { name: 'Fresh', lastScanCompleted: '2026-10-18T09:00:00Z' } } };
  const known = { id: 'known', name: 'Known', path: '/Volumes/KNOWN', transport: 'storage' as const, selected: true };
  const fresh = { id: 'fresh', name: 'Fresh', path: '/Volumes/FRESH', transport: 'storage' as const, selected: false };
  for (const language of languages) {
    const t = createTranslator(language), render = (state: Partial<AppState>) => renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(NewDrivePrompt, { state: { preferences, sources: [known, fresh], jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions(), ...state }, act: () => {} }) }));
    const back = render({ reconnectedDevices: ['known'] });
    const row = back.match(/<li[^>]*data-source-id="known"[\s\S]*$/)?.[0] ?? '';
    assert.ok(row.includes(t('Last import verified {date}', { date: formatWhen('2026-10-20T21:15:00Z', language) })) && row.includes(t('Last scan finished {date}', { date: formatWhen('2026-10-19T08:30:00Z', language) })), `${language}: both times`);
    assert.ok(back.includes(t('Drive reconnected')), `${language}: reconnected heading`);
    const dontImport = t("Don't import").replaceAll("'", '&#x27;');
    assert.ok(row.includes(t('Import now')) && row.includes(dontImport) && row.includes('data-testid="reconnected-dont-import"') && !/>OK</.test(row), `${language}: verified drive offers Import now and Don't import, not OK`);
    const ignored = render({ reconnectedDevices: ['fresh'] });
    const ignoredRow = ignored.match(/<li[^>]*data-source-id="fresh"[\s\S]*$/)?.[0] ?? '';
    assert.ok(ignoredRow.includes(t('Import from this drive')) && ignoredRow.includes(dontImport) && !/>OK</.test(ignoredRow), `${language}: reconnected unselected drive offers Don't import, not OK`);
    const both = render({ newDevices: ['fresh'], reconnectedDevices: ['fresh'] });
    const freshRow = both.match(/<li[^>]*data-source-id="fresh"[\s\S]*$/)?.[0] ?? '';
    assert.ok(freshRow.includes(t('Last scan finished {date}', { date: formatWhen('2026-10-18T09:00:00Z', language) })) && !freshRow.includes(t('Last import verified {date}', { date: '@@' }).split('@@')[0]), `${language}: new drive with history shows its scan`);
    assert.ok(freshRow.includes(t('Import from this drive')) && freshRow.includes(t("Don't import").replaceAll("'", '&#x27;')), `${language}: still needs a choice`);
    // A camera whose cards are still read shows as loading, never as a drive; one no longer connected is not listed.
    const loading = render({ newDevices: ['fresh', 'gone'], loadingCameras: ['Z f'] });
    assert.ok(loading.includes('data-testid="drive-loading"') && loading.includes('Z f') && loading.includes(t("Reading the camera's cards and capacity…").replaceAll("'", '&#x27;')), `${language}: loading camera row`);
    assert.ok(!loading.includes('data-testid="drive-unplugged"') && !loading.includes('data-source-id="gone"'), `${language}: no unplugged row`);
    assert.ok(render({ loadingCameras: ['Z f'] }).includes('data-testid="drive-loading"'), `${language}: only a loading camera still shows`);
  }
});

test('the drive popup is never an empty sheet: with every drive answered, or only ids without a source, it asks about nothing', async () => {
  const { NewDrivePrompt, promptDrives } = await import('../renderer/RootApp');
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/b'], copyMode: 'single', template: '{year}', mediaLayout:'flat',videoTemplate:'', unknownRules: {}, deviceHistory: { sony: { name: 'Sony', lastImportVerified: '2026-10-20T21:15:00Z' } } };
  const sony = { id: 'sony', name: 'Sony', path: '/Volumes/SONY', transport: 'storage' as const, selected: false };
  // A Z f's slots are sources of their own; the whole-camera id it was listed under before is no source.
  const slot = { id: 'camera:zf|10001', name: 'Z f · Slot 1', path: 'camera://zf/10001', transport: 'camera' as const, selected: false, storage: { id: '10001', name: 'Slot 1', camera: 'Z f' } };
  const state = (lists: Partial<AppState>): AppState => ({ preferences, sources: [sony, slot], jobs: [], history: [], platform: 'win32', organizeOptions: freshOrganizeOptions(), ...lists });
  const render = (lists: Partial<AppState>) => renderToStaticMarkup(createElement(I18nProvider, { language: 'en', children: createElement(NewDrivePrompt, { state: state(lists), act: () => {} }) }));
  // Every drive answered: main has taken each off both lists.
  assert.deepEqual(promptDrives(state({ newDevices: [], reconnectedDevices: [] })), { pending: [], back: [] });
  assert.equal(render({ newDevices: [], reconnectedDevices: [] }), '', 'all answered: no sheet');
  // Ids that name no connected source are not asked about and do not keep the sheet open.
  const stale = { newDevices: ['camera:zf', 'x100vi'], reconnectedDevices: ['camera:zf'] };
  assert.deepEqual(promptDrives(state(stale)), { pending: [], back: [] });
  assert.equal(render(stale), '', 'only ids without a source: no sheet');
  // Set-aside drives ("Decide later") are not asked about again in this connection.
  assert.deepEqual(promptDrives(state({ newDevices: ['camera:zf|10001'], reconnectedDevices: ['sony'] }), ['camera:zf|10001', 'sony']), { pending: [], back: [] });
  // A drive still to answer is listed, and a stale id beside it is not.
  const mixed = render({ newDevices: ['camera:zf', 'camera:zf|10001'], reconnectedDevices: ['sony', 'camera:zf'] });
  assert.ok(mixed.includes('data-source-id="camera:zf|10001"') && mixed.includes('data-source-id="sony"') && !mixed.includes('data-source-id="camera:zf"'), 'only connected drives are listed');
  assert.deepEqual(promptDrives(state({ newDevices: ['camera:zf|10001', 'camera:zf|10001'], reconnectedDevices: ['camera:zf|10001', 'sony'] })), { pending: ['camera:zf|10001'], back: ['sony'] }, 'each drive once, new before reconnected');
});

test('a drive card can be moved to the top of the queue, and cards follow the source order', async () => {
  const { ImportDesk } = await import('../renderer/RootApp');
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 1, destinations: ['/b'], copyMode: 'single', template: '{year}', mediaLayout:'flat',videoTemplate:'', unknownRules: {} };
  const a = { id: 'a', name: 'Alpha', path: '/Volumes/A', transport: 'storage' as const, selected: true };
  const b = { id: 'b', name: 'Bravo', path: '/Volumes/B', transport: 'storage' as const, selected: true };
  const c = { id: 'c', name: 'Charlie', path: '/Volumes/C', transport: 'storage' as const, selected: true };
  for (const language of languages) {
    const t = createTranslator(language);
    const markup = renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(ImportDesk, { state: { preferences, sources: [c, a, b], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions(),
      jobs: [{ id: 'ja', source: a, phase: 'copying', errors: [], backup: false }, { id: 'jb', source: b, phase: 'queued', errors: [], backup: false }] }, act: () => {}, inspect: () => {}, onOrganization: () => {}, onSettings: () => {} }) }));
    assert.deepEqual([...markup.matchAll(/<article data-source-id="(\w)"/g)].map(m => m[1]), ['c', 'a', 'b'], `${language}: source order`);
    const cardOf = (id: string) => markup.match(new RegExp(`<article data-source-id="${id}"[\\s\\S]*?</article>`))?.[0] ?? '';
    assert.ok(cardOf('b').includes(`aria-label="${t('Move {name} to the top', { name: 'Bravo' })}"`), `${language}: queued card can move up`);
    assert.ok(!cardOf('c').includes('data-testid="move-to-top"'), `${language}: first card has no move button`);
    assert.ok(!cardOf('a').includes('data-testid="move-to-top"'), `${language}: active card has no move button`);
  }
});

test('every media layout option is translated in all supported languages', () => {
  const source = readFileSync(new URL('../renderer/RootApp.tsx', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('const mediaLayouts'), source.indexOf('];', source.indexOf('const mediaLayouts')));
  const keys = [...block.matchAll(/(?:title|detail): '([^']+)'/g)].map(match => match[1]);
  assert.equal(keys.length, 12);
  for (const key of keys) for (const [language, catalog] of Object.entries(translationCatalogs)) assert.ok(Object.hasOwn(catalog, key), `${language}: ${key}`);
});

test('folder settings preview where the next photo and video land for each media layout', async () => {
  const {SettingsPage}=await import('../renderer/RootApp');
  const expected:Record<string,[string,string]>={
    'type-format':['photobackup2026202610NIKON Z 9PhotosNEFDSC_0001.NEF','photobackup2026202610NIKON Z 9VideosMOVDSC_0002.MOV'],
    'format':['photobackup2026202610NIKON Z 9NEFDSC_0001.NEF','photobackup2026202610NIKON Z 9MOVDSC_0002.MOV'],
    'photos-flat':['photobackup2026202610NIKON Z 9DSC_0001.NEF','photobackup2026202610NIKON Z 9VideosDSC_0002.MOV'],
    'videos-flat':['photobackup2026202610NIKON Z 9PhotosDSC_0001.NEF','photobackup2026202610NIKON Z 9DSC_0002.MOV'],
    'flat':['photobackup2026202610NIKON Z 9DSC_0001.NEF','photobackup2026202610NIKON Z 9DSC_0002.MOV'],
    'video-root':['photobackup2026202610NIKON Z 9DSC_0001.NEF','videobackupNIKON Z 920261020DSC_0002.MOV'],
  };
  for(const [layout,[photo,video]] of Object.entries(expected)){
    const state:AppState={preferences:{...defaultPreferences, language:'en',appearance:'system',textScale:1.25,accent:'coral',automatic:false,parallel:2,destinations:['/Volumes/A/photobackup'],videoDestinations:['/Volumes/B/videobackup'],copyMode:'single',template:'{year}/{yyyymm}/{camera}',mediaLayout:layout as AppState['preferences']['mediaLayout'],videoTemplate:'{camera}/{yyyyMMdd}',unknownRules:{}},sources:[],jobs:[],history:[],platform:'darwin',organizeOptions:freshOrganizeOptions()};
    const markup=renderToStaticMarkup(createElement(I18nProvider,{language:'en',children:createElement(SettingsPage,{state,act:()=>{},busy:false})}));
    const text=(id:string)=>{const start=markup.indexOf(`data-testid="${id}"`);return markup.slice(start,markup.indexOf('</div></div>',start)).replace(/<[^>]+>/g,'').replace(/^[^>]*>/,'');};
    assert.ok(text('photo-preview').endsWith(photo),`${layout} photo: ${text('photo-preview')}`);
    assert.ok(text('video-preview').endsWith(video),`${layout} video: ${text('video-preview')}`);
    assert.ok(text('jpeg-preview').endsWith(photo.replace('NEFDSC_0001.NEF','JPEGDSC_0001.JPG').replace('DSC_0001.NEF','DSC_0001.JPG')),`${layout} JPEG: ${text('jpeg-preview')}`);
    assert.ok(text('audio-preview').endsWith(photo.replace('DSC_0001.NEF','DSC_0001.WAV')),`${layout} voice memo beside its photo: ${text('audio-preview')}`);
    assert.equal(markup.includes('Photos and videos each have their own folder'),layout==='video-root','the video folder is chosen with its destination');
    assert.equal(markup.includes('Use a separate video folder'),layout!=='video-root','other layouts offer a separate video folder beside the destinations');
  }
});

test('the folder builder shows the saved path, and a hand-written template opens as custom', async () => {
  const {SettingsPage}=await import('../renderer/RootApp');
  const render=(template:string,mediaLayout:AppState['preferences']['mediaLayout']='flat',videoTemplate='')=>renderToStaticMarkup(createElement(I18nProvider,{language:'en',children:createElement(SettingsPage,{state:{preferences:{...defaultPreferences, language:'en',appearance:'system',textScale:1.25,accent:'coral',automatic:false,parallel:2,destinations:['/Volumes/A/photobackup'],videoDestinations:['/Volumes/A/videobackup'],copyMode:'single',template,mediaLayout,videoTemplate,unknownRules:{}},sources:[],jobs:[],history:[],platform:'darwin',organizeOptions:freshOrganizeOptions()},act:()=>{},busy:false})}));
  const preview=(markup:string,id:string)=>{const start=markup.indexOf(`data-testid="${id}"`);return markup.slice(start,markup.indexOf('</div></div>',start)).replace(/<[^>]+>/g,'').replace(/^[^>]*>/,'');};
  const english=render('{camera}/{year}/{monthName}/{day}');
  assert.ok(english.includes('aria-pressed="true">Camera, then date'));
  assert.ok(english.includes('aria-pressed="true">English'));
  assert.ok(preview(english,'photo-preview').endsWith('photobackupNIKON Z 9202610 October20DSC_0001.NEF'));
  const custom=render('shoots/{year}/{camera}');
  assert.ok(custom.includes('This folder path is a custom template.'));
  assert.ok(preview(custom,'photo-preview').endsWith('photobackupshoots2026NIKON Z 9DSC_0001.NEF'));
  const video=render('{year}/{yyyymm}/{camera}','video-root','{camera}/{year}');
  assert.ok(video.includes('data-testid="video-path-builder"'));
  assert.ok(preview(video,'video-preview').endsWith('videobackupNIKON Z 92026DSC_0002.MOV'));
  assert.ok(!render('{year}/{yyyymm}/{camera}','video-root').includes('data-testid="video-path-builder"'),'videos use the photo path until set apart');
});

test('scans, reviews and the backup folder check show a progress bar', async () => {
  const { PlanningProgress, ScanProgress } = await import('../renderer/RootApp');
  const render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, { ...defaultPreferences, language:'en', children: child }));
  const checking = render(createElement(PlanningProgress, { label: 'Review progress', progress: { phase: 'planning', step: 'checking', completed: 50, total: 200, bytes: 0, totalBytes: 0, speed: 0, file: '/card/DCIM/DSC_0050.NEF' } }));
  assert.ok(checking.includes('aria-valuenow="25"') && checking.includes('50 of 200 files checked') && checking.includes('DSC_0050.NEF'));
  const listing = render(createElement(PlanningProgress, { label: 'Checking the backup folder', progress: { phase: 'planning', step: 'checking', completed: 0, total: 0, bytes: 0, totalBytes: 0, speed: 0, file: '' } }));
  assert.ok(listing.includes('progress-discovering'), 'no total yet: indeterminate');
  // The bar shows the share the main process measured, the same one the time left uses.
  const scan = render(createElement(ScanProgress, { sourceName: 'Pictures', listing: { files: 10, bytes: 2e9, share: .5 } }));
  assert.ok(scan.includes('aria-valuenow="50"'));
  const unknown = render(createElement(ScanProgress, { sourceName: 'Pictures', listing: { files: 10, bytes: 2e9 } }));
  assert.ok(unknown.includes('progress-discovering') || !unknown.includes('aria-valuenow'), 'nothing to measure against: no made-up share');
});

test('Settings is organized into categories with live summaries, one open panel, and every setting in its place', async () => {
  const { SettingsPage } = await import('../renderer/RootApp');
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: true, parallel: 2, destinations: ['/Volumes/A006'], copyMode: 'single', template: '{year}/{yyyymm}', mediaLayout: 'flat', videoTemplate: '', unknownRules: {},
    rememberedDevices: { card: { name: 'Card', lastSelected: '2026-10-20T10:00:00Z' } } };
  const state: AppState = { preferences, sources: [], jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions(), destinationStatus: [{ path: '/Volumes/A006', available: true, total: 2e12, free: 8e11 }] };
  const order = ['general', 'storage', 'defaults', 'files', 'devices', 'performance', 'diagnostics'];
  for (const language of languages) {
    const t = createTranslator(language), render = (busy = false) => renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(SettingsPage, { state, act: () => {}, busy }) }));
    const markup = render();
    assert.deepEqual([...markup.matchAll(/data-testid="settings-tab-(\w+)"/g)].map(m => m[1]), order, `${language}: categories in task order`);
    assert.equal((markup.match(/role="tab"[^>]*aria-selected="true"|aria-selected="true"[^>]*role="tab"/g) ?? []).length, 1, `${language}: one selected category`);
    const tab = (id: string) => markup.split(`data-testid="settings-tab-${id}"`)[1]?.split('</button>')[0] ?? '';
    const panel = (html: string, id: string) => html.split(`data-testid="settings-panel-${id}"`)[1]?.split('role="tabpanel"')[0] ?? '';
    assert.ok(tab('defaults').includes(t('Automatic')) && tab('defaults').includes(t('Importing')), `${language}: defaults summary`);
    assert.ok(tab('diagnostics').includes(t('Normal')), `${language}: diagnostics summary is the log level`);
    assert.ok(tab('performance').includes(t('{count} at once', { count: '2' })), `${language}: performance summary`);
    assert.ok(tab('storage').includes('A006'), `${language}: storage summary`);
    assert.ok(tab('storage').includes('2026') && tab('storage').includes('202610'), `${language}: storage summary names the folder layout`);
    assert.ok(tab('devices').includes(t('{count} remembered', { count: '1' })), `${language}: devices summary`);
    assert.ok(tab('general').includes('125%'), `${language}: general summary`);
    assert.ok(!/<section[^>]*data-testid="settings-panel-general"[^>]*hidden/.test(markup) && /<section[^>]*data-testid="settings-panel-storage"[^>]*hidden/.test(markup), `${language}: only the open panel is shown`);
    const controls: Record<string, string[]> = { general: ['App language', 'Text size'], storage: ['Backup location', 'Folder structure', 'Edited exports folder'], defaults: ['Automatic import', 'Verify each copy after copying', 'Files & folders', 'After an import'], files: ['Collect problem files', 'Clean up Mac system files', 'Same name, different content'], devices: ['Remembered drives', 'Ignored drives'], performance: ['Drives at once'], diagnostics: ['Diagnostics', 'Log detail'] };
    for (const [id, labels] of Object.entries(controls)) for (const label of labels) assert.ok(panel(markup, id).includes(t(label).replace(/&/g, '&amp;')), `${language}: ${id}: ${label}`);
    assert.ok(!markup.includes('data-testid="residue-cleanup"'), `${language}: maintenance belongs to Activity`);
    const busy = render(true);
    for (const id of ['storage', 'defaults', 'files', 'performance']) assert.ok(/<fieldset[^>]*disabled/.test(panel(busy, id)), `${language}: ${id} policy lock`);
    assert.ok(!/<fieldset/.test(panel(busy, 'diagnostics')), `${language}: diagnostics stay usable`);
    assert.ok(!/<fieldset[^>]*disabled/.test(panel(busy, 'general')) && !/<input[^>]*id="settings-parallel"[^>]*disabled/.test(panel(busy, 'performance')), `${language}: general and live controls stay usable`);
  }
});

test('queue positions follow the published start order, so a drive moved to the top says it starts next', async () => {
  const { ImportDesk } = await import('../renderer/RootApp');
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 1, destinations: ['/b'], copyMode: 'single', template: '{year}', mediaLayout: 'flat', videoTemplate: '', unknownRules: {} };
  const b = { id: 'b', name: 'Bravo', path: '/Volumes/B', transport: 'storage' as const, selected: true };
  const c = { id: 'c', name: 'Charlie', path: '/Volumes/C', transport: 'storage' as const, selected: true };
  // state.jobs is newest first: B was queued before C.
  const jobs: Job[] = [{ id: 'jc', source: c, phase: 'queued', errors: [], backup: false }, { id: 'jb', source: b, phase: 'queued', errors: [], backup: false }];
  for (const language of languages) {
    const t = createTranslator(language);
    const position = (state: Partial<AppState>, id: string) => { const markup = renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(ImportDesk, { state: { preferences, sources: [c, b], jobs, history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions(), ...state }, act: () => {}, inspect: () => {}, onOrganization: () => {}, onSettings: () => {} }) })); return markup.match(new RegExp(`<article data-source-id="${id}"[\\s\\S]*?</article>`))?.[0] ?? ''; };
    assert.ok(position({ queueOrder: ['jc', 'jb'] }, 'c').includes(t('Queue position {count}', { count: 1 })), `${language}: moved drive starts next`);
    assert.ok(position({ queueOrder: ['jc', 'jb'] }, 'b').includes(t('Queue position {count}', { count: 2 })), `${language}: the other waits`);
  }
});

test('the Import overview collapses to a slim header on the desk and no longer has a Settings switch', async () => {
  const { ImportDesk, SettingsPage } = await import('../renderer/RootApp');
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/b'], copyMode: 'single', template: '{year}', mediaLayout: 'flat', videoTemplate: '', unknownRules: {} };
  for (const language of languages) {
    const t = createTranslator(language), render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, { language, children: child }));
    const desk = (showDashboard = true) => render(createElement(ImportDesk, { state: { preferences: { ...preferences, showDashboard }, sources: [], jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() }, act: () => {}, inspect: () => {}, onOrganization: () => {}, onSettings: () => {} }));
    assert.ok(desk().includes('class="import-dashboard"') && desk().includes(`aria-label="${t('Hide the import overview')}"`), `${language}: shown by default with a hide button`);
    assert.ok(!desk(false).includes('dashboard-metrics') && desk(false).includes('import-dashboard-collapsed'), `${language}: collapsed to a slim header`);
    assert.ok(desk(false).includes(`aria-label="${t('Show the import overview')}"`) && !desk().includes('data-testid="show-dashboard-desk"') && !desk(false).includes('data-testid="show-dashboard-desk"'), `${language}: the same header toggle reopens it`);
    const settings = render(createElement(SettingsPage, { state: { preferences, sources: [], jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() }, act: () => {}, busy: true }));
    assert.ok(!settings.includes('data-testid="show-dashboard"'), `${language}: no Settings switch for the overview`);
  }
});

test('the parallel drives slider runs from 1 to 10', async () => {
  const { SettingsPage } = await import('../renderer/RootApp');
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 5, destinations: ['/b'], copyMode: 'single', template: '{year}', mediaLayout: 'flat', videoTemplate: '', unknownRules: {} };
  for (const language of languages) {
    const t = createTranslator(language);
    const markup = renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(SettingsPage, { state: { preferences, sources: [], jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions() }, act: () => {}, busy: false, requestedCategory: 'performance' }) }));
    const slider = markup.match(/<input id="settings-parallel"[^>]*>/)?.[0] ?? '';
    assert.ok(/min="1"/.test(slider) && /max="10"/.test(slider) && /value="5"/.test(slider), `${language}: 1–10, showing 5`);
    assert.ok(markup.includes(t('Drives at once')), `${language}: labeled slider in Performance`);
  }
});

test('a finished organization shows 100%, and one misplaced file is counted in the singular', async () => {
  const { Organization, ImportDesk } = await import('../renderer/RootApp');
  const { OrganizationProgress } = await import('../renderer/progress');
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 5, destinations: ['/Volumes/A006'], copyMode: 'single', template: '{year}', mediaLayout: 'flat', videoTemplate: '', unknownRules: {} };
  const source = { id: 'l', name: 'Backup organization', path: '/Volumes/A006', transport: 'folder' as const };
  for (const language of languages) {
    const t = createTranslator(language), render = (child: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nProvider, { language, children: child }));
    // Moves are renames: no bytes are copied even though the planned size is known.
    const done = render(createElement(OrganizationProgress, { job: { id: 'o', source, phase: 'complete', organization: true, errors: [], backup: false, progress: { phase: 'copying', completed: 1, total: 1, bytes: 0, totalBytes: 5e6, speed: 0, file: '' } } }));
    assert.ok(done.includes('100%') && !done.includes('>0%'), `${language}: complete reads 100%`);
    const moving = render(createElement(OrganizationProgress, { job: { id: 'o', source, phase: 'copying', organization: true, errors: [], backup: false, fraction: .75, progress: { phase: 'copying', completed: 3, total: 4, bytes: 0, totalBytes: 5e6, speed: 0, file: 'x' } } }));
    assert.ok(moving.includes('75%'), `${language}: moves count files, not bytes`);
    const misplaced = { '/Volumes/A006': { count: 1, bytes: 2e6, checkedAt: '2026-10-21T10:00:00Z' } };
    const page = render(createElement(Organization, { state: { preferences, sources: [], jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions(), misplacedFiles: misplaced }, act: () => {}, busy: false }));
    const desk = render(createElement(ImportDesk, { state: { preferences, sources: [], jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions(), misplacedFiles: misplaced }, act: () => {}, inspect: () => {}, onOrganization: () => {}, onSettings: () => {} }));
    const singular = t('1 file outside your folder structure'), plural = t('{count} files outside your folder structure', { count: '1' });
    // Chinese and Japanese do not inflect, so both forms read the same there.
    for (const markup of [page, desk]) assert.ok(markup.includes(singular) && (singular === plural || !markup.includes(plural)), `${language}: singular`);
    if (language === 'en') assert.notEqual(t('1 file outside your folder structure'), t('{count} files outside your folder structure', { count: '1' }));
  }
});

test('Activity maintenance shows leftover temporary files with a Clean up button in every language', async () => {
  const { LeftoverFiles } = await import('../renderer/RootApp');
  const preferences: AppState['preferences'] = { ...defaultPreferences, language:'en', appearance: 'system', textScale: 1.25, accent: 'coral', automatic: false, parallel: 2, destinations: ['/Volumes/A006/photobackup'], copyMode: 'single', template: '{year}', mediaLayout:'flat',videoTemplate:'', unknownRules: {} };
  for (const language of languages) {
    const t = createTranslator(language);
    const row = (residue?: AppState['residue'], busy = false) => renderToStaticMarkup(createElement(I18nProvider, { language, children: createElement(LeftoverFiles, { state: { preferences, sources: [], jobs: [], history: [], platform: 'darwin', organizeOptions: freshOrganizeOptions(), residue }, act: () => {}, busy }) }));
    const cleanUp = (markup: string) => markup.match(/<button[^>]*>(?:(?!<\/button>)[\s\S])*?<\/button>/g)?.find(button => button.includes(t('Clean up'))) ?? '';
    assert.ok(row().includes(t('Not checked yet.')) && cleanUp(row()) && !/disabled/.test(cleanUp(row())), `${language}: unchecked, Clean up available`);
    const found = row({ files: 37, bytes: 2.5e9, resumable: { files: 2, bytes: 1e8 }, checkedAt: '2026-10-22T10:00:00Z' });
    assert.ok(found.includes(t('{count} leftover files', { count: formatNumber(37, language) })) && found.includes(formatBytes(2.5e9, language)), `${language}: count and size`);
    assert.ok(found.includes(t('{count} can continue when that card is imported again ({size}). Automatic cleanup keeps them; Clean up removes them too.', { count: formatNumber(2, language), size: formatBytes(1e8, language) })), `${language}: resumable copies reported apart`);
    assert.ok(row({ files: 4, bytes: 9e6, resumable: { files: 0, bytes: 0 }, kept: { files: 4, bytes: 9e6 }, checkedAt: '2026-10-22T10:00:00Z' }).includes(t('{count} copies could not be proven unneeded ({size}). Automatic cleanup keeps them; Clean up removes them too.', { count: formatNumber(4, language), size: formatBytes(9e6, language) })), `${language}: kept copies reported apart`);
    assert.ok(row({ files: 3, bytes: 9, resumable: { files: 0, bytes: 0 }, recoverable: { files: 3, bytes: 9, folder: '/Volumes/B/2024' }, checkedAt: '2026-10-22T10:00:00Z' }).includes(t('{count} complete copies whose card file changed are kept: {folder}', { count: formatNumber(3, language), folder: '/Volumes/B/2024' })), `${language}: recoverable copies reported with their folder`);
    assert.ok(row({ files: 1, bytes: 10, resumable: { files: 0, bytes: 0 }, checkedAt: '2026-10-22T10:00:00Z' }).includes(t('1 leftover file')), `${language}: singular`);
    const clean = row({ files: 0, bytes: 0, resumable: { files: 0, bytes: 0 }, checkedAt: '2026-10-22T10:00:00Z', cleaned: { files: 5, bytes: 1e6, at: '2026-10-22T10:00:00Z' } });
    assert.ok(clean.includes(t('No leftover files.')) && clean.includes(t('Last cleanup removed {files} ({size}).', { files: t('{count} leftover files', { count: formatNumber(5, language) }), size: formatBytes(1e6, language) })), `${language}: clean, with the last cleanup`);
    assert.ok(row({ files: 0, bytes: 0, resumable: { files: 0, bytes: 0 }, checking: true }).includes(t('Looking for leftover files…')) && /disabled/.test(cleanUp(row({ files: 0, bytes: 0, resumable: { files: 0, bytes: 0 }, checking: true }))), `${language}: disabled while checking`);
    assert.ok(/disabled/.test(cleanUp(row(undefined, true))), `${language}: disabled while importing or reviewing`);
  }
});
test('locked settings use a hover explanation in every language, never an error', () => {
  const key = 'Locked while an import, organization or review is active, including paused or queued ones. Finish or stop them to change this.';
  for (const language of languages) assert.ok(language === 'en' || createTranslator(language)(key) !== key, language);
  assert.ok(!readFileSync(new URL('../main.ts', import.meta.url), 'utf8').includes('error.settingsLocked'));
  assert.ok(!readFileSync(new URL('../messages.ts', import.meta.url), 'utf8').includes('error.settingsLocked'));
});

test('time-left ranges and the verifying byte count read naturally in every language', async () => {
  const { formatEstimate, progressCount } = await import('../renderer/progress');
  const expected = { en: ['about 2–4 h', 'about 20–40 min'], 'zh-Hans': ['约 2–4 小时', '约 20–40 分钟'], 'zh-Hant': ['約 2–4 小時', '約 20–40 分鐘'], ja: ['約 2～4 時間', '約 20～40 分'] } as const;
  for (const language of languages) {
    const t = createTranslator(language);
    assert.equal(formatEstimate(3 * 3600, t, { low: 2 * 3600, high: 4 * 3600 }), expected[language][0], language);
    assert.equal(formatEstimate(30 * 60, t, { low: 20 * 60, high: 40 * 60 }), expected[language][1], language);
    assert.equal(formatEstimate(3 * 3600, t, { low: 2.8 * 3600, high: 3.2 * 3600 }), formatEstimate(3 * 3600, t), 'a narrow range is one value');
    const verifying = progressCount({ phase: 'verifying', completed: 34863, total: 43539, bytes: 0, totalBytes: 167e9, speed: 0, file: '', work: { files: 34863, bytes: 24e9, totalFiles: 43539, totalBytes: 167e9 } }, t, value => formatNumber(value, language), false, value => formatBytes(value, language));
    assert.match(verifying, /34,863/);
    assert.match(verifying, /24(\.0)? GB/, language);
    assert.match(verifying, /167(\.0)? GB/, language);
    assert.ok(!progressCount({ phase: 'verifying', completed: 1, total: 2, bytes: 0, totalBytes: 0, speed: 0, file: '' }, t, String).includes('GB'));
  }
});
