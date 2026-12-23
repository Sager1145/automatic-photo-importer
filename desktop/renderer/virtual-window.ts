/** The window of rows a scrolled list draws: a few rows of overscan around the visible span, so thousands of
 * entries cost a screenful of DOM. Shared by the generic VirtualList and the Library browser's columns. */
export function virtualWindow(length: number, scrollTop: number, height: number, rowHeight: number) {
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - 2), end = Math.min(length, Math.ceil((scrollTop + height) / rowHeight) + 2);
  return { start, end, paddingTop: start * rowHeight, paddingBottom: Math.max(0, (length - end) * rowHeight) };
}
