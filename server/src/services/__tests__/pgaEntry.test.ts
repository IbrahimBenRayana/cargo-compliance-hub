/**
 * Agency (PGA) data on an entry, end to end (FDA PGA spec, task 4): the
 * payload carries per-item declarations, the shared engine checks and maps
 * them, and the AE carries them after the line's 50-record.
 */
import { describe, it, expect } from 'vitest';
import { abiDocumentBodySchema } from '../../schemas/abiDocument.js';
import { migrateV1ToV2 } from '../../abi-engine/payload/migrateV1.js';
import { enrichWithDuty, StaticRateSource } from '../../abi-engine/duty/engine.js';
import { toAeEntrySummaryInput } from '../../abi-engine/payload/toAeInput.js';
import { buildEntrySummary } from '../../abi-engine/ae/builder.js';
import { hasNativeOnlyData, mapABIDocumentToCC } from '../abiDocumentMapper.js';
import { entryPga, payloadHasPga, pgaEntryContext, pgaSaveRefusal } from '../pga/index.js';
import type { PgaDeclaration } from '../pga/types.js';
import type { AbiDocumentBody } from '../abi/types.js';
import { entryBody } from './fixtures/entryBody.js';

const RATES = new StaticRateSource({ '3304100000': { general: 'Free', special: '' } });

const COSMETIC: PgaDeclaration = {
  agency: 'FDA',
  program: 'COS',
  data: {
    productCode: '53GK-05',
    intendedUseCode: '980.000',
    commonName: 'LIPSTICK',
    countryOfProduction: 'CN',
    arrivalTime: '1015',
    parties: [
      { role: 'MF', party: { name: 'SHENZHEN BEAUTY CO', address1: '8 INDUSTRIAL RD', city: 'SHENZHEN', country: 'CN' } },
      { role: 'DEQ', party: { name: 'SHENZHEN BEAUTY CO', address1: '8 INDUSTRIAL RD', city: 'SHENZHEN', country: 'CN' } },
      {
        role: 'FD1',
        party: { name: 'SIGMA TECHNOLOGY PARTNERS LLC', address1: '1 MAIN ST', city: 'LOS ANGELES', stateProvince: 'CA', zip: '90001', country: 'US' },
        contact: { name: 'A PERSON', phone: '2135550100', email: 'A@EXAMPLE.COM' },
      },
      { role: 'DP', party: { name: 'SIGMA TECHNOLOGY PARTNERS LLC', address1: '1 MAIN ST', city: 'LOS ANGELES', stateProvince: 'CA', zip: '90001', country: 'US' } },
    ],
  },
};

function withPga(pga: PgaDeclaration[] | undefined): AbiDocumentBody {
  const body = entryBody({ hts: '3304100000' });
  const item = body.manifest[0].invoices[0].items[0];
  item.description = 'LIPSTICK, RETAIL PACKS';
  if (pga) item.pga = pga;
  return body;
}

describe('payload', () => {
  it('accepts PGA declarations on an item and checks the envelope', () => {
    expect(abiDocumentBodySchema.safeParse(withPga([COSMETIC])).success).toBe(true);
    expect(abiDocumentBodySchema.safeParse(withPga([{ ...COSMETIC, agency: 'fda' }])).success).toBe(false);
    expect(abiDocumentBodySchema.safeParse(withPga([{ agency: 'FDA', disclaimer: 'Z' as never }])).success).toBe(false);
  });

  it('keeps the declarations through parsing', () => {
    const parsed = abiDocumentBodySchema.parse(withPga([COSMETIC]));
    expect(parsed.manifest[0].invoices[0].items[0].pga).toEqual([COSMETIC]);
  });

  it('knows when a payload carries PGA data, drafts included', () => {
    expect(payloadHasPga(withPga([COSMETIC]))).toBe(true);
    expect(payloadHasPga(withPga(undefined))).toBe(false);
    expect(payloadHasPga({ manifest: [{ invoices: [{}] }] })).toBe(false);
    expect(payloadHasPga(undefined)).toBe(false);
  });

  it('refuses to save PGA data while FDA_PGA is off (the default)', () => {
    expect(pgaSaveRefusal(withPga([COSMETIC]), true)).toMatchObject({ httpStatus: 403, body: { code: 'PGA_NOT_ENABLED' } });
    expect(pgaSaveRefusal(withPga(undefined), false)).toBeUndefined();
  });

  it('never goes through the CustomsCity fallback', () => {
    expect(hasNativeOnlyData(abiDocumentBodySchema.parse(withPga([COSMETIC])))).toBe(true);
    expect(hasNativeOnlyData(abiDocumentBodySchema.parse(withPga(undefined)))).toBe(false);
  });
});

describe('CustomsCity fallback', () => {
  it('never carries the pga field, even empty', () => {
    const doc = { payload: withPga([]) } as unknown as Parameters<typeof mapABIDocumentToCC>[0];
    expect(mapABIDocumentToCC(doc).body[0].manifest[0].invoices[0].items[0]).not.toHaveProperty('pga');
  });
});

describe('entry facts and checks', () => {
  it('reads mode, carrier, port and arrival from the entry', () => {
    expect(pgaEntryContext(withPga([COSMETIC]))).toMatchObject({
      entryType: '01',
      modeOfTransport: '11',
      carrierCode: 'MAEU',
      portOfUnlading: '2704',
      arrival: { dateMMDDCCYY: '08142026' },
    });
  });

  it('reads the vessel from the entry instead of asking again', () => {
    const body = withPga([COSMETIC]);
    body.manifest[0].carrier.vesselName = 'EVER GIVEN';
    expect(pgaEntryContext(body).vesselName).toBe('EVER GIVEN');
  });

  it('roots issue paths at the AE line, and entry-level ones at the entry', () => {
    const body = withPga([{ ...COSMETIC, data: { ...COSMETIC.data as object, commonName: undefined } }]);
    body.dates.arrivalDate = '';
    const { issues, lines } = entryPga(body);
    expect(issues.map((i) => i.path)).toEqual(['lines[0].pga[0].data.commonName', 'entry.dates.arrivalDate']);
    expect(lines.size).toBe(0);
  });
});

describe('AE build', () => {
  it('puts the OI and PG records after the line 50-record', async () => {
    const body = withPga([COSMETIC]);
    const { issues, lines: pgaLines } = entryPga(body);
    expect(issues).toEqual([]);
    const input = toAeEntrySummaryInput(await enrichWithDuty(migrateV1ToV2(body), RATES, { applicabilityDate: '20260820' }), 'A');
    for (const [i, pga] of pgaLines) input.lines![i].pga = pga;
    const records = buildEntrySummary(input);
    const fifty = records.findIndex((r) => r.startsWith('50'));
    const oi = records.findIndex((r) => r.startsWith('OI'));
    expect(fifty).toBeGreaterThan(0);
    expect(oi).toBeGreaterThan(fifty);
    expect(records[oi].slice(10).trimEnd()).toBe('LIPSTICK, RETAIL PACKS');
    expect(records[oi + 1]).toMatch(/^PG01001FDACOS {28}980\.000/);
    expect(records.filter((r) => r.startsWith('PG19')).map((r) => r.slice(4, 7).trim())).toEqual(['MF', 'DEQ', 'FD1', 'DP']);
    expect(records.find((r) => r.startsWith('PG30'))).toMatch(/^PG30A081420261015/);
  });
});
