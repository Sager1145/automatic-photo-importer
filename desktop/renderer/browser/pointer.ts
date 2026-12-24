import {useEffect,type PointerEvent as ReactPointerEvent,type RefObject} from 'react';
/** From a press on a divider until it is released: how far the pointer has moved. */
export function followPointer(press:ReactPointerEvent,moved:(x:number,y:number)=>void){
 press.preventDefault();const {clientX,clientY}=press;const move=(event:PointerEvent)=>moved(event.clientX-clientX,event.clientY-clientY);
 const end=()=>{window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',end);};
 window.addEventListener('pointermove',move);window.addEventListener('pointerup',end,{once:true});
}
/** Reads an element's size now and whenever it changes. */
export function useMeasured<T extends HTMLElement>(ref:RefObject<T|null>,read:(node:T)=>void){
 useEffect(()=>{const node=ref.current;if(!node||typeof ResizeObserver==='undefined')return;const update=()=>read(node);update();const observer=new ResizeObserver(update);observer.observe(node);return()=>observer.disconnect();},[]);// eslint-disable-line react-hooks/exhaustive-deps
}
/** Moves focus between a menu's buttons with Up and Down, wrapping at its ends. */
export function stepMenuFocus(menu:HTMLElement,down:boolean){
 const items=[...menu.querySelectorAll<HTMLElement>('button:not(:disabled)')];const at=items.indexOf(document.activeElement as HTMLElement);const next=items[(at+(down?1:-1)+items.length)%items.length];next?.focus();return !!next;
}
