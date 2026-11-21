import {useEffect,useRef} from 'react';
import {Copy,ExternalLink,FileImage,Files as FilesIcon} from 'lucide-react';
import {Icon} from '../ui';
import {useTranslation} from '../i18n';
import type {CatalogRow} from '../../catalog/types';
/** Which formats this row carries: its own (main) file is RAW or JPEG/HEIF, and it may have a paired RAW going with a JPEG/HEIF. */
export interface RowFormats {hasRaw:boolean;hasRendered:boolean;rawExt?:string;renderedExt?:string;rawFileId?:string;renderedFileId?:string;allFileIds:string[]}
/** Reads what the row holds: the main file's kind is from `mediaKind`, and `pairedRaw` is the RAW shown with a JPEG/HEIF when the browser combines pairs. */
export function readRowFormats(row:CatalogRow):RowFormats{
 const isRaw=row.mediaKind==='RAW';const rendered=row.mediaKind==='JPEG'||row.mediaKind==='HEIF';
 const paired=row.pairedRaw;
 const rawFileId=isRaw?row.fileId:paired?.fileId;const renderedFileId=rendered?row.fileId:undefined;
 const rawExt=isRaw?row.extension:paired?.extension;const renderedExt=rendered?row.extension:undefined;
 const allFileIds=[row.fileId,...(paired?[paired.fileId]:[])];
 return {hasRaw:!!rawFileId,hasRendered:!!renderedFileId,rawExt,renderedExt,rawFileId,renderedFileId,allFileIds};
}
/** A small menu at the cursor for one row: Show in file manager, and Copy its file paths by format. Each Copy item appears only
 * when the row has that format: a lone JPEG has Copy JPEG only; a lone RAW has Copy RAW only; a JPEG paired with a RAW has all
 * three (Copy both goes first, as the common case). Closes on Escape, on any click outside and on scroll — `onClose` runs then. */
export function RowContextMenu({row,formats,x,y,hasCopy,onReveal,onCopy,onClose}:{row:CatalogRow;formats:RowFormats;x:number;y:number;hasCopy:boolean;onReveal:(fileId:string)=>void;onCopy:(fileIds:string[],kind:'raw'|'rendered'|'both')=>void;onClose:()=>void}){
 const {t}=useTranslation();const panel=useRef<HTMLDivElement>(null);
 useEffect(()=>{const node=panel.current;if(!node)return;const close=(e:Event)=>{if(e.type==='keydown'&&(e as KeyboardEvent).key!=='Escape')return;if(e.type==='pointerdown'&&e.target instanceof Node&&node.contains(e.target))return;onClose();};
  window.addEventListener('pointerdown',close,true);window.addEventListener('keydown',close,true);window.addEventListener('scroll',onClose,true);window.addEventListener('resize',onClose);
  const first=node.querySelector<HTMLElement>('button:not(:disabled)');first?.focus();
  return()=>{window.removeEventListener('pointerdown',close,true);window.removeEventListener('keydown',close,true);window.removeEventListener('scroll',onClose,true);window.removeEventListener('resize',onClose);};
 },[onClose]);
 useEffect(()=>{const node=panel.current;if(!node)return;const rect=node.getBoundingClientRect();const page=document.documentElement;const right=Math.max(8,Math.min(x,page.clientWidth-rect.width-8));const bottom=Math.max(8,Math.min(y,page.clientHeight-rect.height-8));node.style.left=`${right}px`;node.style.top=`${bottom}px`;},[x,y]);
 const copyLabels={raw:t('Copy RAW'),rendered:formats.renderedExt?.toLowerCase()==='heic'||formats.renderedExt?.toLowerCase()==='heif'||formats.renderedExt?.toLowerCase()==='hif'?t('Copy HEIF'):t('Copy JPEG'),both:t('Copy both RAW and JPEG')} as const;
 const rawIds=formats.rawFileId?[formats.rawFileId]:[];const renderedIds=formats.renderedFileId?[formats.renderedFileId]:[];const bothIds=formats.allFileIds;
 return <div ref={panel} className="browser-row-menu" data-testid="row-context-menu" role="menu" aria-label={t('Photo actions: {name}',{name:row.name})} style={{position:'fixed',left:x,top:y,zIndex:1000}} onKeyDown={e=>{if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();const items=[...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')];const at=items.indexOf(document.activeElement as HTMLElement);items[(at+(e.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus();}}}>
  <button type="button" className="browser-menu-item" role="menuitem" data-testid="row-context-reveal" onClick={()=>{onClose();onReveal(formats.rawFileId??formats.renderedFileId??row.fileId);}}><Icon icon={ExternalLink} size={14}/>{t('Show in file manager')}</button>
  {hasCopy&&formats.hasRaw&&formats.hasRendered&&<><hr/><button type="button" className="browser-menu-item" role="menuitem" data-testid="row-context-copy-both" onClick={()=>{onClose();onCopy(bothIds,'both');}}><Icon icon={FilesIcon} size={14}/>{copyLabels.both}</button></>}
  {hasCopy&&formats.hasRaw&&<button type="button" className="browser-menu-item" role="menuitem" data-testid="row-context-copy-raw" onClick={()=>{onClose();onCopy(rawIds,'raw');}}><Icon icon={FileImage} size={14}/>{copyLabels.raw}{formats.rawExt?<small>{formats.rawExt.toUpperCase()}</small>:null}</button>}
  {hasCopy&&formats.hasRendered&&<button type="button" className="browser-menu-item" role="menuitem" data-testid="row-context-copy-rendered" onClick={()=>{onClose();onCopy(renderedIds,'rendered');}}><Icon icon={Copy} size={14}/>{copyLabels.rendered}{formats.renderedExt?<small>{formats.renderedExt.toUpperCase()}</small>:null}</button>}
 </div>;
}
