/**
 * Correlation (native go-live D3): a response tagged with our B-record user
 * data settles its transmission; untagged CBP messages (SA, SO, UC, ...)
 * match the latest transmission by ISF transaction or entry number without
 * changing its status.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma } = vi.hoisted(() => ({
  prisma: { cbpTransmission: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() }, inbondEvent: { findUnique: vi.fn() } },
}));
vi.mock('../../../config/database.js', () => ({ prisma }));
const { summary, applyIsf } = vi.hoisted(() => ({ summary: vi.fn(), applyIsf: vi.fn() }));
vi.mock('../responses.js', () => ({ summarizeResponse: summary }));
vi.mock('../isfVerdicts.js', () => ({ applyIsfVerdict: applyIsf }));
vi.mock('../entryVerdicts.js', () => ({ applyEntryVerdict: vi.fn() }));
const { inbond } = vi.hoisted(() => ({ inbond: { applyInbondVerdict: vi.fn(), applyInbondStatusNotification: vi.fn() } }));
vi.mock('../inbondVerdicts.js', () => inbond);
const { recordPga } = vi.hoisted(() => ({ recordPga: vi.fn() }));
vi.mock('../pgaStatus.js', () => ({ recordPgaStatuses: recordPga }));

import { taggedTransmissionHandler, businessKeyHandler, inbondStatusHandler } from '../transmissionHandlers.js';

const row = (tag: string | null, application = 'SN') => ({ id: 'r1', environment: 'PROD', application, userDataTag: tag, lines: ['A', 'Z'] });
const TX = { id: 't1', entityType: 'filing', entityId: 'f1', status: 'SENT', isfTransactionNumber: null, entryNumber: null };

beforeEach(() => {
  vi.clearAllMocks();
  prisma.cbpTransmission.update.mockResolvedValue({});
});

describe('taggedTransmissionHandler', () => {
  it('settles the tagged transmission with the verdict and CBP keys', async () => {
    prisma.cbpTransmission.findUnique.mockResolvedValue(TX);
    summary.mockReturnValue({ verdict: 'ACCEPTED', conditions: [], keys: { isfTransactionNumber: 'S7P-1' } });
    const m = await taggedTransmissionHandler(row('MCLABC'));
    expect(prisma.cbpTransmission.findUnique).toHaveBeenCalledWith({ where: { userDataTag: 'MCLABC' } });
    expect(prisma.cbpTransmission.update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: expect.objectContaining({ status: 'ACCEPTED', isfTransactionNumber: 'S7P-1', respondedAt: expect.any(Date) }),
    });
    expect(m).toMatchObject({ entityType: 'filing', entityId: 'f1', transmissionId: 't1' });
    expect(applyIsf).toHaveBeenCalledWith(expect.objectContaining({ filingId: 'f1', transmissionId: 't1' }));
  });

  it('ignores rows without our tag', async () => {
    expect(await taggedTransmissionHandler(row('SCENARIO 090'))).toBeNull();
    expect(await taggedTransmissionHandler(row(null))).toBeNull();
  });

  it('does not change status for an informational message', async () => {
    prisma.cbpTransmission.findUnique.mockResolvedValue(TX);
    summary.mockReturnValue({ verdict: 'INFO', conditions: [], keys: {} });
    await taggedTransmissionHandler(row('MCLABC'));
    expect(prisma.cbpTransmission.update).not.toHaveBeenCalled();
  });
});

describe('businessKeyHandler', () => {
  it('matches an ISF status advisory to the latest transmission with that ISF number', async () => {
    summary.mockReturnValue({ verdict: 'INFO', conditions: [], keys: { isfTransactionNumber: 'S7P-1' } });
    prisma.cbpTransmission.findFirst.mockResolvedValue(TX);
    const m = await businessKeyHandler(row(null, 'SA'));
    expect(prisma.cbpTransmission.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { isfTransactionNumber: 'S7P-1', environment: 'PROD', status: { not: 'FAILED' } },
    }));
    expect(prisma.cbpTransmission.update).not.toHaveBeenCalled();
    expect(m).toMatchObject({ entityType: 'filing', entityId: 'f1', transmissionId: 't1' });
  });

  it('never matches a transmission that provably never reached CBP', async () => {
    summary.mockReturnValue({ application: 'SX', verdict: 'ACCEPTED', conditions: [], keys: { entryNumber: 'ABC12345676' } });
    prisma.cbpTransmission.findFirst.mockResolvedValue(null);
    await businessKeyHandler(row(null, 'SX'));
    expect(prisma.cbpTransmission.findFirst.mock.calls[0][0].where).toEqual({ entryNumber: 'ABC12345676', environment: 'PROD', status: { not: 'FAILED' } });
  });

  it('leaves a message with no known keys unmatched', async () => {
    summary.mockReturnValue({ verdict: 'INFO', conditions: [], keys: {} });
    expect(await businessKeyHandler(row(null, '%R'))).toBeNull();
  });
});

describe('in-bond correlation', () => {
  it('routes a tagged QT to the in-bond verdict and keeps the in-bond number', async () => {
    prisma.cbpTransmission.findUnique.mockResolvedValue({ ...TX, entityType: 'inbond_filing', entityId: 'b1', inbondNumber: null });
    summary.mockReturnValue({ verdict: 'ACCEPTED', conditions: [], keys: { inbondNumber: '123456782' } });
    await taggedTransmissionHandler(row('MCLABC', 'QT'));
    expect(prisma.cbpTransmission.update.mock.calls[0][0].data).toMatchObject({ inbondNumber: '123456782' });
    expect(inbond.applyInbondVerdict).toHaveBeenCalledWith(expect.objectContaining({ entityType: 'inbond_filing', entityId: 'b1', transmissionId: 't1' }));
    expect(applyIsf).not.toHaveBeenCalled();
  });

  it('routes a tagged WT for an event the same way', async () => {
    prisma.cbpTransmission.findUnique.mockResolvedValue({ ...TX, entityType: 'inbond_event', entityId: 'e1' });
    summary.mockReturnValue({ verdict: 'REJECTED', conditions: [], keys: {} });
    await taggedTransmissionHandler(row('MCLABC', 'WT'));
    expect(inbond.applyInbondVerdict).toHaveBeenCalledWith(expect.objectContaining({ entityType: 'inbond_event', entityId: 'e1' }));
  });

  it('matches an untagged NS to the in-bond by its number', async () => {
    summary.mockReturnValue({ verdict: 'INFO', conditions: [{ code: '3W' }], keys: { inbondNumber: '123456782' } });
    prisma.cbpTransmission.findFirst.mockResolvedValue({ id: 't1', entityType: 'inbond_event', entityId: 'e1' });
    prisma.inbondEvent.findUnique.mockResolvedValue({ filingId: 'b1' });
    const m = await inbondStatusHandler(row(null, 'NS'));
    expect(prisma.cbpTransmission.findFirst.mock.calls[0][0].where).toMatchObject({ inbondNumber: '123456782', environment: 'PROD', status: { not: 'FAILED' } });
    expect(inbond.applyInbondStatusNotification).toHaveBeenCalledWith(expect.objectContaining({ filingId: 'b1' }));
    expect(m).toMatchObject({ entityType: 'inbond_filing', entityId: 'b1', transmissionId: 't1' });
  });

  it('leaves an NS for an in-bond we never sent unclaimed', async () => {
    summary.mockReturnValue({ verdict: 'INFO', conditions: [], keys: { inbondNumber: '999999999' } });
    prisma.cbpTransmission.findFirst.mockResolvedValue(null);
    expect(await inbondStatusHandler(row(null, 'NS'))).toBeNull();
  });

  it('ignores anything that is not an NS', async () => {
    expect(await inbondStatusHandler(row(null, 'SA'))).toBeNull();
  });
});

describe('agency (PGA) status', () => {
  const ENTRY_TX = { id: 't2', entityType: 'abi_document', entityId: 'doc-1', status: 'ACCEPTED', isfTransactionNumber: null, entryNumber: 'S7P12345670' };

  it('records the statuses an untagged SO carries on the entry it matched', async () => {
    summary.mockReturnValue({ application: 'SO', verdict: 'INFO', conditions: [], keys: { entryNumber: 'S7P12345670' } });
    prisma.cbpTransmission.findFirst.mockResolvedValue(ENTRY_TX);
    const r = row(null, 'SO');
    await businessKeyHandler(r);
    expect(recordPga).toHaveBeenCalledWith({ docId: 'doc-1', inboundMessageId: 'r1', application: 'SO', lines: r.lines, entryNumber: 'S7P12345670' });
    expect(prisma.cbpTransmission.update).not.toHaveBeenCalled();
  });

  it('records them from a UC tagged with our transmission too', async () => {
    summary.mockReturnValue({ application: 'UC', verdict: 'INFO', conditions: [], keys: { entryNumber: 'S7P12345670' } });
    prisma.cbpTransmission.findUnique.mockResolvedValue(ENTRY_TX);
    await taggedTransmissionHandler(row('MCLABC', 'UC'));
    expect(recordPga).toHaveBeenCalledWith(expect.objectContaining({ docId: 'doc-1', application: 'UC' }));
  });

  it('leaves other messages and other filings alone', async () => {
    summary.mockReturnValue({ application: 'SX', verdict: 'ACCEPTED', conditions: [], keys: { entryNumber: 'S7P12345670' } });
    prisma.cbpTransmission.findFirst.mockResolvedValue(ENTRY_TX);
    await businessKeyHandler(row(null, 'SX'));
    summary.mockReturnValue({ application: 'SO', verdict: 'INFO', conditions: [], keys: { entryNumber: 'S7P12345670' } });
    prisma.cbpTransmission.findFirst.mockResolvedValue({ ...ENTRY_TX, entityType: 'filing' });
    await businessKeyHandler(row(null, 'SO'));
    expect(recordPga).not.toHaveBeenCalled();
  });
});
