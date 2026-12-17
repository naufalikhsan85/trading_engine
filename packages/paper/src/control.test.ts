import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyAction, emptyControl, readAck, readControl, writeAck, writeControl } from './control.js';

describe('control', () => {
  it('pause/resume toggle, tick sets an id, flatten also pauses', () => {
    let c = emptyControl();
    c = applyAction(c, 'pause', 1, 'ops', 'x');
    expect(c.paused).toBe(true);
    c = applyAction(c, 'resume', 2, 'ops', 'x');
    expect(c.paused).toBe(false);
    c = applyAction(c, 'tick', 3, 'ops', 'tick-1');
    expect(c.tickRequestId).toBe('tick-1');
    c = applyAction(c, 'flatten', 4, 'ops', 'flat-1');
    expect(c.flattenRequestId).toBe('flat-1');
    expect(c.paused).toBe(true);
    expect(c.log.map((l) => l.action)).toEqual(['pause', 'resume', 'tick', 'flatten']);
  });
  it('keeps only the last 30 log entries', () => {
    let c = emptyControl();
    for (let i = 0; i < 40; i++) c = applyAction(c, 'pause', i, 'ops', String(i));
    expect(c.log).toHaveLength(30);
    expect(c.log[0]!.at).toBe(10);
  });
  it('round-trips through files and falls back to defaults when missing or corrupt', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctl-'));
    expect(readControl(dir)).toEqual(emptyControl());
    writeControl(dir, applyAction(emptyControl(), 'pause', 5, 'ops', 'a'));
    expect(readControl(dir).paused).toBe(true);
    writeAck(dir, { handledTick: 't', handledFlatten: null, last: null });
    expect(readAck(dir).handledTick).toBe('t');
    fs.writeFileSync(path.join(dir, 'control.json'), '{broken');
    expect(readControl(dir)).toEqual(emptyControl());
  });
});
