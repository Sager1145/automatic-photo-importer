import { spawn } from 'node:child_process';

/** One long-lived PowerShell process spoken to a line at a time: ask(line) resolves with the next line the
 * script writes back, in order. Starting PowerShell per request would cost more than the request; the host
 * is spawned lazily on first ask, respawned after it dies, and ended by close(). When the host ends, every
 * pending ask resolves with `goneValue` so callers apply their own failure meaning to it. */
export interface PsLineHost {
  ask(line: string): Promise<string>;
  close(mode?: 'end' | 'kill'): void;
}

export function psLineHost(script: string, options: { goneValue?: string; holdWhileWaiting?: boolean } = {}): PsLineHost {
  const goneValue = options.goneValue ?? '';
  let child: ReturnType<typeof spawn> | undefined;
  let waiting: ((line: string) => void)[] = [];
  let buffer = '';

  const hold = () => {
    if (!options.holdWhileWaiting || !child) return;
    const method = waiting.length ? 'ref' : 'unref';
    child[method]();
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      (stream as unknown as Record<string, (() => void) | undefined> | null)?.[method]?.call(stream);
    }
  };
  const ensure = () => {
    if (child && child.exitCode === null) return child;
    buffer = '';
    const spawned = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    child = spawned;
    spawned.stdout!.setEncoding('utf8');
    spawned.stderr!.resume();
    spawned.stdout!.on('data', (text: string) => {
      buffer += text;
      let at: number;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        waiting.shift()?.(line);
      }
      hold();
    });
    const gone = () => {
      if (child === spawned) child = undefined;
      for (const done of waiting.splice(0)) done(goneValue);
    };
    spawned.on('exit', gone);
    spawned.on('error', gone);
    spawned.stdin!.on('error', gone);
    return spawned;
  };

  return {
    ask(line) {
      const host = ensure();
      return new Promise<string>(resolve => {
        waiting.push(resolve);
        hold();
        host.stdin!.write(`${line}\n`);
      });
    },
    close(mode = 'end') {
      const current = child;
      child = undefined;
      try {
        if (mode === 'kill') current?.kill();
        else current?.stdin?.end();
      } catch { /* Already gone. */ }
    },
  };
}
