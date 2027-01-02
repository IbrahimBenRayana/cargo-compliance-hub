/** Native entry transmission (native go-live 4.1). */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prisma, filer, engine, transmit, gate, cfg, flags } = vi.hoisted(() => ({
  prisma: {
    abiDocument: { findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    cbpInboundMessage: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
    user: { findUnique: vi.fn() },
    organization: { findUnique: vi.fn() },
    htsRateLine: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
    cbpTransmission: { findUnique: vi.fn() },
    cargoRelease: { findUnique: vi.fn(async () => null) },
    disSubmission: { findMany: vi.fn(async () => []) },
  },
  filer: { loadOrgCbpConfig: vi.fn(), checkEntryFiler: vi.fn() },
  engine: {
    migrateV1ToV2: vi.fn((x: unknown, _options?: any) => x), enrichWithDuty: vi.fn(async (x) => x),
    toAeEntrySummaryInput: vi.fn(() => ({ districtPortOfEntry: '2704' })),
    validateEntrySummary: vi.fn((_input: unknown): unknown[] => []), buildEntrySummary: vi.fn((_input: any) => ['AE10']),
  },
  transmit: { transmitNative: vi.fn(), afterSend: async (_id: string, record: () => Promise<unknown>) => { await record(); } },
  gate: { iorDeclarationRequired: vi.fn((_env?: unknown, _at?: Date) => true) },
  cfg: { transport: 'mqipt', environment: 'CERT' },
  flags: { FDA_PGA: 'off' as string, FDA_PGA_PROD_ENABLED: false },
}));
// Proven against a real database in routes/__dbtests__/sameBill.dbtest.ts.
vi.mock('../sameBill.js', async (orig) => ({ ...(await orig<object>()), othersOnBill: vi.fn(async () => []), earlierSendUnknown: vi.fn(async () => false) }));
vi.mock('../../../config/env.js', async (orig) => {
  const real = (await orig<typeof import('../../../config/env.js')>()).env as unknown as Record<string, unknown>;
  return { env: new Proxy(real, { get: (t, k: string) => (k in flags ? flags[k as keyof typeof flags] : t[k]) }) };
});
vi.mock('../../../config/database.js', () => ({ prisma }));
vi.mock('../filerIdentity.js', () => ({ ...filer, SIGMA_FILER_CODE: 'S7P' }));
vi.mock('../../../abi-engine/payload/migrateV1.js', async (orig) => ({ ...(await orig<object>()), migrateV1ToV2: engine.migrateV1ToV2, htsNumbersOf: () => ['8507600030'] }));
vi.mock('../../../abi-engine/duty/engine.js', () => ({ enrichWithDuty: engine.enrichWithDuty }));
vi.mock('../../../abi-engine/refdata/dbRateSource.js', () => ({ DbHtsRateSource: class {} }));
vi.mock('../../../abi-engine/payload/toAeInput.js', () => ({ toAeEntrySummaryInput: engine.toAeEntrySummaryInput }));
vi.mock('../../../abi-engine/validate/entrySummary.js', () => ({ validateEntrySummary: engine.validateEntrySummary }));
vi.mock('../../../abi-engine/ae/builder.js', () => ({ buildEntrySummary: engine.buildEntrySummary, MAX_CARGO_REFERENCES: 4 }));
vi.mock('../nativeTransmit.js', () => transmit);
vi.mock('../iorDeclaration.js', () => gate);
vi.mock('../transport.js', () => ({ cbpTransport: {}, cbpTrafficConfig: cfg }));
vi.mock('../sender.js', () => ({ requireCbpSender: () => ({ siteCode: '1303', idCode: 'S7P', password: 'X' }) }));
vi.mock('../../auditLog.js', () => ({ writeAuditLog: vi.fn() }));
vi.mock('../currency.js', async (orig) => ({
  ...(await orig<typeof import('../currency.js')>()),
  convertInvoiceValuesToUsd: vi.fn(async (body: unknown) => ({ body, conversions: [] })),
}));

import { transmitEntryNative } from '../nativeEntry.js';
import { pgaSendWarnings } from '../../pga/index.js';
import { convertInvoiceValuesToUsd } from '../currency.js';
import { entryBody } from '../../__tests__/fixtures/entryBody.js';

const SELLER = { type: 'seller', name: 'Albion Ltd', address: '12 Quay Rd', city: 'Felixstowe', country: 'GB' };
const MAKER = { type: 'manufacturer', name: 'Example Works', address: '1 Factory Rd', city: 'Leeds', country: 'GB', postalCode: 'LS1 1AA' };
const FULL = entryBody();
const PAYLOAD = {
  ...FULL, entryNumber: 'ABC-1234567-6', ior: { ...FULL.ior, number: '57-123456789' },
  manifest: [{ ...FULL.manifest[0], invoices: [{ ...FULL.manifest[0].invoices[0], items: [{ ...FULL.manifest[0].invoices[0].items[0], parties: [SELLER, MAKER] }] }] }],
};
const DOC = { id: 'd1', orgId: 'o1', status: 'DRAFT', entryType: '01', cbpState: 'NOT_ON_FILE', pendingAction: null, entrySummaryStatus: null, cargoReleaseStatus: null, releaseRequested: false, payload: PAYLOAD };
const ARGS = { docId: 'd1', orgId: 'o1', userId: 'u1', action: 'ADD' as const };

/** The sender takes the record inside its own transaction; this stands in for it. */
const sendReturns = (result: Record<string, unknown>) =>
  transmit.transmitNative.mockImplementation(async (input: any) =>
    (await input.claim.take(prisma, 't1')) ? { id: 't1', userDataTag: 'MCLX', ...result } : { id: 't1', userDataTag: 'MCLX', status: 'NOT_CLAIMED' });
const priorState = () => transmit.transmitNative.mock.calls[0][0].claim.prior;

beforeEach(() => {
  vi.clearAllMocks();
  prisma.abiDocument.findFirst.mockResolvedValue(DOC);
  prisma.abiDocument.updateMany.mockResolvedValue({ count: 1 });
  prisma.abiDocument.update.mockResolvedValue({});
  prisma.user.findUnique.mockResolvedValue({ firstName: 'Ibrahim', lastName: 'Rayana' });
  prisma.organization.findUnique.mockResolvedValue({ phone: '(202) 341-7574' });
  filer.checkEntryFiler.mockReturnValue({ ok: true, filerCode: 'ABC' });
  engine.validateEntrySummary.mockReturnValue([]);
  sendReturns({ status: 'SENT' });
});

describe('transmitEntryNative', () => {
  it('certifies a type 01 entry for cargo release with a real contact and the seller/buyer entities', async () => {
    const out = await transmitEntryNative(ARGS);
    const input = engine.buildEntrySummary.mock.calls[0][0];
    expect(input.cargoReleaseCertification).toBe(true);
    expect(input.certifyContact).toEqual({ name: 'IBRAHIM RAYANA', phone: '2023417574' });
    expect(input.cargoEntities.map((e: { code: string }) => e.code)).toEqual(['SE', 'BY']);
    expect(transmit.transmitNative).toHaveBeenCalledWith(expect.objectContaining({ application: 'AE', action: 'A', filerCode: 'ABC', entryNumber: 'ABC12345676' }));
    expect(out.httpStatus).toBe(202);
  });

  it.each([['ABC', '2704'], ['S7P', '1303']])('sends an entry at port 2704 under %s in a block for port %s', async (filerCode, port) => {
    filer.checkEntryFiler.mockReturnValue({ ok: true, filerCode });
    engine.buildEntrySummary.mockReturnValueOnce(['10A'.padEnd(80)]);
    await transmitEntryNative(ARGS);
    const wire = transmit.transmitNative.mock.calls[0][0].buildWire('MCLTEST');
    expect(wire.find((l: string) => l.startsWith('B  '))).toMatch(new RegExp(`^B  ${port}${filerCode}AE`));
  });

  it('names the manufacturer on every line, because CBP refuses the release when only the MID is there', async () => {
    const item = PAYLOAD.manifest[0].invoices[0].items[0];
    const payload = { ...PAYLOAD, manifest: [{ ...PAYLOAD.manifest[0], invoices: [{ ...PAYLOAD.manifest[0].invoices[0], items: [item, { ...item, parties: [SELLER, { ...MAKER, name: 'Second Works' }] }] }] }] };
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, payload });
    engine.toAeEntrySummaryInput.mockReturnValueOnce({ districtPortOfEntry: '2704', lines: [{}, {}] } as never);
    await transmitEntryNative(ARGS);
    const { lines } = engine.buildEntrySummary.mock.calls[0][0];
    expect(lines.map((l: { cargoEntities: { code: string; name: string }[] }) => l.cargoEntities.map((e) => [e.code, e.name]))).toEqual([[['MF', 'EXAMPLE WORKS']], [['MF', 'SECOND WORKS']]]);
    expect(lines[0].cargoEntities[0]).toMatchObject({ addressComponents: [{ qualifier: '15', information: '1 FACTORY RD' }], geography: { city: 'LEEDS', postalCode: 'LS11AA', countryCode: 'GB' } });
  });

  it('says which line has no complete manufacturer before any claim', async () => {
    const item = PAYLOAD.manifest[0].invoices[0].items[0];
    const payload = { ...PAYLOAD, manifest: [{ ...PAYLOAD.manifest[0], invoices: [{ ...PAYLOAD.manifest[0].invoices[0], items: [item, { ...item, parties: [SELLER, { ...MAKER, address: '' }] }] }] }] };
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, payload });
    const out = await transmitEntryNative(ARGS);
    expect(out.httpStatus).toBe(422);
    expect(out.body.error).toMatch(/^Line 2 needs a manufacturer/);
    expect(prisma.abiDocument.updateMany).not.toHaveBeenCalled();
  });

  it('needs the postal code of a maker in China, sends plain letters, and never cuts a province name to a code', async () => {
    const item = PAYLOAD.manifest[0].invoices[0].items[0];
    const withMaker = (over: object) => ({ ...DOC, payload: { ...PAYLOAD, manifest: [{ ...PAYLOAD.manifest[0], invoices: [{ ...PAYLOAD.manifest[0].invoices[0], items: [{ ...item, parties: [SELLER, { ...MAKER, ...over }] }] }] }] } });
    prisma.abiDocument.findFirst.mockResolvedValue(withMaker({ country: 'CN', postalCode: '' }));
    expect((await transmitEntryNative(ARGS)).body.error).toMatch(/^Line 1 needs the manufacturer's 6-digit Chinese postal code/);
    prisma.abiDocument.findFirst.mockResolvedValue(withMaker({ name: 'Générale d\u2019Usine', state: 'Guangdong', country: 'CN', postalCode: '518 000' }));
    engine.toAeEntrySummaryInput.mockReturnValueOnce({ districtPortOfEntry: '2704', lines: [{}] } as never);
    await transmitEntryNative(ARGS);
    const maker = engine.buildEntrySummary.mock.calls[0][0].lines[0].cargoEntities[0];
    expect(maker).toMatchObject({ name: "GENERALE D'USINE", geography: { postalCode: '518000', countryCode: 'CN' } });
    expect(maker.geography.countrySubEntityCode).toBeUndefined();
  });

  it('types the buyer identifier from the IOR number format instead of assuming an EIN', async () => {
    await transmitEntryNative(ARGS);
    expect(engine.buildEntrySummary.mock.calls[0][0].cargoEntities[1].identifier).toEqual({ qualifier: 'EI', value: '57-123456789' });

    vi.clearAllMocks();
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, payload: { ...PAYLOAD, ior: { ...PAYLOAD.ior, number: '261303-12345' } } });
    prisma.abiDocument.updateMany.mockResolvedValue({ count: 1 });
    sendReturns({ status: 'SENT' });
    await transmitEntryNative(ARGS);
    expect(engine.buildEntrySummary.mock.calls[0][0].cargoEntities[1].identifier).toEqual({ qualifier: 'ANI', value: '261303-12345' });
  });

  it('certifies a type 03 (AD/CVD) entry for cargo release too (CATAIR note ee)', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, entryType: '03' });
    await transmitEntryNative(ARGS);
    expect(engine.buildEntrySummary.mock.calls[0][0].cargoReleaseCertification).toBe(true);
  });

  it('requires and sends the U.S. IOR declaration once CBP has the 15-Record', async () => {
    const declaration = { usImporterOfRecord: true, brokerActingAsIor: false };
    engine.toAeEntrySummaryInput.mockReturnValueOnce({ districtPortOfEntry: '2704', iorDeclaration: declaration } as never);
    await transmitEntryNative(ARGS);
    expect(engine.validateEntrySummary).toHaveBeenCalledWith(expect.anything(), { requireIorDeclaration: true });
    expect(engine.buildEntrySummary.mock.calls[0][0].iorDeclaration).toEqual(declaration);
  });

  it('holds the declaration back before the cutover so PROD never sees an unknown record', async () => {
    gate.iorDeclarationRequired.mockReturnValueOnce(false);
    engine.toAeEntrySummaryInput.mockReturnValueOnce({
      districtPortOfEntry: '2704',
      iorDeclaration: { usImporterOfRecord: true, brokerActingAsIor: false },
    } as never);
    await transmitEntryNative(ARGS);
    expect(engine.validateEntrySummary).toHaveBeenCalledWith(expect.anything(), { requireIorDeclaration: false });
    expect(engine.buildEntrySummary.mock.calls[0][0].iorDeclaration).toBeUndefined();
  });

  it('words a missing declaration against the entry fields', async () => {
    engine.validateEntrySummary.mockReturnValueOnce([{ severity: 'F', field: 'iorDeclaration', message: 'raw' }]);
    const out = await transmitEntryNative(ARGS);
    expect(out.httpStatus).toBe(422);
    expect((out.body.issues as { field: string; message: string }[])[0]).toMatchObject({
      field: 'ior.usImporterOfRecord',
      message: expect.stringMatching(/U\.S\. importer of record or a foreign importer of record/),
    });
  });

  it('asks for "send anyway" when CBP will likely reject a foreign IOR for CTPAT (894)', async () => {
    const foreign = { districtPortOfEntry: '2704', iorDeclaration: { usImporterOfRecord: false, brokerActingAsIor: false } };
    engine.toAeEntrySummaryInput.mockReturnValueOnce(foreign as never);
    const held = await transmitEntryNative(ARGS);
    expect(held.httpStatus).toBe(409);
    expect(held.body).toMatchObject({ code: 'CBP_WARNINGS_UNACKNOWLEDGED', warnings: [{ code: 'CTPAT_FOREIGN_IOR' }] });
    expect(transmit.transmitNative).not.toHaveBeenCalled();

    engine.toAeEntrySummaryInput.mockReturnValueOnce(foreign as never);
    const sent = await transmitEntryNative({ ...ARGS, acknowledgeWarnings: true });
    expect(sent.httpStatus).toBe(202);
  });

  it('sends a foreign IOR without asking when the filer is CTPAT validated', async () => {
    prisma.organization.findUnique.mockResolvedValue({ phone: '(202) 341-7574', ctpatStatus: 'VALIDATED' });
    engine.toAeEntrySummaryInput.mockReturnValueOnce({
      districtPortOfEntry: '2704',
      iorDeclaration: { usImporterOfRecord: false, brokerActingAsIor: false },
    } as never);
    expect((await transmitEntryNative(ARGS)).httpStatus).toBe(202);
  });

  it('holds a broker acting as IOR without the principal until it is acknowledged (892 only warns before May 6, 2027)', async () => {
    vi.useFakeTimers({ now: new Date('2027-01-05T15:00:00Z'), toFake: ['Date'] });
    try {
      engine.toAeEntrySummaryInput.mockReturnValueOnce({
        districtPortOfEntry: '2704',
        iorDeclaration: { usImporterOfRecord: true, brokerActingAsIor: true },
      } as never);
      const out = await transmitEntryNative(ARGS);
      expect(out.httpStatus).toBe(409);
      expect(out.body).toMatchObject({ code: 'CBP_WARNINGS_UNACKNOWLEDGED', warnings: [{ code: 'PRINCIPAL_MISSING' }] });
      expect(out.body.error).not.toMatch(/reject/i);
    } finally {
      vi.useRealTimers();
    }
  });

  it('blocks the same entry from May 6, 2027', async () => {
    vi.useFakeTimers({ now: new Date('2027-05-06T12:00:00Z'), toFake: ['Date'] });
    try {
      engine.toAeEntrySummaryInput.mockReturnValueOnce({
        districtPortOfEntry: '2704',
        iorDeclaration: { usImporterOfRecord: true, brokerActingAsIor: true },
      } as never);
      const out = await transmitEntryNative(ARGS);
      expect(out.httpStatus).toBe(422);
      expect(out.body.issues).toMatchObject([{ field: 'ior.principalOnPoa' }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks first when a replacement changes the declaration CBP holds (896)', async () => {
    const onFile = {
      ...DOC, status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED',
      acceptedVersion: { transmissionId: 't0', payload: { ...PAYLOAD, ior: { ...PAYLOAD.ior, usImporterOfRecord: true } } },
    };
    prisma.abiDocument.findFirst.mockResolvedValue(onFile);
    prisma.cbpTransmission.findUnique.mockResolvedValue({ createdAt: new Date('2027-01-06T12:00:00Z') });
    prisma.organization.findUnique.mockResolvedValue({ phone: '(202) 341-7574', ctpatStatus: 'VALIDATED' });
    const changed = { districtPortOfEntry: '2704', iorDeclaration: { usImporterOfRecord: false, brokerActingAsIor: false } };
    engine.toAeEntrySummaryInput.mockReturnValueOnce(changed as never);
    const held = await transmitEntryNative({ ...ARGS, action: 'REPLACE' });
    expect(held.httpStatus).toBe(409);
    expect(held.body).toMatchObject({ warnings: [{ code: 'IOR_DECLARATION_CHANGED' }] });

    engine.toAeEntrySummaryInput.mockReturnValueOnce({ ...changed, iorDeclaration: { usImporterOfRecord: true, brokerActingAsIor: false } } as never);
    expect((await transmitEntryNative({ ...ARGS, action: 'REPLACE' })).httpStatus).toBe(202);
  });

  it('does not ask when CBP never received the first answer (sent before the cutover)', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue({
      ...DOC, status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED',
      acceptedVersion: { transmissionId: 't0', payload: { ...PAYLOAD, ior: { ...PAYLOAD.ior, usImporterOfRecord: true } } },
    });
    prisma.organization.findUnique.mockResolvedValue({ phone: '(202) 341-7574', ctpatStatus: 'VALIDATED' });
    const before = new Date('2026-12-28T12:00:00Z');
    prisma.cbpTransmission.findUnique.mockResolvedValue({ createdAt: before });
    gate.iorDeclarationRequired.mockImplementation((_env, at) => at !== before);
    try {
      engine.toAeEntrySummaryInput.mockReturnValueOnce({ districtPortOfEntry: '2704', iorDeclaration: { usImporterOfRecord: false, brokerActingAsIor: false } } as never);
      expect((await transmitEntryNative({ ...ARGS, action: 'REPLACE' })).httpStatus).toBe(202);
    } finally {
      gate.iorDeclarationRequired.mockImplementation(() => true);
    }
  });

  it('refuses an unconfirmed U.S. answer sent from the app, and takes it from the API', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, payload: { ...PAYLOAD, ior: { ...PAYLOAD.ior, usImporterOfRecord: true, usIorAttested: true } } });
    const out = await transmitEntryNative({ ...ARGS, requireUsAttestation: true });
    expect(out.httpStatus).toBe(422);
    expect(out.body.issues).toMatchObject([{ field: 'ior.usIorAttested' }]);
    expect(transmit.transmitNative).not.toHaveBeenCalled();
    expect((await transmitEntryNative(ARGS)).httpStatus).toBe(202);
  });

  it('refuses an informal entry over $2,500 before any claim', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, entryType: '11' });
    engine.enrichWithDuty.mockResolvedValueOnce({ entrySummary: { lines: [{ tariffs: [{ htsNumber: '8507600030', valueDollars: 2600 }] }] } });
    const out = await transmitEntryNative(ARGS);
    expect(out).toMatchObject({ httpStatus: 422, body: { code: 'INFORMAL_VALUE_LIMIT' } });
    expect(prisma.abiDocument.updateMany).not.toHaveBeenCalled();
  });

  it('accepts an informal entry at $2,500', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, entryType: '11' });
    engine.enrichWithDuty.mockResolvedValueOnce({ entrySummary: { lines: [{ tariffs: [{ htsNumber: '8507600030', valueDollars: 2500 }] }] } });
    expect((await transmitEntryNative(ARGS)).httpStatus).toBe(202);
  });

  it('refuses Type 86', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, entryType: '86' });
    expect((await transmitEntryNative(ARGS)).body).toMatchObject({ code: 'entry_type_suspended' });
  });

  it('refuses an entry number under another filer code', async () => {
    filer.checkEntryFiler.mockReturnValue({ ok: false, code: 'ENTRY_FILER_MISMATCH', message: 'x' });
    expect((await transmitEntryNative(ARGS)).httpStatus).toBe(422);
    expect(transmit.transmitNative).not.toHaveBeenCalled();
  });

  it('refuses release certification without a contact phone', async () => {
    prisma.organization.findUnique.mockResolvedValue({ phone: null });
    expect((await transmitEntryNative(ARGS)).body).toMatchObject({ code: 'CERTIFY_CONTACT_MISSING' });
  });

  // ENT-04 (testing week): the entry rules in abiDocumentBodySchema were only
  // enforced on the frozen legacy path; the native send skipped them.
  it('refuses a vessel entry without the foreign port of lading before any claim', async () => {
    const vessel = { ...PAYLOAD, manifest: [{ ...PAYLOAD.manifest[0], ports: { portOfUnlading: '2704' } }] };
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, payload: vessel });
    const out = await transmitEntryNative(ARGS);
    expect(out).toMatchObject({ httpStatus: 422, body: { code: 'ENTRY_DATA_INCOMPLETE' } });
    expect(JSON.stringify(out.body)).toMatch(/foreign port of lading/);
    expect(prisma.abiDocument.updateMany).not.toHaveBeenCalled();
  });

  // Drafts save half-typed, so the build must check every field itself, for a
  // replacement too (that route never ran the full schema).
  it.each(['ADD', 'REPLACE'] as const)('refuses an unfinished entry on %s, naming the fields', async (action) => {
    const item = { ...PAYLOAD.manifest[0].invoices[0].items[0], htsNumber: '8507', description: '' };
    const payload = { ...PAYLOAD, firms: '', manifest: [{ ...PAYLOAD.manifest[0], invoices: [{ ...PAYLOAD.manifest[0].invoices[0], items: [item] }] }] };
    const onFile = action === 'REPLACE' ? { status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED' } : {};
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, ...onFile, payload });
    const out = await transmitEntryNative({ ...ARGS, action });
    expect(out).toMatchObject({ httpStatus: 422, body: { code: 'ENTRY_DATA_INCOMPLETE' } });
    expect((out.body.issues as { message: string }[]).map((i) => i.message)).toEqual([
      'FIRMS code: missing', 'Invoice 1, line 1, HTS number: HTS must be 10 digits', 'Invoice 1, line 1, description: missing',
    ]);
    expect(transmit.transmitNative).not.toHaveBeenCalled();
  });

  it("holds every line to the tariff's own reporting units", async () => {
    prisma.htsRateLine.findMany.mockResolvedValueOnce([{ htsNumber: '8507600030', units: ['No.', 'kg'] }]);
    await transmitEntryNative(ARGS);
    const options = engine.migrateV1ToV2.mock.calls[0][1];
    expect(options.strict).toBe(true);
    expect(options.units.get('8507600030').map((u: { code: string }) => u.code)).toEqual(['NO', 'KG']);
  });

  it('deletes an entry without pricing it, checking its units or needing a currency rate', async () => {
    vi.mocked(convertInvoiceValuesToUsd).mockClear();
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED' });
    expect((await transmitEntryNative({ ...ARGS, action: 'DELETE' })).httpStatus).toBe(202);
    expect(engine.enrichWithDuty).not.toHaveBeenCalled();
    expect(engine.migrateV1ToV2).not.toHaveBeenCalled();
    expect(convertInvoiceValuesToUsd).not.toHaveBeenCalled();
  });

  it('deletes what CBP accepted, whatever was typed into the entry since', async () => {
    const typed = { ...PAYLOAD, entryNumber: 'ABC-99', location: {}, entryType: '', manifest: [{ quantity: '' }], payment: {} };
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED', payload: typed, acceptedVersion: { payload: PAYLOAD } });
    expect((await transmitEntryNative({ ...ARGS, action: 'DELETE' })).httpStatus).toBe(202);
    expect(engine.buildEntrySummary.mock.calls[0][0]).toEqual({
      action: 'D', filerCode: 'ABC', entryNumber: '12345676', districtPortOfEntry: PAYLOAD.location.portOfEntry, entryTypeCode: '01',
    });
    expect(filer.checkEntryFiler).toHaveBeenCalledWith(undefined, 'ABC-1234567-6');
    expect(transmit.transmitNative).toHaveBeenCalledWith(expect.objectContaining({ action: 'D', entryNumber: 'ABC12345676' }));
  });

  it('says what is missing when an entry with no accepted version on record cannot be identified', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED', payload: { ...PAYLOAD, entryNumber: 'ABC-99' } });
    expect(await transmitEntryNative({ ...ARGS, action: 'DELETE' })).toMatchObject({ httpStatus: 422, body: { code: 'ENTRY_DATA_INCOMPLETE' } });
    expect(transmit.transmitNative).not.toHaveBeenCalled();
  });

  it('refuses a single transaction bond without its amount', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, payload: { ...PAYLOAD, bond: { type: '9', suretyCode: '123', taxId: '57-123456789' } } });
    const out = await transmitEntryNative(ARGS);
    expect(out).toMatchObject({ httpStatus: 422, body: { code: 'ENTRY_DATA_INCOMPLETE', error: 'A single transaction bond needs its amount' } });
  });

  // ENT-01 (testing week): the wizard showed "lines[0].parties[S]mandatory for
  // entry type 01 (ESF-134)", which no user can act on.
  it('words line-party issues so a user can act on them', async () => {
    engine.validateEntrySummary.mockReturnValue([{ severity: 'F', field: 'lines[0].parties[S]', message: 'mandatory for entry type 01 (ESF-134)' }]);
    const out = await transmitEntryNative(ARGS);
    expect((out.body as { issues: Array<{ message: string }> }).issues[0].message).toBe('Line 1 needs a Buyer party with its tax ID (CBP "sold to" party, required for this entry type).');
  });

  it('returns CBP-rule issues from the engine validator before any claim', async () => {
    engine.validateEntrySummary.mockReturnValue([{ severity: 'F', field: 'payment', message: 'statement date on a holiday' }]);
    const out = await transmitEntryNative(ARGS);
    expect(out).toMatchObject({ httpStatus: 422, body: { code: 'ENTRY_DATA_INCOMPLETE' } });
    expect(prisma.abiDocument.updateMany).not.toHaveBeenCalled();
  });

  it('says so when the send provably never left, and hands over what to put back', async () => {
    sendReturns({ status: 'FAILED', lastError: 'refused' });
    const out = await transmitEntryNative(ARGS);
    expect(priorState()).toMatchObject({ kind: 'abi_document', status: 'DRAFT', releaseRequested: false });
    expect(out.httpStatus).toBe(502);
  });

  it('keeps the release request CBP holds, to put back when nothing reached CBP', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue({ ...DOC, status: 'ACCEPTED', cbpState: 'ON_FILE', entrySummaryStatus: 'ACCEPTED', releaseRequested: true });
    sendReturns({ status: 'FAILED', lastError: 'refused' });
    await transmitEntryNative({ ...ARGS, action: 'REPLACE' });
    expect(priorState().releaseRequested).toBe(true);
  });

  it('refuses to claim an entry edited after it was built, so CBP gets what the row holds', async () => {
    await transmitEntryNative(ARGS);
    expect(prisma.abiDocument.updateMany.mock.calls[0][0].where).toMatchObject({ payload: { equals: PAYLOAD } });
  });

  it('returns 409 when the entry was taken by another send, or edited meanwhile', async () => {
    prisma.abiDocument.updateMany.mockResolvedValue({ count: 0 });
    expect(await transmitEntryNative(ARGS)).toMatchObject({ httpStatus: 409, body: { code: 'ENTRY_ALREADY_PENDING' } });
    prisma.abiDocument.findUnique.mockResolvedValue({ version: 9 });
    expect(await transmitEntryNative(ARGS)).toMatchObject({ httpStatus: 409, body: { code: 'CHANGED_WHILE_SENDING' } });
    prisma.abiDocument.findUnique.mockReset();
  });
});

describe('agency (PGA) data', () => {
  const CONTACT = { name: 'A PERSON', phone: '2135550100', email: 'A@EXAMPLE.COM' };
  const US = { name: 'IMPORTER LLC', address1: '1 MAIN ST', city: 'LOS ANGELES', stateProvince: 'CA', zip: '90001', country: 'US' };
  const MAKER = { name: 'MAKER CO', address1: '8 INDUSTRIAL RD', city: 'SHENZHEN', country: 'CN' };
  const cosmetic = (over: Record<string, unknown> = {}) => ({
    agency: 'FDA',
    program: 'COS',
    data: {
      productCode: '53GK-05', intendedUseCode: '980.000', commonName: 'LIPSTICK', countryOfProduction: 'CN', arrivalTime: '1015',
      parties: [{ role: 'MF', party: MAKER }, { role: 'DEQ', party: MAKER }, { role: 'FD1', party: US, contact: CONTACT }, { role: 'DP', party: US }],
      ...over,
    },
  });
  const [manifest] = PAYLOAD.manifest;
  const [invoice] = manifest.invoices;
  const withPga = (pga: unknown[]) => ({
    ...DOC,
    payload: { ...PAYLOAD, manifest: [{ ...manifest, invoices: [{ ...invoice, items: [{ ...invoice.items[0], description: 'LIPSTICK', pga }] }] }] },
  });

  beforeEach(() => {
    flags.FDA_PGA = 'staff';
    flags.FDA_PGA_PROD_ENABLED = false;
    cfg.environment = 'CERT';
    prisma.user.findUnique.mockResolvedValue({ firstName: 'Ibrahim', lastName: 'Rayana', isPlatformAdmin: true });
    engine.toAeEntrySummaryInput.mockReturnValue({ districtPortOfEntry: '2704', lines: [{}] } as never);
  });

  it('puts the checked FDA set on the AE line', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue(withPga([cosmetic()]));
    const out = await transmitEntryNative(ARGS);
    expect(out.httpStatus).toBe(202);
    const pga = engine.buildEntrySummary.mock.calls[0][0].lines[0].pga;
    expect(pga.commercialDescription).toBe('LIPSTICK');
    expect(pga.sets).toMatchObject([{ kind: 'data', agencyCode: 'FDA', programCode: 'COS', intendedUseCode: '980.000' }]);
  });

  it('asks before sending despite agency warnings, and records who saw them', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue(withPga([cosmetic({ intendedUseCode: 'UNK' })]));
    const asked = await transmitEntryNative(ARGS);
    expect(asked).toMatchObject({ httpStatus: 409, body: { code: 'CBP_WARNINGS_UNACKNOWLEDGED' } });
    expect(asked.body.warnings).toEqual([{ code: 'FDA_INTENDED_USE_UNKNOWN', message: expect.stringMatching(/^Line 1: /) }]);
    expect(transmit.transmitNative).not.toHaveBeenCalled();
    const sent = await transmitEntryNative({ ...ARGS, acknowledgeWarnings: ['FDA_INTENDED_USE_UNKNOWN'] });
    expect(sent.httpStatus).toBe(202);
    expect(transmit.transmitNative.mock.calls[0][0].claim.audit.details).toMatchObject({ sentDespite: ['FDA_INTENDED_USE_UNKNOWN'] });
  });

  it('shows one warning per code, naming every line it is about', () => {
    const w = (line: number, code: string) => ({ severity: 'warning' as const, code, path: '', message: `Line ${line}: check it.` });
    expect(pgaSendWarnings([w(1, 'A'), w(2, 'A'), w(2, 'A'), w(3, 'B'), { ...w(4, 'C'), severity: 'error' }])).toEqual([
      { code: 'A', message: 'Line 1: check it. Line 2: check it.' },
      { code: 'B', message: 'Line 3: check it.' },
    ]);
  });

  it('refuses PGA data while FDA_PGA is off for the user, before any claim', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue(withPga([cosmetic()]));
    prisma.user.findUnique.mockResolvedValue({ firstName: 'A', lastName: 'B', isPlatformAdmin: false });
    expect((await transmitEntryNative(ARGS)).body).toMatchObject({ code: 'PGA_NOT_ENABLED' });
    flags.FDA_PGA = 'off';
    prisma.user.findUnique.mockResolvedValue({ firstName: 'A', lastName: 'B', isPlatformAdmin: true });
    expect((await transmitEntryNative(ARGS)).body).toMatchObject({ code: 'PGA_NOT_ENABLED' });
    expect(prisma.abiDocument.updateMany).not.toHaveBeenCalled();
  });

  it("keeps PGA data away from CBP's production environment until enabled", async () => {
    prisma.abiDocument.findFirst.mockResolvedValue(withPga([cosmetic()]));
    cfg.environment = 'PROD';
    expect((await transmitEntryNative(ARGS)).body).toMatchObject({ code: 'PGA_PROD_NOT_ENABLED' });
    flags.FDA_PGA_PROD_ENABLED = true;
    expect((await transmitEntryNative(ARGS)).httpStatus).toBe(202);
  });

  it('returns FDA errors with line paths before any claim', async () => {
    prisma.abiDocument.findFirst.mockResolvedValue(withPga([cosmetic({ productCode: '33LGT07' })]));
    const out = await transmitEntryNative(ARGS);
    expect(out).toMatchObject({ httpStatus: 422, body: { code: 'ENTRY_DATA_INCOMPLETE' } });
    expect((out.body as { issues: unknown[] }).issues).toEqual([
      expect.objectContaining({ record: 'PGA', field: 'lines[0].pga[0].data.productCode', code: 'FDA_PRODUCT_INDUSTRY', severity: 'error' }),
    ]);
    expect(prisma.abiDocument.updateMany).not.toHaveBeenCalled();
  });

  it('a delete carries no PGA data and needs no switch', async () => {
    flags.FDA_PGA = 'off';
    prisma.abiDocument.findFirst.mockResolvedValue({ ...withPga([cosmetic()]), cbpState: 'ON_FILE', status: 'ACCEPTED' });
    const out = await transmitEntryNative({ ...ARGS, action: 'DELETE' });
    expect(out.body).not.toMatchObject({ code: 'PGA_NOT_ENABLED' });
  });
});
