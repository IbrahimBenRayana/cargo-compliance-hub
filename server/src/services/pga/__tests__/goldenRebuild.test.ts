/**
 * The shared PGA engine must rebuild, byte for byte, the PGA lines of the
 * certification scenarios CBP accepted (FDA PGA spec, task 3):
 *   009 food with Prior Notice in the entry (SG ch. 9)
 *   083 food contact article, CCW (SG ch. 10)
 *   086 FDA disclaimer A
 *   085 NHTSA HS-7, through a test-only NHTSA adapter: the generality test.
 *     If the engine needs FDA-specific changes to carry it, the design is wrong.
 *
 * Inputs are written the way the wizard will hold them (declarations plus
 * the entry's own facts), not as engine records; the expected lines are the
 * reviewed goldens of the scenario harness.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPgaLine } from '../../../abi-engine/pga/builder.js';
import { DRY_RUN_PARAMS } from '../../../abi-engine/scenarios/index.js';
import { createPgaEngine } from '../engine.js';
import { fdaAdapter } from '../fda/adapter.js';
import type { PgaEntryContext, PgaPartyData } from '../types.js';
import type { FdaLineData } from '../fda/types.js';
import { nhtsaStubAdapter, type NhtsaStubData } from './nhtsaStub.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const GOLDEN_DIR = join(HERE, '../../../abi-engine/__tests__/golden/scenarios');

/** The OI and PG records of a scenario golden (one PGA-flagged line). */
function goldenPgaLines(id: string): string[] {
  const all = readFileSync(join(GOLDEN_DIR, `${id}.golden.txt`), 'utf8').split('\n');
  const start = all.findIndex((l) => l.startsWith('OI'));
  const out: string[] = [];
  for (const l of all.slice(start)) {
    if (!(l.startsWith('OI') || l.startsWith('PG'))) break;
    out.push(l);
  }
  return out;
}

const YEAR = DRY_RUN_PARAMS.currentYear;
const engine = createPgaEngine([fdaAdapter, nhtsaStubAdapter]);

const IMPORTER: PgaPartyData = {
  name: 'SIGMA TECHNOLOGY PARTNERS LLC',
  address1: '100 MARKET ST',
  city: 'LOS ANGELES',
  stateProvince: 'CA',
  country: 'US',
  zip: '90001',
};
const SIGNER = { name: 'IMRAN SIDDIQUE', phone: '2135550100', email: 'ISIDDIQUE@SIGMATECHLLC.COM' };

function build(commercialDescription: string, declarations: Parameters<typeof engine.toLineInput>[0]['declarations'], ctx: PgaEntryContext) {
  const issues = engine.check({ declarations }, ctx);
  expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
  const input = engine.toLineInput({ commercialDescription, declarations }, ctx);
  expect(input).toBeDefined();
  return buildPgaLine(input!);
}

describe('shared PGA engine rebuilds the certified scenarios', () => {
  it('009: food with Prior Notice in the entry (FOO/PRO, SG ch. 9)', () => {
    const albion: PgaPartyData = { name: 'ALBION CONFECTIONS LTD', address1: '12 QUAY ROAD', city: 'FELIXSTOWE', country: 'GB' };
    const data: FdaLineData = {
      productCode: '33LGT07',
      commonName: 'CHOCOLATE CANDY, RETAIL PACKS',
      countryOfProduction: 'GB',
      countryOfShipment: 'GB',
      parties: [
        { role: 'MF', party: albion },
        { role: 'DEQ', party: albion },
        { role: 'FD1', party: IMPORTER, contact: SIGNER },
        { role: 'DFP', party: IMPORTER },
        { role: 'UC', party: IMPORTER },
        { role: 'PNS', party: IMPORTER, contact: SIGNER },
        { role: 'PNT', party: IMPORTER, contact: SIGNER },
        {
          role: 'FSV',
          party: { ...IMPORTER, identifiers: [{ type: 'DUNS', value: '123456789' }] },
          contact: { name: SIGNER.name, email: SIGNER.email },
        },
      ],
      affirmations: [{ code: 'PFR', value: '12345678901', role: 'MF' }],
      packaging: [{ quantityHundredths: 500, uom: 'KG' }],
      priorNotice: { kind: 'inEntry' },
    };
    // Vessel, voyage, containers, port and arrival are the entry's own
    // facts: the FDA panel reads them, it does not ask for them again.
    const ctx: PgaEntryContext = {
      entryType: '12',
      modeOfTransport: '11',
      carrierCode: 'MAEU',
      vesselName: 'EVER GIVEN',
      voyageNumber: '0823E',
      containers: ['MAEU1234567'],
      portOfUnlading: '3001',
      arrival: { dateMMDDCCYY: `0820${YEAR}`, timeHHMM: '0900' },
      now: new Date(`${YEAR}-08-19T09:00:00Z`),
    };
    const lines = build('CHOCOLATE CONFECTIONERY, RETAIL PACKS', [{ agency: 'FDA', program: 'FOO', processing: 'PRO', data }], ctx);
    expect(lines).toEqual(goldenPgaLines('009'));
  });

  it('083: food contact article (FOO/CCW, SG ch. 10)', () => {
    const nicsan: PgaPartyData = { name: 'NICSAN APPLIANCE WORKS', address1: '435 INDUSTRIAL RD', city: 'TAICHUNG', country: 'TW' };
    const data: FdaLineData = {
      productCode: '52AOJ51',
      intendedUseCode: '130.029',
      commonName: 'COFFEE MAKER',
      countryOfProduction: 'CN',
      parties: [
        { role: 'MF', party: { ...nicsan, identifiers: [{ type: 'FEI', value: '3004567891' }] } },
        { role: 'DEQ', party: nicsan },
        { role: 'FD1', party: IMPORTER, contact: { name: SIGNER.name, phone: '5715551234', email: SIGNER.email } },
        { role: 'DP', party: IMPORTER },
      ],
      packaging: [
        { quantityHundredths: 27734, uom: 'CS' },
        { quantityHundredths: 20000, uom: 'PCS' },
      ],
    };
    const ctx: PgaEntryContext = { entryType: '01', modeOfTransport: '11', arrival: { dateMMDDCCYY: `0820${YEAR}`, timeHHMM: '0900' } };
    const lines = build('ELECTRIC DRIP COFFEE MAKERS, HOUSEHOLD', [{ agency: 'FDA', program: 'FOO', processing: 'CCW', data }], ctx);
    expect(lines).toEqual(goldenPgaLines('083'));
  });

  it('086: FDA disclaimer A (program and processing carry FDA)', () => {
    const lines = build('RADIO BROADCAST RECEIVERS, HOUSEHOLD', [{ agency: 'FDA', disclaimer: 'A' }], { entryType: '01' });
    expect(lines).toEqual(goldenPgaLines('086'));
  });

  it('085: NHTSA HS-7 through a test-only adapter on the same engine', () => {
    const data: NhtsaStubData = {
      tradeName: 'ABC',
      model: 'UTV-001',
      vin: 'TEST-VIN-NUMBER',
      offRoadType: 'OFF1',
      modelYear: '2008',
      importer: IMPORTER,
      importerContact: { name: SIGNER.name, email: SIGNER.email },
      certifier: { name: SIGNER.name, phone: SIGNER.phone },
      box: '8',
      signedMMDDCCYY: `0820${YEAR}`,
    };
    const lines = build('SNOWMOBILE, NOT FOR ON-ROAD USE', [{ agency: 'NHT', program: 'OFF', data }], { entryType: '01' });
    expect(lines).toEqual(goldenPgaLines('085'));
  });
});
