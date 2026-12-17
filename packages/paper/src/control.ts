import fs from 'node:fs';
import path from 'node:path';

/**
 * Operator controls for the PAPER account. The dashboard writes `control.json` (requests); the daemon writes
 * `ack.json` (what it has handled), so the two processes never write the same file. No control can place an
 * order outside the paper venue, and none can resume trading by itself: `flatten` also pauses new entries.
 */
export type ControlAction = 'pause' | 'resume' | 'tick' | 'flatten';
export const CONTROL_ACTIONS: readonly ControlAction[] = ['pause', 'resume', 'tick', 'flatten'];

export interface ControlLogEntry {
  at: number;
  action: ControlAction;
  by: string;
}

export interface ControlFile {
  /** true = no NEW entries (exits and stops keep working). */
  paused: boolean;
  /** Changes on every "run tick now" request; the daemon compares it with its ack. */
  tickRequestId: string | null;
  /** Changes on every "close all positions" request. */
  flattenRequestId: string | null;
  log: ControlLogEntry[];
}

export interface AckFile {
  handledTick: string | null;
  handledFlatten: string | null;
  last: { at: number; kind: string; result: string } | null;
}

export const emptyControl = (): ControlFile => ({ paused: false, tickRequestId: null, flattenRequestId: null, log: [] });
export const emptyAck = (): AckFile => ({ handledTick: null, handledFlatten: null, last: null });

function readJson<T>(file: string, fallback: () => T): T {
  try {
    return { ...fallback(), ...(JSON.parse(fs.readFileSync(file, 'utf8')) as object) } as T;
  } catch {
    return fallback();
  }
}

function writeAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

export const readControl = (dir: string): ControlFile => readJson(`${dir}/control.json`, emptyControl);
export const writeControl = (dir: string, c: ControlFile): void => writeAtomic(`${dir}/control.json`, c);
export const readAck = (dir: string): AckFile => readJson(`${dir}/ack.json`, emptyAck);
export const writeAck = (dir: string, a: AckFile): void => writeAtomic(`${dir}/ack.json`, a);

/** Pure: the control file after `action`. `id` must be unique per request (used for tick/flatten). */
export function applyAction(c: ControlFile, action: ControlAction, now: number, by: string, id: string): ControlFile {
  const next: ControlFile = { ...c, log: [...c.log, { at: now, action, by }].slice(-30) };
  if (action === 'pause') next.paused = true;
  else if (action === 'resume') next.paused = false;
  else if (action === 'tick') next.tickRequestId = id;
  else {
    next.flattenRequestId = id;
    next.paused = true; // never re-enter on the next bar right after an operator closed everything
  }
  return next;
}
