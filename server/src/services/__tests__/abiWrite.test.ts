/**
 * Locks the branch behavior of sendAbiDocumentToCBP — the ABI Entry CBP
 * transmission path extracted from routes/abiDocuments.ts. Gateway + side-effect
 * deps are mocked; we assert the (httpStatus, body) outcome and that billing
 * fires only on a successful send.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, abiGateway, mapper, schema, billing, entitlements } = vi.hoisted(() => ({
  prisma: {
    abiDocument: {
      findFirst: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(),
      update: vi.fn(), updateMany: vi.fn(),
    },
    submissionLog: { create: vi.fn(), update: vi.fn() },
    orgCbpConfig: { findUnique: vi.fn() },
    $transaction: vi.fn(), $queryRaw: async () => [{ scope: 'OFF', emergencySend: false }],
    auditLog: { create: vi.fn() },
    cargoRelease: { findUnique: vi.fn(async () => null) },
  },
  abiGateway: { createABIDocument: vi.fn(), sendABIDocument: vi.fn(), deleteABIDocument: vi.fn() },
  mapper: {
    mapABIDocumentToCC: vi.fn(() => ({})),
    hasNativeOnlyData: vi.fn(() => false),
    buildSendPayload: vi.fn(() => ({})),
    canonicaliseEntryNumber: vi.fn((s: string) => s),
    extractCCErrorMessage: vi.fn(() => 'cc error'),
    extractDenormFromPayload: vi.fn(),
    prefillFromFiling: vi.fn(() => ({})),
    prefillFromManifestQuery: vi.fn(() => ({})),
  },
  schema: {
    abiDocumentBodySchema: { safeParse: vi.fn() },
    entryDataIssues: vi.fn(() => [{ path: ['firms'], message: 'FIRMS code: Required' }]),
    createABIDocumentSchema: { safeParse: vi.fn() },
  },
  billing: { billShipment: vi.fn() },
  entitlements: { getOrgEntitlements: vi.fn() },
}));

vi.mock('../../config/database.js', () => ({ prisma }));
vi.mock('../cbp/sameBill.js', async (orig) => ({ ...(await orig<object>()), othersOnBill: vi.fn(async () => []), earlierSendUnknown: vi.fn(async () => false) }));
const { nativeEntry } = vi.hoisted(() => ({ nativeEntry: { transmitEntryNative: vi.fn() } }));
vi.mock('../cbp/nativeEntry.js', () => nativeEntry);
vi.mock('../abi/gateway.js', () => ({ abiGateway }));
vi.mock('../abiDocumentMapper.js', () => mapper);
vi.mock('../../schemas/abiDocument.js', () => schema);
vi.mock('../shipmentBilling.js', () => billing);
vi.mock('../entitlements.js', () => entitlements);
vi.mock('../errorTranslator.js', () => ({ sanitizeErrorMessage: (s: string) => s }));
vi.mock('../auditLog.js', () => ({ writeAuditLog: vi.fn() }));
vi.mock('../notifications.js', () => ({ notify: vi.fn(() => Promise.resolve()) }));
vi.mock('../abiPolling.js', () => ({ pollABIDocumentStatus: vi.fn(() => Promise.resolve()) }));

import { Prisma } from '@prisma/client';
import { createAbiDocumentForOrg, sendAbiDocumentToCBP, isEntryEditable, notEditableReason, reopenRejectedReplace } from '../abiWrite.js';

const ARGS = { docId: 'd1', orgId: 'o1', userId: 'u1' };
// ABC-1234567 with its CATAIR check digit; the org's approved CBP setup uses ABC.
const VALID_ENTRY = 'ABC-1234567-6';
const DRAFT = { id: 'd1', orgId: 'o1', status: 'DRAFT', payload: { entryNumber: VALID_ENTRY }, filingId: null, entryType: '01', entryNumber: 'ENT1', mbolNumber: 'MBOL1' };
// These tests cover the CustomsCity fallback gateway; the native branch has its own test.
const APPROVED_CBP = { filerCode: 'ABC', isfFilerModeDefault: 'CLIENT', serviceCenterApprovedAt: new Date('2026-10-01'), gateway: 'CC' };

describe('File entry opened again for the same ISF', () => {
  const create = (data: object, app = true) => createAbiDocumentForOrg({
    data: { payload: {}, ...data } as never, by: { orgId: 'o1', userId: 'u1', via: 'APP' }, ...(app && { attestedBy: { id: 'u1', email: 'a@b.c' } }),
  }).catch(() => null);
  it('goes on with the open draft', async () => {
    expect(await create({ filingId: 'f1', payload: { entryType: '01' } })).toEqual({ httpStatus: 200, body: { data: DRAFT } });
    expect(prisma.abiDocument.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { orgId: 'o1', status: 'DRAFT', filingId: 'f1' } }));
  });
  it.each([
    ['the public API', { filingId: 'f1' }, false],
    ['a payload with data', { filingId: 'f1', payload: { entryType: '01', firms: 'A123' } }, true],
    ['an entry with no source', {}, true],
  ])('never for %s', async (_l, data, app) => {
    await create(data, app);
    expect(prisma.abiDocument.findFirst).not.toHaveBeenCalled();
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  prisma.$transaction.mockImplementation((work: (tx: unknown) => unknown) => work(prisma));
  prisma.abiDocument.findFirst.mockResolvedValue(DRAFT);
  prisma.abiDocument.updateMany.mockResolvedValue({ count: 1 });
  prisma.abiDocument.findUniqueOrThrow.mockResolvedValue(DRAFT);
  prisma.abiDocument.findUnique.mockResolvedValue(DRAFT);
  prisma.abiDocument.update.mockImplementation(({ data }: any) => Promise.resolve({ ...DRAFT, ...data }));
  prisma.submissionLog.create.mockResolvedValue({ id: 'log1' });
  prisma.orgCbpConfig.findUnique.mockResolvedValue(APPROVED_CBP);
  schema.abiDocumentBodySchema.safeParse.mockReturnValue({ success: true });
  mapper.extractDenormFromPayload.mockReturnValue({ mbolNumber: 'MBOL1', entryNumber: 'ENT1', entryType: '01', modeOfTransport: '40' });
  abiGateway.createABIDocument.mockResolvedValue({ status: 201, data: { _id: 'cc1' }, latencyMs: 1 });
  abiGateway.sendABIDocument.mockResolvedValue({ status: 200, data: {}, latencyMs: 1 });
  entitlements.getOrgEntitlements.mockResolvedValue({ canFile: true, hasActiveTier: true, capabilities: ['ABI_ENTRY'], planId: 'entry', delinquent: false, entryPricingSet: true });
});

describe('sendAbiDocumentToCBP', () => {
  it('422 for Type 86: CBP suspended de minimis entries on 2025-08-29 (indefinite since 2026-06-24)', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DRAFT, entryType: '86' });
    const out = await sendAbiDocumentToCBP(ARGS);
    expect(out.httpStatus).toBe(422);
    expect(out.body).toMatchObject({ code: 'entry_type_suspended' });
    expect(abiGateway.createABIDocument).not.toHaveBeenCalled();
  });

  it('422 when the entry number uses another filer code (e.g. Sigma S7P)', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DRAFT, payload: { entryNumber: 'S7P-1234567-0' } });
    const out = await sendAbiDocumentToCBP(ARGS);
    expect(out.httpStatus).toBe(422);
    expect(out.body).toMatchObject({ code: 'ENTRY_FILER_MISMATCH' });
    expect(abiGateway.createABIDocument).not.toHaveBeenCalled();
  });

  it('422 when the org has no CBP setup yet', async () => {
    prisma.orgCbpConfig.findUnique.mockResolvedValue(null);
    const out = await sendAbiDocumentToCBP(ARGS);
    expect(out.body).toMatchObject({ code: 'CBP_SETUP_INCOMPLETE' });
  });

  it('404 when not found', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue(null);
    const out = await sendAbiDocumentToCBP(ARGS);
    expect(out.httpStatus).toBe(404);
    expect(billing.billShipment).not.toHaveBeenCalled();
  });

  it('200 idempotent when already SENT', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DRAFT, status: 'SENT' });
    const out = await sendAbiDocumentToCBP(ARGS);
    expect(out.httpStatus).toBe(200);
    expect(abiGateway.createABIDocument).not.toHaveBeenCalled();
  });

  it('422 with the reasons when payload fails deep validation', async () => {
    schema.abiDocumentBodySchema.safeParse.mockReturnValue({ success: false });
    const out = await sendAbiDocumentToCBP(ARGS);
    expect(out).toMatchObject({ httpStatus: 422, body: { error: 'FIRMS code: Required', issues: [{ field: 'firms' }] } });
  });

  it('400 when MBOL is missing', async () => {
    mapper.extractDenormFromPayload.mockReturnValue({ mbolNumber: null, entryNumber: 'ENT1' });
    const out = await sendAbiDocumentToCBP(ARGS);
    expect(out.httpStatus).toBe(400);
  });

  it('200 with note when the DRAFT→SENDING claim is lost (concurrent send)', async () => {
    prisma.abiDocument.updateMany.mockResolvedValue({ count: 0 });
    const out = await sendAbiDocumentToCBP(ARGS);
    expect(out.httpStatus).toBe(200);
    expect(abiGateway.createABIDocument).not.toHaveBeenCalled();
  });

  it('200 on a successful transmit — NOT billed on send (billed on acceptance)', async () => {
    const out = await sendAbiDocumentToCBP(ARGS);
    expect(out.httpStatus).toBe(200);
    expect(abiGateway.sendABIDocument).toHaveBeenCalled();
    expect(billing.billShipment).not.toHaveBeenCalled();
  });

  it('402 when the org has no card on file', async () => {
    entitlements.getOrgEntitlements.mockResolvedValue({ canFile: false, hasActiveTier: true, capabilities: ['ABI_ENTRY'], planId: 'entry', delinquent: false });
    const out = await sendAbiDocumentToCBP(ARGS);
    expect(out.httpStatus).toBe(402);
    expect(abiGateway.sendABIDocument).not.toHaveBeenCalled();
  });

  it('402 when entry pricing has not been set for the org (entries have no public price)', async () => {
    entitlements.getOrgEntitlements.mockResolvedValue({ canFile: true, hasActiveTier: true, capabilities: ['ABI_ENTRY'], planId: 'entry', delinquent: false, entryPricingSet: false });
    const out = await sendAbiDocumentToCBP(ARGS);
    expect(out.httpStatus).toBe(402);
    expect(out.body).toMatchObject({ code: 'entry_pricing_required' });
    expect(abiGateway.sendABIDocument).not.toHaveBeenCalled();
  });

  it('502 + rollback when CC create errors — not billed', async () => {
    abiGateway.createABIDocument.mockResolvedValue({ status: 500, data: { message: 'boom' }, latencyMs: 1 });
    const out = await sendAbiDocumentToCBP(ARGS);
    expect(out.httpStatus).toBe(502);
    expect(billing.billShipment).not.toHaveBeenCalled();
    // rolled back to DRAFT
    expect(prisma.abiDocument.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'DRAFT' }) }),
    );
  });

  it('native gateway: sends through our engine instead of CustomsCity', async () => {
    prisma.orgCbpConfig.findUnique.mockResolvedValue({ ...APPROVED_CBP, gateway: 'NATIVE' });
    nativeEntry.transmitEntryNative.mockResolvedValue({ httpStatus: 202, body: { transmissionId: 't1', outcome: 'SENT' } });
    const out = await sendAbiDocumentToCBP(ARGS);
    expect(nativeEntry.transmitEntryNative).toHaveBeenCalledWith(expect.objectContaining({ action: 'ADD' }));
    expect(abiGateway.createABIDocument).not.toHaveBeenCalled();
    expect(out.httpStatus).toBe(200);
  });

  it('native gateway: a rejected entry is corrected and sent again (FNA-12)', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DRAFT, status: 'REJECTED', lastTransmissionId: 't0', pendingAction: null, cbpState: 'NOT_ON_FILE' });
    prisma.orgCbpConfig.findUnique.mockResolvedValue({ ...APPROVED_CBP, gateway: 'NATIVE' });
    nativeEntry.transmitEntryNative.mockResolvedValue({ httpStatus: 202, body: { transmissionId: 't1', outcome: 'SENT' } });
    await sendAbiDocumentToCBP(ARGS);
    expect(nativeEntry.transmitEntryNative).toHaveBeenCalledWith(expect.objectContaining({ action: 'ADD' }));
  });

  it('a CustomsCity-era rejected entry is still not re-sent', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DRAFT, status: 'REJECTED', lastTransmissionId: null, pendingAction: null, cbpState: 'NOT_ON_FILE' });
    const out = await sendAbiDocumentToCBP(ARGS);
    expect(out.body).toMatchObject({ note: 'Already in status REJECTED' });
    expect(nativeEntry.transmitEntryNative).not.toHaveBeenCalled();
  });
});

describe('isEntryEditable', () => {
  const base = { status: 'DRAFT', lastTransmissionId: null, pendingAction: null, cbpState: 'NOT_ON_FILE' };
  it.each([
    ['a draft', base, true],
    ['a native rejected entry', { ...base, status: 'REJECTED', lastTransmissionId: 't' }, true],
    ['a native entry CBP holds (to replace it)', { ...base, status: 'ACCEPTED', lastTransmissionId: 't', cbpState: 'ON_FILE' }, true],
    ['an entry waiting for CBP', { ...base, status: 'SENT', lastTransmissionId: 't', pendingAction: 'ADD' }, false],
    ['a CustomsCity-era accepted entry', { ...base, status: 'ACCEPTED' }, false],
    ['an entry deleted at CBP', { ...base, status: 'CANCELLED', lastTransmissionId: 't', cbpState: 'DELETED' }, false],
    ['an entry CBP cancelled while holding its summary', { ...base, status: 'CANCELLED', lastTransmissionId: 't', cbpState: 'ON_FILE' }, false],
  ])('%s: %s', (_label, doc, expected) => {
    expect(isEntryEditable(doc)).toBe(expected);
  });
});

describe('notEditableReason', () => {
  const base = { status: 'CANCELLED', lastTransmissionId: 't', pendingAction: null, cbpState: 'ON_FILE' };
  it('says CBP cancelled the entry and what to do instead', () => {
    expect(notEditableReason(base)).toBe('CBP cancelled this entry, so it cannot be changed. File a new entry if the goods still need one.');
  });
  it('does not blame CBP for an entry deleted at the filer\'s request', () => {
    expect(notEditableReason({ ...base, cbpState: 'DELETED' })).toBe('This entry was deleted at CBP, so it cannot be changed.');
  });
  it('says to wait while CBP\'s answer is pending', () => {
    expect(notEditableReason({ ...base, status: 'SENT', pendingAction: 'REPLACE' })).toBe('This entry is waiting for CBP; edit it once CBP has answered.');
  });
});

describe('reopenRejectedReplace', () => {
  const REJECTED_EDITS = { iorName: 'EDITED IOR' };
  const DOC = { id: 'd1', orgId: 'o1', status: 'ACCEPTED', cbpState: 'ON_FILE', pendingAction: null, rejectedPayload: REJECTED_EDITS };
  const ARGS = { docId: 'd1', by: { orgId: 'o1', userId: 'u1', via: 'APP' as const } };

  beforeEach(() => {
    prisma.abiDocument.findFirst.mockResolvedValue(DOC);
    prisma.abiDocument.updateMany.mockResolvedValue({ count: 1 });
    mapper.extractDenormFromPayload.mockReturnValue({ iorName: 'EDITED IOR' });
  });

  it('puts the rejected edits back on the entry as unsent changes', async () => {
    const out = await reopenRejectedReplace(ARGS);
    expect(out.httpStatus).toBe(200);
    expect(prisma.abiDocument.updateMany.mock.calls[0][0]).toEqual({
      where: { id: 'd1', orgId: 'o1', pendingAction: null, cbpState: 'ON_FILE' },
      data: { payload: REJECTED_EDITS, iorName: 'EDITED IOR', rejectedPayload: Prisma.DbNull },
    });
  });

  it.each([
    ['no rejected edits are kept', { ...DOC, rejectedPayload: null }],
    ['CBP has not answered yet', { ...DOC, pendingAction: 'REPLACE' }],
    ['CBP cancelled the entry', { ...DOC, status: 'CANCELLED' }],
    ['CBP no longer holds the entry', { ...DOC, cbpState: 'DELETED' }],
  ])('refuses when %s', async (_label, doc) => {
    prisma.abiDocument.findFirst.mockResolvedValue(doc);
    const out = await reopenRejectedReplace(ARGS);
    expect(out.httpStatus).toBe(409);
    expect(prisma.abiDocument.updateMany).not.toHaveBeenCalled();
  });

  it('refuses when a transmission started first', async () => {
    prisma.abiDocument.updateMany.mockResolvedValue({ count: 0 });
    const out = await reopenRejectedReplace(ARGS);
    expect(out.httpStatus).toBe(409);
  });

  it('does not find another org\'s entry', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue(null);
    const out = await reopenRejectedReplace(ARGS);
    expect(out.httpStatus).toBe(404);
    expect(prisma.abiDocument.findFirst).toHaveBeenCalledWith({ where: { id: 'd1', orgId: 'o1' } });
  });
});
