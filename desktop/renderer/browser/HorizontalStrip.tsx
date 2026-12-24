import {useEffect,useRef,useState,type ReactNode} from 'react';
import {useTranslation} from '../i18n';
import {followPointer,useMeasured} from './pointer';
/** Items in view mount, so a long path stays cheap; an item once shown stays mounted, so a column scrolled out of view and
 * back keeps its own rows and scroll position. Items never shown are empty placeholders of the same width. */
export function HorizontalStrip({count,width,renderItem,className='',label,onNavigate,onResize,description,trailing,onPastEnd,focusRef}:{count:number;width:number;renderItem:(index:number)=>ReactNode;className?:string;label:string;onNavigate?:boolean;onResize?:(width:number)=>void;description?:string;/** After the last item, outside the items' widths (the + that adds a column). */trailing?:ReactNode;/** Right arrow on the last item's list: move focus on (true when it moved). */onPastEnd?:()=>boolean;/** Filled with a function that scrolls an item into view and focuses its list. */focusRef?:{current:((index:number)=>void)|null}}){
 const ref=useRef<HTMLDivElement>(null);const [viewport,setViewport]=useState({left:0,width:660});const shown=useRef(new Set<number>());
 useMeasured(ref,node=>setViewport({left:node.scrollLeft,width:node.clientWidth||660}));
 const start=Math.max(0,Math.floor(viewport.left/width)-1),end=Math.min(count,Math.ceil((viewport.left+viewport.width)/width)+1);
 for(const index of [...shown.current])if(index>=count)shown.current.delete(index);
 for(let index=start;index<end;index++)shown.current.add(index);
 const focusItem=(target:number)=>{const node=ref.current;if(!node||target<0||target>=count)return;const left=target*width;if(left<node.scrollLeft)node.scrollLeft=left;else if(left+width>node.scrollLeft+node.clientWidth)node.scrollLeft=left+width-node.clientWidth;shown.current.add(target);setViewport({left:node.scrollLeft,width:node.clientWidth});requestAnimationFrame(()=>node.querySelector<HTMLElement>(`[data-column-index="${target}"] [role=listbox]`)?.focus({preventScroll:true}));};
 useEffect(()=>{if(!focusRef)return;focusRef.current=focusItem;return()=>{focusRef.current=null;};});
 return <div ref={ref} className={`browser-horizontal ${className}`} aria-label={label} title={description} onScroll={e=>setViewport({left:e.currentTarget.scrollLeft,width:e.currentTarget.clientWidth})} onKeyDown={e=>{if(e.defaultPrevented||!onNavigate||!['ArrowLeft','ArrowRight'].includes(e.key)||(e.target instanceof HTMLElement&&e.target.closest('input,select,textarea,[contenteditable=true]')))return;const current=(e.target as HTMLElement).closest<HTMLElement>('[data-column-index]');if(!current)return;const target=Number(current.dataset.columnIndex)+(e.key==='ArrowRight'?1:-1);if(target>=count&&onPastEnd?.()){e.preventDefault();return;}if(target<0||target>=count)return;e.preventDefault();focusItem(target);}}><div className="browser-horizontal-track">{Array.from({length:count},(_,index)=>shown.current.has(index)?<div key={index} className="browser-column-frame" style={{width,flex:'none'}}>{renderItem(index)}{onResize&&<ColumnResize width={width} onResize={onResize}/>}</div>:<div key={index} className="browser-column-placeholder" style={{width,flex:'none'}} aria-hidden="true"/>)}{trailing}</div></div>;
}
function ColumnResize({width,onResize}:{width:number;onResize:(width:number)=>void}){const {t}=useTranslation();return <div className="browser-column-resize" role="separator" aria-label={t('Column width')} aria-orientation="vertical" aria-valuemin={180} aria-valuemax={420} aria-valuenow={width} tabIndex={0} onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();e.stopPropagation();onResize(Math.max(180,Math.min(420,width+(e.key==='ArrowRight'?10:-10))));}}} onPointerDown={e=>followPointer(e,x=>onResize(Math.max(180,Math.min(420,width+x))))}/>;}
/** The columns area takes part of the window by default (the results below get the rest); dragging (or arrow keys on) its
 * bottom edge sets a height within limits, and double-click restores the default. */
export const minContentHeight=150,maxContentHeight=2400;
/** The handle's height (`.browser-height-resize`), the results' least height, and the columns' share of the room without a chosen height. */
export const heightHandle=12,minResultsHeight=200,columnsShare=.45;
/** The least room for the columns, their handle and the results together. */
export const minWorkspaceHeight=minContentHeight+heightHandle+minResultsHeight;
/** While the column editor is open the results may shrink to a few rows (`editingResultsHeight`), so the columns stay in sight
 * under it in a short window; the editor's least height there, and its greatest share of the room below its top. */
export const editingResultsHeight=100,minEditorHeight=150,editorShare=.45;
export const minEditingWorkspaceHeight=minContentHeight+heightHandle+editingResultsHeight;
/** The open editor's greatest height in `room` (from its top to the window's bottom, less the gap under it), its body scrolling
 * inside: what the workspace's minimum leaves, at most `editorShare` of the room; when that is under `minEditorHeight`, that
 * much while the workspace keeps its editing minimum (never under 3rem's worth, its summary). */
export function editorHeight(room:number){const share=Math.round(room*editorShare);return Math.max(56,Math.round(Math.max(Math.min(share,room-minWorkspaceHeight),Math.min(minEditorHeight,share,room-minEditingWorkspaceHeight))));}
/** The columns' and the results' heights in `room` (the window below the bars; unknown before it is measured): the saved
 * columns height within limits, else their share; the results get the rest, or all of the room while the columns are hidden.
 * `editing` (the column editor open): the results' least height drops toward `editingResultsHeight` when the room is short. */
export function paneHeights(room:number|undefined,saved:number|undefined,hideColumns=false,editing=false){const panes=room===undefined?undefined:room-heightHandle,least=editing&&panes!==undefined?Math.max(editingResultsHeight,Math.min(minResultsHeight,panes-minContentHeight)):minResultsHeight,columnsMax=panes===undefined?maxContentHeight:Math.max(minContentHeight,panes-least);const columns=panes===undefined?saved:Math.round(Math.max(minContentHeight,Math.min(columnsMax,saved||panes*columnsShare)));return {columns,columnsMax,results:hideColumns?room:panes===undefined||columns===undefined?undefined:Math.max(least,panes-columns)};}
export function HeightResize({content,height,onResize,max=maxContentHeight}:{content:{current:HTMLDivElement|null};height?:number;onResize:(height:number)=>void;/** The tallest the columns may be, leaving the results their room. */max?:number}){
 const {t}=useTranslation();const top=Math.max(minContentHeight,Math.min(maxContentHeight,max));const clamp=(value:number)=>Math.round(Math.max(minContentHeight,Math.min(top,value)));const current=()=>height??content.current?.getBoundingClientRect().height??minContentHeight;
 return <div className="browser-height-resize" role="separator" aria-orientation="horizontal" aria-label={t('Resize the columns area')} aria-valuemin={minContentHeight} aria-valuemax={Math.round(top)} aria-valuenow={Math.round(current())} tabIndex={0} onDoubleClick={()=>onResize(0)} onKeyDown={e=>{if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();onResize(clamp(current()+(e.key==='ArrowDown'?40:-40)));}}} onPointerDown={e=>{const from=current();followPointer(e,(_,y)=>onResize(clamp(from+y)));}}><span/></div>;
}
