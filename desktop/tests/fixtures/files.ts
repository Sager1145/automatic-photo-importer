import * as fs from 'node:fs/promises';

/** Whether anything is at `file`, a broken link included. */
export const exists=(file:string)=>fs.lstat(file).then(()=>true,()=>false);
