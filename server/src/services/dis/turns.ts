/**
 * A document is held in memory several times over while it is sent, and its
 * copy and message go the same way as everybody's filings. So few at a time,
 * for the whole server; who waits holds no file yet.
 */
import { outcome, Refused } from './outcome.js';

export function turns(atOnce: number, waitMs: number): <T>(run: () => Promise<T>) => Promise<T> {
  let busy = 0;
  const line: Array<() => void> = [];
  return async (run) => {
    if (busy < atOnce) busy += 1;
    else {
      await new Promise<void>((go, giveUp) => {
        const mine = () => { clearTimeout(timer); go(); };
        const timer = setTimeout(() => {
          line.splice(line.indexOf(mine), 1);
          giveUp(new Refused(outcome(503, 'DIS_BUSY', 'Other documents are being handled right now. Nothing was sent. Try again in a minute.')));
        }, waitMs);
        line.push(mine);
      });
    }
    try {
      return await run();
    } finally {
      // The place goes to who waits longest.
      const next = line.shift();
      if (next) next();
      else busy -= 1;
    }
  };
}

export const toSend = turns(1, 20_000);
export const toLookAt = turns(2, 10_000);
