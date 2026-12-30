/**
 * Agency (PGA) status from CBP's SO and UC notifications (FDA PGA spec,
 * "FDA status in the inbox"): stored once per grouping, current per line by
 * action time, labelled only from CBP's code table, and the filer told when
 * the agency needs them.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, notify } = vi.hoisted(() => ({
  prisma: {
    abiDocument: { findUnique: vi.fn(), update: vi.fn() },
    pgaStatusEvent: { create: vi.fn(), findMany: vi.fn() },
  },
  notify: vi.fn(),
}));
vi.mock('../../../config/database.js', () => ({ prisma }));
vi.mock('../../notifications.js', () => ({ notifyOrThrow: notify }));

import { writeRecord } from '../../../abi-engine/records/codec.js';
import { buildBatch } from '../../../abi-engine/envelope/batch.js';
import { SO10, SO70, SO71, SO72 } from '../../../abi-engine/cargoRelease/recordDefs.js';
import { UC_E1, UC_SO70, UC_SO72 } from '../../../abi-engine/apps/uc/recordDefs.js';
import { summarizeResponse } from '../responses.js';
import { actionInstant, currentByLine, FDA_ITACS_URL, pgaGroupsFrom, pgaStatusView, pgaTimeline, recordPgaStatuses, summarize } from '../pgaStatus.js';

const batch = (appId: string, lines: string[]) =>
  buildBatch({ sender: { siteCode: '2704', idCode: 'S7P', password: 'X' }, appId, blocks: [{ port: '2704', filerCode: 'S7P', transactionLines: lines }] });

const so70 = (time: string, line: string, reason = '', over: Record<string, string> = {}) =>
  writeRecord(SO70, {
    governmentAgencyCode: 'FDA', governmentAgencyProgramCode: 'COS', statusActionDate: '121826', statusActionTime: time,
    lineLevelStatusCode: line, statusReasonCode: reason, beginningCbpLine: '001', beginningPgaLine: '001',
    endingCbpLine: '001', endingPgaLine: '001', pgaProcessingGroupVersion: '04', ...over,
  });

const SO = batch('SO', [
  writeRecord(SO10, { districtPortOfEntry: '2704', entryFilerCode: 'S7P', entryNumber: '12345670', entryTypeCode: '01', importerOfRecordNumber: '26-164751100' }),
  so70('0919', '01'),
  so70('1402', '10', '', { documentTypeCode: '952' }),
  writeRecord(SO71, { referenceQualifier1: '01', referenceNumber1: '123456789012', receiptDate: '121826', receiptTime: '140200', subReasonCode1: '188' }),
  writeRecord(SO72, { commentsToTrade: 'SUBMIT LABELS VIA ITACS' }),
]);

const UC = batch('UC', [
  writeRecord(UC_E1, { dispositionTypeCode: 'P', sourceOfActionCode: '2', importSpecialistTeam: '110', dateOfAction: '121926', entryFilerCode: 'S7P', entryNumber: '12345670' }),
  writeRecord(UC_SO70, {
    governmentAgencyCode: 'FDA', governmentAgencyProgramCode: 'COS', statusActionDate: '121926', statusActionTime: '0830',
    pgaLineLevelStatusCode: '07', beginningCbpLine: '001', beginningPgaLine: '001', endingCbpLine: '001', endingPgaLine: '001', pgaProcessingGroupVersion: '04',
  }),
  writeRecord(UC_SO72, { commentsToTrade: 'MAY PROCEED' }),
]);

beforeEach(() => {
  vi.clearAllMocks();
  prisma.abiDocument.findUnique.mockResolvedValue({ id: 'doc-1', orgId: 'org-1', entryNumber: 'S7P-1234567-0', mbolNumber: null });
  let n = 0;
  prisma.pgaStatusEvent.create.mockImplementation(async ({ data }) => ({ id: `ev-${++n}`, ...data }));
});

describe('reading SO and UC', () => {
  it('reads each SO70 grouping with its SO71 details and SO72 comments', () => {
    const groups = pgaGroupsFrom('SO', SO);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ entryNumber: 'S7P12345670', agencyCode: 'FDA', programCode: 'COS', lineStatusCode: '01', cbpLineStart: 1, pgaLineStart: 1, details: [], comments: [] });
    expect(groups[1]).toMatchObject({
      lineStatusCode: '10', documentTypeCode: '952',
      details: [{ qualifier: '01', number: '123456789012', subReasonCodes: ['188'] }],
      comments: ['SUBMIT LABELS VIA ITACS'],
    });
  });

  it('reads the same groupings from a UC', () => {
    expect(pgaGroupsFrom('UC', UC)).toEqual([expect.objectContaining({ entryNumber: 'S7P12345670', lineStatusCode: '07', comments: ['MAY PROCEED'] })]);
  });

  it('has nothing for other applications', () => {
    expect(pgaGroupsFrom('AX', SO)).toEqual([]);
  });

  it('gives SO and UC the entry number they speak for, and no verdict', () => {
    expect(summarizeResponse('SO', SO)).toMatchObject({ verdict: 'INFO', keys: { entryNumber: 'S7P12345670' } });
    expect(summarizeResponse('UC', UC)).toMatchObject({ verdict: 'INFO', keys: { entryNumber: 'S7P12345670' } });
  });

  it('reads the action time, and refuses a date that is not one', () => {
    expect(actionInstant('121826', '1402')?.toISOString()).toBe('2026-12-18T14:02:00.000Z');
    expect(actionInstant('023026', '1402')).toBeUndefined();
    expect(actionInstant(undefined, '1402')).toBeUndefined();
  });
});

describe('labels', () => {
  const view = (lineStatusCode?: string, reasonCode?: string, more: Record<string, string> = {}) =>
    pgaStatusView({ agencyCode: 'FDA', lineStatusCode, reasonCode, ...more });

  it.each([
    ['01', undefined, 'Under FDA review', 'review'],
    ['07', undefined, 'FDA: may proceed', 'proceed'],
    ['07', '23', 'Released by FDA', 'proceed'],
    ['12', undefined, 'Documents received', 'review'],
    ['11', undefined, 'Exam or sample', 'action'],
    ['13', undefined, 'Exam resolved', 'review'],
    ['02', undefined, 'FDA hold', 'action'],
    ['04', undefined, 'Rejected or refused by FDA', 'action'],
    ['07', '40', 'Rejected or refused by FDA', 'action'],
    ['08', undefined, 'Prior Notice problem', 'action'],
    ['01', '26', 'Prior Notice problem', 'action'],
    ['15', undefined, 'Document from FDA available', 'action'],
  ])('line %s reason %s is "%s" (%s)', (line, reason, label, category) => {
    expect(view(line, reason)).toMatchObject({ label, category, known: true });
  });

  it('shows the document code CBP asks for', () => {
    expect(view('10', undefined, { documentTypeCode: '952' }).label).toBe('Documents required (952)');
  });

  it('says who set a hold', () => {
    expect(view('02', undefined, { holdType: '1' }).note).toBe('Set by CBP for FDA.');
    expect(view('02', undefined, { holdType: '2' }).note).toBe('Set by FDA.');
  });

  it('never calls "may proceed" an approval', () => {
    const v = view('07');
    expect(v.note).toBe('FDA can still examine or sample the goods.');
    expect(JSON.stringify(v)).not.toMatch(/approv|clear/i);
  });

  it('shows an unknown code verbatim without interpreting it', () => {
    expect(view('99', undefined, { entryStatusText: 'SOMETHING NEW' })).toEqual({
      label: 'FDA status update 99: SOMETHING NEW', category: 'review', known: false,
    });
  });
});

describe('current status per line', () => {
  const ev = (id: string, line: string, at: string, cbpLine = 1) => ({
    id, agencyCode: 'FDA', programCode: 'COS', cbpLineStart: cbpLine, cbpLineEnd: cbpLine, pgaLineStart: 1, pgaLineEnd: 1,
    lineStatusCode: line, reasonCode: null, actionAt: new Date(at), receivedAt: new Date(),
  });

  it('is the latest by action time, whatever order CBP delivered in', () => {
    const later = ev('b', '07', '2026-12-18T14:00:00Z');
    const earlier = { ...ev('a', '01', '2026-12-18T09:00:00Z'), receivedAt: new Date(Date.now() + 1000) };
    expect(currentByLine([later, earlier]).map((e) => e.id)).toEqual(['b']);
  });

  it('keeps one per line and rolls up to the line that needs the filer', () => {
    const current = currentByLine([ev('a', '07', '2026-12-18T14:00:00Z', 1), ev('b', '10', '2026-12-18T14:00:00Z', 2)]);
    expect(current.map((e) => e.id)).toEqual(['a', 'b']);
    expect(summarize(current as never)).toEqual({ state: 'ACTION', agencies: ['FDA'] });
    expect(summarize([ev('a', '01', '2026-12-18T14:00:00Z')] as never)?.state).toBe('REVIEW');
    expect(summarize([ev('a', '07', '2026-12-18T14:00:00Z')] as never)?.state).toBe('PROCEED');
    expect(summarize([])).toBeNull();
  });
});

describe('recordPgaStatuses', () => {
  it('stores each grouping, rolls up the entry, and notifies once for a status that needs the filer', async () => {
    const stored: unknown[] = [];
    prisma.pgaStatusEvent.create.mockImplementation(async ({ data }) => {
      const row = { id: `ev-${stored.length + 1}`, receivedAt: new Date(), ...data };
      stored.push(row);
      return row;
    });
    prisma.pgaStatusEvent.findMany.mockImplementation(async () => stored);

    expect(await recordPgaStatuses({ docId: 'doc-1', inboundMessageId: 'in-1', application: 'SO', lines: SO, entryNumber: 'S7P12345670' })).toBe(2);

    expect(prisma.pgaStatusEvent.create).toHaveBeenNthCalledWith(2, {
      data: expect.objectContaining({
        orgId: 'org-1', abiDocumentId: 'doc-1', source: 'SO', lineStatusCode: '10', pnConfirmation: '123456789012',
        actionAt: new Date('2026-12-18T14:02:00Z'), comments: ['SUBMIT LABELS VIA ITACS'],
      }),
      select: { id: true },
    });
    expect(prisma.abiDocument.update).toHaveBeenCalledWith({ where: { id: 'doc-1' }, data: { pgaSummary: { state: 'ACTION', agencies: ['FDA'] } } });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'pga_status',
      title: 'Documents required (952): entry S7P-1234567-0',
      message: 'Documents required (952) on entry S7P-1234567-0, line 1. FDA: SUBMIT LABELS VIA ITACS',
      linkUrl: '/abi-documents/doc-1',
      dedupeKey: 'pga_ev-2',
    }));
  });

  it('a repeated delivery stores nothing and tells no one', async () => {
    prisma.pgaStatusEvent.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }));
    expect(await recordPgaStatuses({ docId: 'doc-1', inboundMessageId: 'in-2', application: 'SO', lines: SO })).toBe(0);
    expect(prisma.abiDocument.update).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('finishes the job when the same message is handled again after a failure half way', async () => {
    const own = { id: 'ev-1', inboundMessageId: 'in-1', agencyCode: 'FDA', programCode: 'COS', cbpLineStart: 1, cbpLineEnd: 1, pgaLineStart: 1, pgaLineEnd: 1, lineStatusCode: '10', reasonCode: null, documentTypeCode: '952', actionAt: new Date('2026-12-18T14:02:00Z'), receivedAt: new Date(), comments: [] };
    prisma.pgaStatusEvent.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }));
    prisma.pgaStatusEvent.findMany.mockImplementation(async () => [own]);
    await recordPgaStatuses({ docId: 'doc-1', inboundMessageId: 'in-1', application: 'SO', lines: SO });
    expect(prisma.abiDocument.update).toHaveBeenCalledWith({ where: { id: 'doc-1' }, data: { pgaSummary: { state: 'ACTION', agencies: ['FDA'] } } });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ dedupeKey: 'pga_ev-1' }));
  });

  it('builds the same dedupe key for the same grouping in another message', async () => {
    await recordPgaStatuses({ docId: 'doc-1', inboundMessageId: 'in-1', application: 'SO', lines: SO });
    await recordPgaStatuses({ docId: 'doc-1', inboundMessageId: 'in-2', application: 'SO', lines: SO });
    const keys = prisma.pgaStatusEvent.create.mock.calls.map((c) => c[0].data.dedupeKey);
    expect(keys[0]).toBe(keys[2]);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('leaves a grouping for another entry alone', async () => {
    expect(await recordPgaStatuses({ docId: 'doc-1', inboundMessageId: 'in-1', application: 'SO', lines: SO, entryNumber: 'S7P99999990' })).toBe(0);
    expect(prisma.pgaStatusEvent.create).not.toHaveBeenCalled();
  });

  it('does not notify for an older status delivered late', async () => {
    const newer = { id: 'ev-new', agencyCode: 'FDA', programCode: 'COS', cbpLineStart: 1, cbpLineEnd: 1, pgaLineStart: 1, pgaLineEnd: 1, lineStatusCode: '07', reasonCode: null, actionAt: new Date('2026-12-19T08:00:00Z'), receivedAt: new Date(), comments: [] };
    const late = { ...newer, id: 'ev-late', inboundMessageId: 'in-1', lineStatusCode: '10', actionAt: new Date('2026-12-18T14:02:00Z') };
    prisma.pgaStatusEvent.findMany.mockImplementation(async () => [newer, late]);
    await recordPgaStatuses({ docId: 'doc-1', inboundMessageId: 'in-1', application: 'SO', lines: SO });
    expect(prisma.abiDocument.update).toHaveBeenCalledWith({ where: { id: 'doc-1' }, data: { pgaSummary: { state: 'PROCEED', agencies: ['FDA'] } } });
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('pgaTimeline', () => {
  const stored = (id: string, line: string, at: string, more: Record<string, unknown> = {}) => ({
    id, orgId: 'org-1', abiDocumentId: 'doc-1', inboundMessageId: 'in-1', source: 'SO', agencyCode: 'FDA', programCode: 'COS',
    cbpLineStart: 1, cbpLineEnd: 1, pgaLineStart: 1, pgaLineEnd: 1, lineStatusCode: line, reasonCode: null, entryStatusCode: null,
    entryStatusText: null, documentTypeCode: null, holdType: null, actionAt: new Date(at), details: [], comments: [],
    pnConfirmation: null, dedupeKey: id, receivedAt: new Date(at), ...more,
  });

  it('gives each line its current status, its history newest first, and where to answer FDA', () => {
    const t = pgaTimeline([
      stored('a', '01', '2026-12-18T09:00:00Z', { pnConfirmation: '123456789012' }),
      stored('b', '10', '2026-12-18T14:00:00Z', { documentTypeCode: '952', comments: ['SUBMIT LABELS'] }),
      stored('c', '07', '2026-12-18T10:00:00Z', { cbpLineStart: 2, cbpLineEnd: 2 }),
    ] as never);
    expect(t.summary).toEqual({ state: 'ACTION', agencies: ['FDA'] });
    expect(t.lines.map((l) => [l.cbpLineStart, l.current.id])).toEqual([[1, 'b'], [2, 'c']]);
    expect(t.lines[0]).toMatchObject({ agencyName: 'FDA', pnConfirmation: '123456789012' });
    expect(t.lines[0].history.map((h) => h.id)).toEqual(['b', 'a']);
    expect(t.lines[0].current).toMatchObject({
      label: 'Documents required (952)', category: 'action', comments: ['SUBMIT LABELS'],
      answerAt: { label: 'Open FDA ITACS', url: FDA_ITACS_URL },
    });
    expect(t.lines[1].current.answerAt).toBeUndefined();
  });

  it('is empty for an entry no agency spoke about', () => {
    expect(pgaTimeline([])).toEqual({ summary: null, lines: [] });
  });
});
