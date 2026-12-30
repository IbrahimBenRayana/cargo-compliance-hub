/** Sending an incomplete entry gives the reasons Review's check gives, not a bare 400. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { entryBody } from './fixtures/entryBody.js';

const { prisma } = vi.hoisted(() => ({ prisma: { abiDocument: { findFirst: vi.fn() }, orgCbpConfig: { findUnique: vi.fn() }, cargoRelease: { findUnique: vi.fn(async () => null) } } }));
vi.mock('../../config/database.js', () => ({ prisma }));

import { sendAbiDocumentToCBP } from '../abiWrite.js';
import { buildNativeEntry } from '../cbp/nativeEntry.js';

const ARGS = { docId: 'd1', orgId: 'o1', userId: 'u1' };
const DOC = { id: 'd1', orgId: 'o1', status: 'DRAFT', entryType: '01', cbpState: 'NOT_ON_FILE', pendingAction: null };
beforeEach(() => {
  prisma.orgCbpConfig.findUnique.mockResolvedValue({ filerCode: 'ABC', isfFilerModeDefault: 'CLIENT', serviceCenterApprovedAt: new Date('2026-10-01'), gateway: 'NATIVE' });
});

describe('sendAbiDocumentToCBP on an incomplete entry', () => {
  it.each([
    ['one reason', (b: any) => { delete b.manifest[0].invoices[0].relatedParties; }, 1],
    ['several', (b: any) => { delete b.manifest[0].invoices[0].relatedParties; b.ior.number = 'PENDING'; }, 2],
  ])('refuses with the same body as the preflight: %s', async (_l, breakIt, count) => {
    const payload = { ...entryBody(), entryNumber: 'ABC-1234567-6' };
    breakIt(payload);
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, payload });
    const preflight = await buildNativeEntry({ ...ARGS, action: 'ADD' });
    const sent = await sendAbiDocumentToCBP(ARGS);
    expect(sent.httpStatus).toBe(422);
    expect(sent.body).toMatchObject({ code: 'ENTRY_DATA_INCOMPLETE', issues: { length: count } });
    expect(preflight).toEqual({ ok: false, ...sent });
  });
});
