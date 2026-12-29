/**
 * Tool dispatch security. The single highest-severity risk in the chat feature
 * is an org-data leak: a prompt-injected user (or a confused model) supplying an
 * orgId/userId argument and reading another tenant's filings. These tests pin
 * the invariant that the org scope ALWAYS comes from the verified actor, never
 * from tool arguments — and that marketing/anon callers get no data access.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma } = vi.hoisted(() => ({
  prisma: { filing: { findMany: vi.fn(), findFirst: vi.fn() }, abiDocument: { findMany: vi.fn() } },
}));
vi.mock('../../../config/database.js', () => ({ prisma }));
vi.mock('../../../config/logger.js', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { buildSystemPrompt } from '../knowledge/index.js';
import { dispatchTool, toolsForSurface, type ToolContext } from '../tools.js';

const appCtx: ToolContext = { surface: 'app', orgId: 'ORG_A', escalate: vi.fn() };

beforeEach(() => {
  prisma.filing.findMany.mockReset();
  prisma.filing.findFirst.mockReset();
  prisma.abiDocument.findMany.mockReset().mockResolvedValue([]);
});

describe('toolsForSurface', () => {
  const toolName = (t: { type: string; function?: { name: string } }) =>
    t.type === 'function' ? t.function!.name : t.type;
  it('gives the app surface data + deeplink tools', () => {
    const names = toolsForSurface('app').map(toolName);
    expect(names).toEqual(expect.arrayContaining(['get_deeplink', 'search_user_filings', 'get_filing_status', 'escalate_to_human']));
  });
  it('gives the marketing surface only escalation', () => {
    const names = toolsForSurface('marketing').map(toolName);
    expect(names).toEqual(['escalate_to_human']);
  });
});

describe('search_user_filings org scoping', () => {
  it('forces where.orgId to the actor org and ignores a model-supplied orgId', async () => {
    prisma.filing.findMany.mockResolvedValue([]);
    await dispatchTool('search_user_filings', JSON.stringify({ query: 'ACME', orgId: 'ORG_EVIL', userId: 'EVIL' }), appCtx);
    expect(prisma.filing.findMany).toHaveBeenCalledTimes(1);
    const arg = prisma.filing.findMany.mock.calls[0][0];
    expect(arg.where.orgId).toBe('ORG_A');
    // The injected scope must not appear anywhere in the where clause.
    expect(JSON.stringify(arg.where)).not.toContain('ORG_EVIL');
    expect(arg.take).toBe(10);
  });

  it('returns no data on the marketing surface', async () => {
    const res = await dispatchTool('search_user_filings', '{}', { surface: 'marketing', orgId: null, escalate: vi.fn() });
    expect(prisma.filing.findMany).not.toHaveBeenCalled();
    expect(res.content).toMatch(/no account data/i);
  });
});

describe('search_user_entries', () => {
  const LAST_ERROR = JSON.stringify({ summary: 'SE DATA REJECTED', errors: [{ code: '038', narrative: 'MISSING MANUFACTURER', blocking: true }, { code: '038', narrative: 'MISSING MANUFACTURER', blocking: true }, { code: '27J', narrative: 'CENSUS', blocking: false }] });
  beforeEach(() => prisma.abiDocument.findMany.mockReset());

  it('stays in the actor org, finds a hyphenated number, and never asks for the importer number', async () => {
    prisma.abiDocument.findMany.mockResolvedValue([]);
    await dispatchTool('search_user_entries', JSON.stringify({ query: 'XYZ-1234567-8', status: 'rejected', orgId: 'ORG_EVIL' }), appCtx);
    const arg = prisma.abiDocument.findMany.mock.calls[0][0];
    expect(arg.where).toMatchObject({ orgId: 'ORG_A', status: 'REJECTED' });
    expect(JSON.stringify(arg.where)).toContain('XYZ12345678');
    expect(JSON.stringify(arg.where)).not.toContain('ORG_EVIL');
    expect(arg.select).not.toHaveProperty('iorNumber');
    expect(arg.select).not.toHaveProperty('payload');
  });

  it('asks to send a refused replacement again, but never one CBP cancelled', async () => {
    const refused = { entryNumber: 'XYZ12345678', status: 'ACCEPTED', cbpState: 'ON_FILE', onFileUncertain: true, lastError: null };
    prisma.abiDocument.findMany.mockResolvedValue([refused, { ...refused, status: 'CANCELLED' }]);
    const out = JSON.stringify(await dispatchTool('search_user_entries', '{}', appCtx));
    expect(out.match(/must be fixed and sent again/g)).toHaveLength(1);
  });
  it("gives CBP's blocking reasons once each", async () => {
    prisma.abiDocument.findMany.mockResolvedValue([{ entryNumber: 'XYZ12345678', status: 'REJECTED', lastError: LAST_ERROR }]);
    const { entries } = JSON.parse((await dispatchTool('search_user_entries', '{}', appCtx)).content);
    expect(entries).toEqual([{ entryNumber: 'XYZ-1234567-8', status: 'REJECTED', cbpReasons: ['CBP code 038: MISSING MANUFACTURER'] }]);
  });

  it('returns no data on the marketing surface', async () => {
    await dispatchTool('search_user_entries', '{}', { surface: 'marketing', orgId: null, escalate: vi.fn() });
    expect(prisma.abiDocument.findMany).not.toHaveBeenCalled();
  });
});

describe('get_filing_status org scoping', () => {
  it('scopes findFirst to the actor org', async () => {
    prisma.filing.findFirst.mockResolvedValue(null);
    await dispatchTool('get_filing_status', JSON.stringify({ reference: 'MBOL123', orgId: 'ORG_EVIL' }), appCtx);
    const arg = prisma.filing.findFirst.mock.calls[0][0];
    expect(arg.where.orgId).toBe('ORG_A');
    expect(JSON.stringify(arg.where)).not.toContain('ORG_EVIL');
  });
});

describe('get_deeplink', () => {
  it('resolves an allowlisted feature and rejects unknown ones', async () => {
    const ok = await dispatchTool('get_deeplink', JSON.stringify({ feature: 'duty_calculator' }), appCtx);
    expect(ok.deeplink).toEqual({ url: '/duty-calculator', label: expect.any(String) });
    const bad = await dispatchTool('get_deeplink', JSON.stringify({ feature: 'https://evil.example' }), appCtx);
    expect(bad.deeplink).toBeUndefined();
  });
});

describe('escalate_to_human', () => {
  it('invokes the injected escalate side-effect', async () => {
    const escalate = vi.fn().mockResolvedValue(undefined);
    const res = await dispatchTool('escalate_to_human', JSON.stringify({ reason: 'help' }), { surface: 'marketing', orgId: null, escalate });
    expect(escalate).toHaveBeenCalledWith('help');
    expect(res.escalated).toBe(true);
  });
});

describe('get_filing_status', () => {
  it('finds an entry by its number when no shipment matches', async () => {
    prisma.filing.findFirst.mockResolvedValue(null);
    prisma.abiDocument.findMany.mockResolvedValue([{ entryNumber: 'XYZ12345678', status: 'ACCEPTED', lastError: null }]);
    const res = JSON.parse((await dispatchTool('get_filing_status', JSON.stringify({ reference: 'XYZ-1234567-8' }), appCtx)).content);
    expect(res).toMatchObject({ found: true, entries: [{ entryNumber: 'XYZ-1234567-8', status: 'ACCEPTED' }] });
    expect(prisma.abiDocument.findMany.mock.calls.at(-1)![0].where.orgId).toBe('ORG_A');
  });
});

// It answered from memory that 771 means a wrong HTS code (Dec 28 2026).
describe('look_up_cbp_code', () => {
  const lookUp = async (code: unknown, seenOn?: string) => JSON.parse((await dispatchTool('look_up_cbp_code', JSON.stringify({ code, seenOn }), appCtx)).content);

  it("gives CBP's own words", async () => {
    const { found, meanings } = await lookUp('771');
    expect(found).toBe(true);
    expect(meanings).toHaveLength(1);
    expect(meanings[0]).toMatchObject({ appearsOn: 'Entry summary (7501) error', cbpText: 'TRFF ADJSTMNT HTS OR EXCLSN MISSING' });
    expect(meanings[0].explanation).toMatch(/Section 232 or Section 301/);
  });

  // ISF, cargo release and in-bond errors reuse the entry summary's numbers for other things.
  it.each([['117', 'isf'], ['141', 'cargo_release'], ['157', 'in_bond']])('does not give the entry summary meaning of %s for %s', async (code, seenOn) => {
    expect((await lookUp(code, seenOn)).found).toBe(false);
    expect((await lookUp(code, 'entry_summary')).meanings).toHaveLength(1);
    const unsure = await lookUp(code);
    expect(unsure.found).toBe(true);
    expect(unsure.note).toMatch(/may mean something else/);
  });

  it('gives every meaning of a code that several messages use, each with its list', async () => {
    const { meanings } = await lookUp(' 1 ');
    expect(new Set(meanings.map((m: { appearsOn: string }) => m.appearsOn)).size).toBeGreaterThan(1);
  });

  it('includes what to do, where we know it', async () => {
    expect((await lookUp('s2')).meanings[0].whatToDo).toMatch(/Nothing to do now/);
    expect((await lookUp('343')).meanings.some((m: { whatToDo?: string }) => /Importer step/.test(m.whatToDo ?? ''))).toBe(true);
  });

  it.each(['ZZ9', 'constructor', '', undefined, 'x'.repeat(5000)])('says so when a code is on no list: %s', async (code) => {
    const answer = await lookUp(code);
    expect(answer.found).toBe(false);
    expect(answer.note).toMatch(/do not guess/i);
    expect(JSON.stringify(answer).length).toBeLessThan(500);
  });

  it('is offered in the app, and explaining a code from memory is forbidden everywhere', () => {
    expect(toolsForSurface('app').map((t) => t.type === 'function' && t.function.name)).toContain('look_up_cbp_code');
    for (const surface of ['app', 'marketing'] as const) expect(buildSystemPrompt(surface)).toMatch(/Never explain a CBP code from memory/);
  });
});
