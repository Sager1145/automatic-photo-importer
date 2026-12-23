import { useState, type ReactNode } from 'react';
import { virtualWindow } from './virtual-window';

/** Rows of a long list drawn only where they are scrolled to, so thousands of files cost a screenful.
 * (The Library browser's selectable, checkable list is browser/BrowserList — a different interaction
 * built on the same virtualWindow.) */
export function VirtualList<T>({ items, render, rowHeight = 28, height = 224, label }: { items: readonly T[]; render: (item: T) => ReactNode; rowHeight?: number; height?: number; label: string }) {
  const [scrollTop, setScrollTop] = useState(0);
  const range = virtualWindow(items.length, scrollTop, height, rowHeight);
  return <div className="virtual-list" role="list" aria-label={label} style={{ height: Math.min(height, items.length * rowHeight) }} onScroll={event => setScrollTop(event.currentTarget.scrollTop)}>
    <div style={{ paddingTop: range.paddingTop, paddingBottom: range.paddingBottom }}>{items.slice(range.start, range.end).map((item, offset) => <div role="listitem" key={range.start + offset} className="virtual-row" style={{ height: rowHeight }}>{render(item)}</div>)}</div>
  </div>;
}
