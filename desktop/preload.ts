import type {CatalogQuery,CategoryField} from './catalog/types';
import {contextBridge,ipcRenderer} from 'electron';
import type {Action,DuplicateGroup,ImportConflict,Metadata,PreparedDrag,Thumbnail} from './shared';
import type {DragRequest} from './core/file-drag';
import type {StateUpdate} from './state-channel';

// Keep the bridge transparent: reconstructing AppState here would copy every
// inventory back across the isolated-world bridge on each progress callback.
contextBridge.exposeInMainWorld('importer',{
 catalogQuery:(query:CatalogQuery)=>ipcRenderer.invoke('importer:catalogQuery',query),
 catalogDirectories:(query:CatalogQuery)=>ipcRenderer.invoke('importer:catalogDirectories',query),
 catalogFacets:(query:CatalogQuery,field:CategoryField)=>ipcRenderer.invoke('importer:catalogFacets',query,field),
 catalogStatus:(libraryId:string)=>ipcRenderer.invoke('importer:catalogStatus',libraryId),
 catalogResolve:(libraryId:string,fileId:string)=>ipcRenderer.invoke('importer:catalogResolve',libraryId,fileId),
 copyFilePaths:(libraryId:string,fileIds:string[]):Promise<number>=>ipcRenderer.invoke('importer:copyFilePaths',libraryId,fileIds),
 prepareDrag:(request:DragRequest):Promise<PreparedDrag>=>ipcRenderer.invoke('importer:prepareDrag',request),
 // A send, not an invoke: main must start the system drag while the pointer is still held.
 startDrag:(token:string,icon:string)=>ipcRenderer.send('importer:startDrag',token,icon),
 state:():Promise<StateUpdate>=>ipcRenderer.invoke('importer:state'),
 action:async(action:Action):Promise<void>=>{await ipcRenderer.invoke('importer:action',action);},
 subscribe:(listener:(update:StateUpdate)=>void)=>{
  const callback=(_event:Electron.IpcRendererEvent,update:StateUpdate)=>listener(update);
  ipcRenderer.on('importer:updated',callback);
  return()=>ipcRenderer.removeListener('importer:updated',callback);
 },
 thumbnail:(path:string,size?:number):Promise<Thumbnail>=>ipcRenderer.invoke('importer:thumbnail',path,size),
 summary:(path:string):Promise<Metadata>=>ipcRenderer.invoke('importer:summary',path),
 exif:(path:string):Promise<Metadata>=>ipcRenderer.invoke('importer:exif',path),
 duplicateGroups:():Promise<DuplicateGroup[]>=>ipcRenderer.invoke('importer:duplicateGroups'),
 errorPaths:(jobId:string,code:string):Promise<string[]>=>ipcRenderer.invoke('importer:errorPaths',jobId,code),
 conflicts:(jobId:string):Promise<ImportConflict[]>=>ipcRenderer.invoke('importer:conflicts',jobId)
});
