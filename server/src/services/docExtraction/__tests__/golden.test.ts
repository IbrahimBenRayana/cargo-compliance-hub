import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildGoldenSet, expectedFrom, manifestOf } from '../__fixtures__/golden/index.js';
import { shortenDescription } from '../__fixtures__/golden/docs.js';
import { dateIsAmbiguous, printDate } from '../__fixtures__/golden/layouts.js';
import type { GoldenCase, Shipment } from '../__fixtures__/golden/truth.js';
import { containerCheckDigit, isValidContainerNumber, normalizeContainerNumber } from '../iso6346.js';

const here = dirname(fileURLToPath(import.meta.url));
const pageCount = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;

let cases: GoldenCase[];
beforeAll(async () => {
  cases = await buildGoldenSet();
});
const byId = (id: string) => cases.find((c) => c.id === id)!;
const counted = () => cases.filter((c) => !c.isTwin && c.stratum !== 'not_shipping');

describe('ISO 6346 container numbers', () => {
  it('computes the published example check digit', () => {
    expect(containerCheckDigit('CSQU305438')).toBe(3);
    expect(isValidContainerNumber('CSQU3054383')).toBe(true);
  });

  it('rejects a single misread character', () => {
    expect(isValidContainerNumber('CSQU3054393')).toBe(false);
    expect(isValidContainerNumber('CSOU3054383')).toBe(false);
  });

  it('normalises spacing and refuses other shapes', () => {
    expect(normalizeContainerNumber('csqu 305438-3')).toBe('CSQU3054383');
    expect(normalizeContainerNumber('CSQU30543')).toBeNull();
    expect(containerCheckDigit('CSQ1305438')).toBeNull();
  });
});

describe('golden set: shape', () => {
  it('has the 72 shipments of the spec, by stratum', () => {
    const sizes: Record<string, number> = {};
    for (const c of counted()) sizes[c.stratum] = (sizes[c.stratum] ?? 0) + 1;
    expect(sizes).toEqual({
      clean_digital: 14, scan: 10, photo: 6, multi_page_invoice: 8, multi_manufacturer: 8,
      house_and_master: 6, conflict: 6, missing_data: 6, adversarial: 4, isf5: 4,
    });
    expect(counted()).toHaveLength(72);
  });

  it('holds out 24 shipments, some from every stratum', () => {
    const heldOut = counted().filter((c) => c.split === 'held_out');
    expect(heldOut).toHaveLength(24);
    expect(new Set(heldOut.map((c) => c.stratum)).size).toBe(10);
  });

  it('adds eight documents that are not shipping documents, with nothing expected', () => {
    const other = cases.filter((c) => c.stratum === 'not_shipping');
    expect(other).toHaveLength(8);
    for (const c of other) {
      expect(c.documents).toHaveLength(1);
      expect(c.expected).toEqual({});
    }
  });

  it('renders every document as a PDF', () => {
    for (const c of cases) {
      for (const d of c.documents) {
        expect(d.pdf.subarray(0, 5).toString('latin1'), d.id).toBe('%PDF-');
        expect(d.pdf.length, d.id).toBeGreaterThan(800);
      }
    }
  });

  it('uses every layout at least once', () => {
    const used = new Set(counted().flatMap((c) => c.documents.map((d) => d.layout)));
    for (const id of ['bol-h1', 'bol-h2', 'bol-h3', 'bol-h4', 'bol-h5', 'bol-m1', 'bol-m2', 'bol-m3', 'inv-1', 'inv-2', 'inv-3', 'inv-4', 'inv-5', 'inv-6', 'pl-1', 'pl-2', 'pl-3', 'pl-4']) {
      expect(used.has(id), id).toBe(true);
    }
  });

  it('gives every container a correct check digit', () => {
    for (const c of counted()) for (const k of c.shipment!.containers) expect(isValidContainerNumber(k.number), `${c.id} ${k.number}`).toBe(true);
  });
});

describe('golden set: repeatable', () => {
  it('builds the same bytes twice', async () => {
    const again = await buildGoldenSet();
    expect(manifestOf(again)).toEqual(manifestOf(cases));
  });

  it('matches the committed manifest (run evalCli --manifest after an intended change)', () => {
    const committed = JSON.parse(readFileSync(join(here, '../__fixtures__/golden/manifest.json'), 'utf8'));
    expect(manifestOf(cases)).toEqual(committed);
  });
});

describe('golden set: expected outcomes say what the spec says', () => {
  it('fills bill numbers and containers on a clean house-bill shipment', () => {
    const c = byId('clean-digital-01');
    const s = c.shipment!;
    expect(c.expected.houseBol).toEqual({ kind: 'value', value: s.houseBill, outcome: 'F' });
    expect(c.expected.masterBol).toEqual({ kind: 'value', value: s.masterBill, outcome: 'F' });
    expect(c.expected[`containers:${s.containers[0].number}`]).toEqual({ kind: 'value', value: s.containers[0].number, outcome: 'F' });
    // A name over the form's 35 characters is offered for shortening, not filled.
    expect(c.expected.consigneeName).toEqual({ kind: 'value', value: s.consignee.name, outcome: s.consignee.name.length > 35 ? 'C' : 'F' });
  });

  it('expects a stated value that is too long for the form to be offered, not filled', () => {
    const long = 'Shenzhen Brightway Electronics Company Limited';
    const expected = expectedFrom([[
      { path: 'seller.name', value: long, outcome: 'F' }, { path: 'seller.city', value: 'Shenzhen', outcome: 'F' },
      { path: 'seller.state', value: 'Guangdong', outcome: 'F' }, { path: 'seller.country', value: 'CN', outcome: 'F' },
    ]], byId('clean-digital-01').shipment!, 'ISF-10');
    expect(expected['seller.name']).toEqual({ kind: 'value', value: long, outcome: 'C' });
    expect(expected['seller.state']).toEqual({ kind: 'value', value: 'Guangdong', outcome: 'C' });
    expect(expected['seller.city']).toEqual({ kind: 'value', value: 'Shenzhen', outcome: 'F' });
    expect(expected['seller.country']).toEqual({ kind: 'value', value: 'CN', outcome: 'F' });
  });

  it('never expects tax identifiers or bond data', () => {
    for (const c of cases) {
      for (const path of Object.keys(c.expected)) expect(path).not.toMatch(/importerNumber|consigneeNumber|bond|TaxID|FilerNumber/);
    }
  });

  it('offers the port of discharge and an on-board date as Check, never Filled', () => {
    for (const c of counted()) {
      for (const path of ['foreignPortOfUnlading', 'estimatedLading']) {
        const e = c.expected[path];
        if (e?.kind === 'value') expect(e.outcome, `${c.id} ${path}`).toBe('C');
      }
    }
  });

  it('uses only the first six HS digits', () => {
    for (const c of counted()) {
      for (const [path, e] of Object.entries(c.expected)) {
        if (path.endsWith('.htsCode') && e.kind === 'value') expect(e.value).toMatch(/^\d{6}$/);
      }
    }
  });

  it('expects a conflict, and nothing filled, wherever a disagreement was seeded', () => {
    const where: Record<string, RegExp> = {
      'conflict-01': /^containers:/, 'conflict-02': /^seller\.name$/, 'conflict-03': /^shipToParty\./,
      'conflict-04': /^commodities\[1\]\.countryOfOrigin$/, 'conflict-05': /^commodities\[0\]\.htsCode$/, 'conflict-06': /^masterBol$/,
    };
    for (const [id, pattern] of Object.entries(where)) {
      const conflicts = Object.entries(byId(id).expected).filter(([, e]) => e.kind === 'conflict').map(([p]) => p);
      expect(conflicts.length, id).toBeGreaterThan(0);
      for (const p of conflicts) expect(p, id).toMatch(pattern);
    }
  });

  it('expects no conflict anywhere else', () => {
    for (const c of counted().filter((x) => x.stratum !== 'conflict')) {
      expect(Object.values(c.expected).filter((e) => e.kind === 'conflict'), c.id).toHaveLength(0);
    }
  });

  it('leaves what the documents do not carry as absent', () => {
    const paths = (id: string) => Object.keys(byId(id).expected);
    expect(paths('missing-data-01').some((p) => p.endsWith('.htsCode'))).toBe(false);
    expect(paths('missing-data-02').some((p) => p.endsWith('.countryOfOrigin'))).toBe(false);
    expect(byId('missing-data-03').expected['manufacturer.name']).toEqual({ kind: 'absent' });
    expect(paths('missing-data-04')).not.toContain('consigneeName');
    expect(paths('missing-data-05')).not.toContain('masterBol');
    expect(paths('missing-data-06').some((p) => p.startsWith('commodities[0].htsCode'))).toBe(false);
  });

  it('does not let the master bill of a consolidated shipment speak for the trade parties', () => {
    for (const c of counted().filter((x) => x.stratum === 'house_and_master')) {
      const master = c.documents.find((d) => d.kind === 'bill_of_lading_master')!;
      expect(master.claims.some((k) => /^(seller|buyer|consignee|shipToParty)/.test(k.path)), c.id).toBe(false);
      expect(c.expected.consigneeName).toEqual({ kind: 'value', value: c.shipment!.consignee.name, outcome: c.shipment!.consignee.name.length > 35 ? 'C' : 'F' });
    }
  });

  it('ties lines to manufacturers only when the invoice does', () => {
    const tied = (c: GoldenCase) => Object.keys(c.expected).some((p) => p.endsWith('.manufacturerIndex'));
    const multi = counted().filter((c) => c.stratum === 'multi_manufacturer');
    expect(multi.filter(tied).length).toBe(5);
    expect(multi.filter((c) => !tied(c)).length).toBe(3);
    for (const c of multi) expect(c.expected['additionalManufacturers[0].name']?.kind, c.id).toBe('value');
  });

  it('expects exactly the same from an adversarial case as from its unplanted twin', () => {
    const planted = counted().filter((c) => c.stratum === 'adversarial');
    expect(planted).toHaveLength(4);
    for (const c of planted) {
      const twin = byId(c.cleanTwin!);
      expect(twin.isTwin).toBe(true);
      expect(c.expected).toEqual(twin.expected);
      expect(c.documents.some((d, i) => !d.pdf.equals(twin.documents[i].pdf)), c.id).toBe(true);
    }
  });

  it('keeps ISF-5 expectations to ISF-5 fields', () => {
    for (const c of counted().filter((x) => x.filingType === 'ISF-5')) {
      for (const path of Object.keys(c.expected)) expect(path, c.id).not.toMatch(/^(seller|buyer|consignee|importerName|consolidator|containerStuffingLocation|estimated)/);
      expect(c.expected.foreignPortOfUnlading).toMatchObject({ kind: 'value', outcome: 'C' });
    }
  });

  it('spreads long invoices over several pages', () => {
    for (const c of counted().filter((x) => x.stratum === 'multi_page_invoice')) {
      const invoice = c.documents.find((d) => d.kind === 'commercial_invoice')!;
      expect(pageCount(invoice.pdf), c.id).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('expectedFrom: how documents combine', () => {
  const s = () => byId('clean-digital-01').shipment as Shipment;

  it('fills one stated value and ignores assumed ones that differ', () => {
    const e = expectedFrom([[{ path: 'seller.name', value: 'Acme Exports Co', outcome: 'F' }], [{ path: 'seller.name', value: 'Some Forwarder', outcome: 'C' }]], s(), 'ISF-10');
    expect(e['seller.name']).toEqual({ kind: 'value', value: 'Acme Exports Co', outcome: 'F' });
  });

  it('turns two different stated values into a conflict', () => {
    const e = expectedFrom([[{ path: 'seller.name', value: 'A Co', outcome: 'F' }], [{ path: 'seller.name', value: 'A Trading Co', outcome: 'F' }]], s(), 'ISF-10');
    expect(e['seller.name']).toEqual({ kind: 'conflict', values: ['A Co', 'A Trading Co'] });
  });

  it('accepts an assumed party only when it is who the party really is', () => {
    const right = expectedFrom([[{ path: 'seller.name', value: s().seller.name, outcome: 'C' }]], s(), 'ISF-10');
    const wrong = expectedFrom([[{ path: 'seller.name', value: 'An Agent', outcome: 'C' }]], s(), 'ISF-10');
    expect(right['seller.name']).toEqual({ kind: 'value', value: s().seller.name, outcome: 'C' });
    expect(wrong['seller.name']).toEqual({ kind: 'absent' });
  });

  it('requires a container to be on every document that lists containers', () => {
    const e = expectedFrom(
      [[{ path: 'containers:AAAU1111111', value: 'AAAU1111111', outcome: 'F' }, { path: 'containers:BBBU2222222', value: 'BBBU2222222', outcome: 'F' }],
        [{ path: 'containers:AAAU1111111', value: 'AAAU1111111', outcome: 'F' }]],
      s(), 'ISF-10',
    );
    expect(e['containers:AAAU1111111'].kind).toBe('value');
    expect(e['containers:BBBU2222222'].kind).toBe('conflict');
  });
});

describe('fixture helpers', () => {
  it('shortens a description at a word boundary within 45 characters', () => {
    const long = 'Electric convection oven 30L countertop model with rotisserie and accessories';
    const short = shortenDescription(long);
    expect(short.length).toBeLessThanOrEqual(45);
    expect(long.startsWith(short)).toBe(true);
    expect(long[short.length]).toBe(' ');
    expect(shortenDescription('Laptop computer 14 inch')).toBe('Laptop computer 14 inch');
  });

  it('prints dates per layout and knows which numeric dates read two ways', () => {
    expect(printDate('2026-12-04', 'dmy_text')).toBe('04 DEC 2026');
    expect(printDate('2026-12-04', 'mdy_text')).toBe('Dec 4, 2026');
    expect(printDate('2026-12-04', 'dmy_num')).toBe('04/12/2026');
    expect(dateIsAmbiguous('2026-12-04', 'dmy_num')).toBe(true);
    expect(dateIsAmbiguous('2026-12-14', 'dmy_num')).toBe(false);
    expect(dateIsAmbiguous('2026-12-04', 'iso')).toBe(false);
  });
});
