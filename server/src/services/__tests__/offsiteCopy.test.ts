import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFakeStorage, type Fault } from '../../__dbtests__/fakeStorage.js';
import { createOffsiteCopy, offsiteCopyOn, OffsiteCopyError, type CopyNumbers, type OffsiteCopyConfig } from '../offsiteCopy.js';

let storage: Awaited<ReturnType<typeof startFakeStorage>>;
let state: { number: number; maybeStored: boolean; skippedOne: boolean; restored: boolean };
const onFailure = vi.fn();
const numbers: CopyNumbers = {
  start: async () => { const before = { ...state }; if (!state.restored) state.maybeStored = true; return before; },
  used: async (n, skipped) => { state.number = n + 1; state.maybeStored = false; state.skippedOne = skipped; },
  refused: async (maybeStored) => { state.maybeStored = maybeStored; },
  restored: async () => { state.restored = true; },
  isRestored: async () => state.restored,
};
const make = (over: Partial<OffsiteCopyConfig> = {}) => createOffsiteCopy({ ...storage.config, ...over }, { numbers, onFailure, timeoutMs: 300 });

beforeEach(async () => { storage = await startFakeStorage(); state = { number: 1, maybeStored: false, skippedOne: false, restored: false }; onFailure.mockReset(); });
afterEach(() => storage.stop());

describe('saving a copy', () => {
  it('adds an encrypted file under the next number', async () => {
    await make()('sent', { wireText: 'A3001 SECRET', entryNumber: 'S7P-0000001-4' });
    expect([...storage.files.keys()]).toEqual(['/nightly/test/log/0000000001.gpg']);
    expect(storage.files.values().next().value!.toString('latin1')).not.toContain('SECRET');
    expect(await storage.copies()).toEqual([expect.objectContaining({ kind: 'sent', number: 1, wireText: 'A3001 SECRET', entryNumber: 'S7P-0000001-4', savedAt: expect.any(String) })]);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('can be opened with gpg, as the nightly backup is', async () => {
    try { execFileSync('gpg', ['--version'], { stdio: 'ignore' }); } catch { return; }
    const home = mkdtempSync(join(tmpdir(), 'oc-'));
    try {
      const gpg = (...args: string[]) => execFileSync('gpg', ['--homedir', home, '--batch', '--quiet', ...args], { stdio: 'pipe' }); // what gpg says is part of the error
      // A key made by gpg, as the real one is: gpg 2.4.8 on Ubuntu 26.04 refuses the secret keys openpgp makes.
      gpg('--passphrase', '', '--quick-gen-key', 'test', 'default', 'default', 'never');
      await make({ publicKey: gpg('--armor', '--export', 'test').toString('base64') })('received', { text: 'Ünïcode' });
      writeFileSync(join(home, 'copy'), storage.files.values().next().value!);
      expect(JSON.parse(gpg('--decrypt', join(home, 'copy')).toString())).toMatchObject({ kind: 'received', text: 'Ünïcode' });
    } finally {
      try { execFileSync('gpgconf', ['--homedir', home, '--kill', 'all'], { stdio: 'ignore' }); } catch { /* not running */ }
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000); // starts a real gpg

  it('tries once more when the storage does not answer well', async () => {
    storage.faults.push('down');
    await make()('sent', {});
    expect([...storage.files.keys()]).toEqual(['/nightly/test/log/0000000001.gpg']);
  });

  it('does not take its own stored but unconfirmed copy for a restored database', async () => {
    storage.faults.push('stores-then-drops');
    await make()('sent', {});
    storage.faults.push('ok', 'stores-then-drops'); // and again later, after one that went well
    await make()('sent', {});
    await make()('sent', {});
    expect(storage.files.size).toBe(5);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('does nothing when switched off', async () => {
    await make({ on: false })('sent', {});
    expect(storage.requests).toEqual([]);
  });
});

describe('a copy that cannot be saved', () => {
  it.each([
    ['the storage stays down', () => { storage.faults.push('down', 'down'); }, {}],
    ['the storage never answers', () => { storage.faults.push('silent', 'silent'); }, {}],
    ['the token is refused', () => {}, { token: 'sig=wrong' }],
    ['the settings are missing', () => {}, { url: '' }],
    ['the address is not one', () => {}, { url: 'not an address' }],
    ['the public key is not one', () => {}, { publicKey: 'bm9wZQ==' }],
  ])('is an error when %s, and staff are told without the token', async (_why, arrange, over) => {
    arrange();
    const err = await make(over)('sent', { wireText: 'PRIVATE' }).catch((e) => e);
    expect(err).toBeInstanceOf(OffsiteCopyError);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([err.message, err.reason, onFailure.mock.calls])).not.toMatch(/sig=|PRIVATE/);
    expect(storage.files.size).toBe(0);
  });

  it('asks once, not twice, when the token is refused', async () => {
    await make({ token: 'sig=wrong' })('sent', {}).catch(() => {});
    expect(storage.requests).toHaveLength(1);
  });
});

describe('a database restored from an older backup', () => {
  /** The storage holds 1 to 5; this database only knows of 2. */
  const restore = async () => {
    const copy = make();
    for (let i = 0; i < 5; i++) await copy('sent', {});
    state = { number: 3, maybeStored: false, skippedOne: false, restored: false };
  };

  it('stays refused, however often it is tried and after a restart', async () => {
    await restore();
    for (let i = 0; i < 4; i++) await expect(make()('sent', {})).rejects.toMatchObject({ restored: true });
    expect(storage.files.size).toBe(5);
  });

  it('is still noticed after any number of other failures', async () => {
    await restore();
    const refused = make({ token: 'sig=wrong' });
    for (let i = 0; i < 10; i++) await refused('sent', {}).catch(() => {});
    storage.faults.push(...Array<Fault>(12).fill('down'));
    for (let i = 0; i < 6; i++) await make()('sent', {}).catch(() => {});
    expect(storage.faults).toHaveLength(0);
    await expect(make()('sent', {})).rejects.toMatchObject({ restored: true });
    expect(storage.files.size).toBe(5);
  });

  it('is noticed after a refusal, even when only one copy is newer', async () => {
    await restore();
    state.number = 5;
    await make({ token: 'sig=wrong' })('sent', {}).catch(() => {});
    await expect(make()('sent', {})).rejects.toMatchObject({ restored: true });
  });

  it('does not ask the storage again once it is known', async () => {
    await restore();
    await make()('sent', {}).catch(() => {});
    const asked = storage.requests.length;
    await make()('sent', {}).catch(() => {});
    expect(storage.requests).toHaveLength(asked);
  });

  it('is noticed on a connection that fails every other time', async () => {
    await restore();
    for (let i = 0; i < 6; i++) {
      storage.faults.push('down', 'ok', 'down', 'ok');
      await make()('sent', {}).catch(() => {});
    }
    expect(state.restored).toBe(true);
    expect(storage.files.size).toBe(5);
  });

  it('stays refused when the copies are then switched off', async () => {
    await restore();
    await make()('sent', {}).catch(() => {});
    await expect(make({ on: false, switchedOff: true })('sent', {})).rejects.toMatchObject({ restored: true });
    state.restored = false;
    await make({ on: false, switchedOff: true })('sent', {});
  });

  it('is noticed when several copies are saved at once', async () => {
    await restore();
    const copy = make();
    for (let round = 0; round < 4; round++) {
      const all = await Promise.allSettled([1, 2, 3].map(() => copy('sent', {})));
      expect(all.every((r) => r.status === 'rejected')).toBe(true);
    }
    expect(storage.files.size).toBe(5);
  });
});

describe('several copies at once', () => {
  it('get a number each', async () => {
    const copy = make();
    await Promise.all(Array.from({ length: 6 }, (_, i) => copy('sent', { i })));
    expect((await storage.copies()).map((c) => [c.number, c.i])).toEqual([[1, 0], [2, 1], [3, 2], [4, 3], [5, 4], [6, 5]]);
  });

  it('do not each wait for a storage that does not answer', async () => {
    storage.faults.push('silent', 'silent');
    const copy = make();
    const all = await Promise.allSettled([1, 2, 3].map(() => copy('sent', {})));
    expect(all.every((r) => r.status === 'rejected')).toBe(true);
    expect(storage.requests).toHaveLength(2);
    await copy('sent', {}); // and the next one tries again
    expect(storage.files.size).toBe(1);
  });
});

describe('what a customer reads', () => {
  it('only promises that waiting helps when it can', () => {
    expect(new OffsiteCopyError('x').forCustomer('Nothing was sent to CBP')).toContain('try again in a few minutes');
    expect(new OffsiteCopyError('x', true).forCustomer('Nothing was sent to CBP')).toContain('trying again will not help');
  });
});

describe('whether copies are made', () => {
  it.each([
    [undefined, 'mqipt', 'PROD', true],
    [undefined, 'mqipt', 'CERT', false],
    [undefined, 'mock', 'PROD', false],
    ['off', 'mqipt', 'PROD', false],
    ['on', 'mqipt', 'CERT', true],
  ] as const)('OFFSITE_COPY=%s on %s %s: %s', (setting, transport, environment, on) => {
    expect(offsiteCopyOn(setting, { transport, environment })).toBe(on);
  });
});
