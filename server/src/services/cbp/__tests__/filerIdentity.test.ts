/**
 * Filer identity (native go-live Phase 2; audit BNA-01, FNA-04): the org's
 * CBP config is the only source of who files. Clients can never file
 * entries under Sigma's S7P or another org's code, and nothing transmits
 * under a client code until their CBP client rep has approved our queue.
 */
import { describe, it, expect } from 'vitest';
import { resolveIsfFiler, resolveInbondFiler, resolveAirAmsFiler, checkEntryFiler, SIGMA_FILER_CODE } from '../filerIdentity.js';
import { computeEntryCheckDigit } from '../../../abi-engine/ae/checkDigit.js';

const approved = { filerCode: 'ABC', isfFilerModeDefault: 'CLIENT', serviceCenterApprovedAt: new Date('2026-10-01'), inbondApprovedAt: null as Date | null };
const entry = (filer: string, seq: string) => `${filer}-${seq}-${computeEntryCheckDigit(filer, seq)}`;

describe('resolveIsfFiler', () => {
  it('files under S7P when Sigma is the ISF filer, with no client approval needed', () => {
    expect(resolveIsfFiler(null, 'SIGMA')).toEqual({ ok: true, filerCode: SIGMA_FILER_CODE, mode: 'SIGMA' });
  });

  it('defaults to Sigma for an org with no CBP setup', () => {
    expect(resolveIsfFiler(null, null)).toMatchObject({ ok: true, filerCode: 'S7P', mode: 'SIGMA' });
  });

  it('files under the client code when the rep approved our queue', () => {
    expect(resolveIsfFiler(approved, null)).toEqual({ ok: true, filerCode: 'ABC', mode: 'CLIENT' });
  });

  it('a per-filing choice overrides the org default', () => {
    expect(resolveIsfFiler(approved, 'SIGMA')).toMatchObject({ filerCode: 'S7P' });
  });

  it('refuses CLIENT mode without a filer code or without approval', () => {
    expect(resolveIsfFiler({ ...approved, filerCode: null }, 'CLIENT')).toMatchObject({ ok: false, code: 'CBP_SETUP_INCOMPLETE' });
    expect(resolveIsfFiler({ ...approved, serviceCenterApprovedAt: null }, 'CLIENT')).toMatchObject({ ok: false, code: 'SERVICE_CENTER_NOT_APPROVED' });
  });
});

// CBP approves in-bond on its own: a client approved for entries is not approved for in-bond, or the other way round.
describe('resolveInbondFiler', () => {
  const inbond = { ...approved, inbondApprovedAt: new Date('2027-01-01') };

  it('files under the client code once the rep approved us for in-bond', () => {
    expect(resolveInbondFiler(inbond)).toEqual({ ok: true, filerCode: 'ABC' });
  });

  it('refuses a client approved only for entries and ISF', () => {
    const refusal = resolveInbondFiler(approved);
    expect(refusal).toMatchObject({ ok: false, code: 'INBOND_NOT_APPROVED' });
    expect(refusal).toHaveProperty('message', expect.stringContaining('in-bond'));
  });

  it('does not need the approval for entries, and does not give it', () => {
    const only = { ...inbond, serviceCenterApprovedAt: null };
    expect(resolveInbondFiler(only)).toMatchObject({ ok: true });
    expect(checkEntryFiler(only, entry('ABC', '1234567'))).toMatchObject({ ok: false, code: 'SERVICE_CENTER_NOT_APPROVED' });
    expect(resolveIsfFiler(only, 'CLIENT')).toMatchObject({ ok: false, code: 'SERVICE_CENTER_NOT_APPROVED' });
  });

  it('refuses a client with no filer code', () => {
    expect(resolveInbondFiler({ ...inbond, filerCode: null })).toMatchObject({ ok: false, code: 'CBP_SETUP_INCOMPLETE' });
    expect(resolveInbondFiler(null)).toMatchObject({ ok: false, code: 'CBP_SETUP_INCOMPLETE' });
  });
});

describe('checkEntryFiler', () => {
  it('accepts an entry number under the org code with a valid check digit', () => {
    expect(checkEntryFiler(approved, entry('ABC', '1234567'))).toEqual({ ok: true, filerCode: 'ABC' });
    expect(checkEntryFiler(approved, entry('ABC', '1234567').replace(/-/g, ''))).toMatchObject({ ok: true });
  });

  it('refuses another filer code, including S7P', () => {
    expect(checkEntryFiler(approved, entry('S7P', '1234567'))).toMatchObject({ ok: false, code: 'ENTRY_FILER_MISMATCH' });
    expect(checkEntryFiler(approved, entry('XYZ', '1234567'))).toMatchObject({ ok: false, code: 'ENTRY_FILER_MISMATCH' });
  });

  it('refuses a bad check digit', () => {
    const good = entry('ABC', '1234567');
    const bad = good.slice(0, -1) + String((Number(good.slice(-1)) + 1) % 10);
    expect(checkEntryFiler(approved, bad)).toMatchObject({ ok: false, code: 'ENTRY_CHECK_DIGIT' });
  });

  it('refuses entries without a filer code or approval', () => {
    expect(checkEntryFiler(null, entry('ABC', '1234567'))).toMatchObject({ ok: false, code: 'CBP_SETUP_INCOMPLETE' });
    expect(checkEntryFiler({ ...approved, serviceCenterApprovedAt: null }, entry('ABC', '1234567'))).toMatchObject({ ok: false, code: 'SERVICE_CENTER_NOT_APPROVED' });
  });
});

/**
 * S7P on a client org is for testing against CBP's certification system only.
 * This is the guard at send time: a row saved on a test server and copied to
 * production, or edited by hand, still can't file.
 */
describe('a client org set up with S7P', () => {
  const s7p = { ...approved, inbondApprovedAt: new Date('2027-01-01'), filerCode: 'S7P', gateway: 'NATIVE' };
  const number = entry('S7P', '1234567');
  const CERT = { transport: 'mqipt', environment: 'CERT' } as const;

  it('files entries, ISFs and in-bonds on a server connected to CERT', () => {
    expect(checkEntryFiler(s7p, number, CERT)).toEqual({ ok: true, filerCode: 'S7P' });
    expect(resolveIsfFiler(s7p, 'CLIENT', CERT)).toEqual({ ok: true, filerCode: 'S7P', mode: 'CLIENT' });
    expect(resolveInbondFiler(s7p, CERT)).toEqual({ ok: true, filerCode: 'S7P' });
  });

  it.each([
    ['production', { transport: 'mqipt', environment: 'PROD' }],
    ['no declared environment', { transport: 'mqipt', environment: 'NONE' }],
    ['the mock, even labelled CERT', { transport: 'mock', environment: 'CERT' }],
    ['the mock', { transport: 'mock', environment: 'NONE' }],
    ['the server default', undefined],
  ] as const)('is refused on %s', (_name, traffic) => {
    const refused = { ok: false, code: 'FILER_CODE_NOT_ALLOWED' };
    expect(checkEntryFiler(s7p, number, traffic)).toMatchObject(refused);
    expect(resolveIsfFiler(s7p, 'CLIENT', traffic)).toMatchObject(refused);
    expect(resolveInbondFiler(s7p, traffic)).toMatchObject(refused);
  });

  it('is refused through the fallback gateway, which does not go to CERT', () => {
    expect(checkEntryFiler({ ...s7p, gateway: 'CC' }, number, CERT)).toMatchObject({ ok: false, code: 'FILER_CODE_NOT_ALLOWED' });
  });

  it('still needs the approval date on CERT', () => {
    expect(checkEntryFiler({ ...s7p, serviceCenterApprovedAt: null }, number, CERT)).toMatchObject({ ok: false, code: 'SERVICE_CENTER_NOT_APPROVED' });
  });

  it('never files air house bills, on any system', () => {
    expect(resolveAirAmsFiler(s7p, CERT)).toMatchObject({ ok: false, code: 'FILER_CODE_NOT_ALLOWED' });
  });

  it('leaves Sigma as ISF filer alone in production', () => {
    expect(resolveIsfFiler(s7p, 'SIGMA', { transport: 'mqipt', environment: 'PROD' })).toMatchObject({ ok: true, filerCode: 'S7P' });
  });
});
