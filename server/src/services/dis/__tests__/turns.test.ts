import { describe, expect, it } from 'vitest';
import { turns } from '../turns.js';

const later = () => { let done!: () => void; const wait = new Promise<void>((r) => { done = r; }); return { wait, done }; };

describe('documents take turns', () => {
  it('so many at once, the others in order, also after one that fails', async () => {
    const turn = turns(1, 1000);
    const first = later();
    const order: string[] = [];
    const a = turn(async () => { order.push('a'); await first.wait; throw new Error('broke'); });
    const b = turn(async () => { order.push('b'); });
    const c = turn(async () => { order.push('c'); });
    await Promise.resolve();
    expect(order).toEqual(['a']);
    first.done();
    await expect(a).rejects.toThrow('broke');
    await Promise.all([b, c]);
    expect(order).toEqual(['a', 'b', 'c']);
  });

  it('and who waits too long hears that nothing was sent, and holds up nobody', async () => {
    const turn = turns(1, 10);
    const first = later();
    const a = turn(() => first.wait);
    let ran = false;
    await expect(turn(async () => { ran = true; })).rejects.toMatchObject({ result: { httpStatus: 503, body: { code: 'DIS_BUSY' } } });
    first.done();
    await a;
    expect(ran).toBe(false);
    await expect(turn(async () => 'next')).resolves.toBe('next');
  });
});
