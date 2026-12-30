/** An entry's data as a cargo release of its own (docs/specs/release-first.md). */
import { describe, expect, it } from 'vitest';
import { buildCargoRelease } from '../../../abi-engine/cargoRelease/builder.js';
import { entryBody, type EntryBodyOptions } from '../../__tests__/fixtures/entryBody.js';
import { toCargoReleaseInput } from '../releaseInput.js';

const SELLER = { type: 'seller', name: 'Albion Ltd', address: '12 Quay Rd', city: 'Felixstowe', country: 'GB' };
const CONTACT = { name: "Jo O'Neil-Smith", phone: '(202) 555-0143' };

function body(opts: EntryBodyOptions = {}, change: (b: any) => void = () => {}) {
  const b = entryBody(opts) as any;
  b.ior.usImporterOfRecord = true;
  b.manifest[0].invoices[0].items[0].parties.push(SELLER);
  change(b);
  return b;
}
const map = (b: any, over: object = {}) => toCargoReleaseInput(b, { action: 'add', contact: CONTACT, requireIorDeclaration: true, ...over });
const wire = (b: any, over: object = {}) => {
  const out = map(b, over);
  if (!out.ok) throw new Error(JSON.stringify(out.issues));
  return buildCargoRelease(out.input).map((l) => l.trimEnd());
};
const issues = (b: any, over: object = {}) => {
  const out = map(b, over);
  return out.ok ? [] : out.issues.map((i) => i.field);
};

describe('toCargoReleaseInput', () => {
  it('builds the whole message from the entry', () => {
    const lines = wire(body({ ch99: ['99038803'] }));
    expect(lines).toMatchInlineSnapshot(`
      [
        "SE10ASP7  12345670 01EI 26-16475110011800000100002704",
        "SE11       Y123    EVER GIVEN",
        "SE13JO O NEIL SMITH                         2025550143",
        "SE15RMAEU123456789012                                      00000100     N",
        "SE20UIRY",
        "SE20BICN",
        "SE30SE ALBION LTD",
        "SE351512 QUAY RD",
        "SE36FELIXSTOWE                                                 GB",
        "SE30BY                                    EI 26-164751100",
        "SE30CN                                    EI 26-164751100",
        "SE40001CN LITHIUM ION BATTERY PACKS",
        "SE50MF SHENZHEN BATTERY CO",
        "SE55158 INDUSTRIAL RD",
        "SE56SHENZHEN                                    518000         CN",
        "SE6099038803",
        "SE6085076000300000010000",
      ]
    `);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(80);
  });

  it('reports master and house bills with the packages on the house bill only', () => {
    const lines = wire(body({}, (b) => { Object.assign(b.manifest[0].bill, { hBOL: 'HOUSE12345', houseIssuerCode: 'ABCD' }); })).filter((l) => l.startsWith('SE15'));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^SE15MMAEU123456789012 /);
    expect(lines[0].slice(59, 67).trim()).toBe('');
    expect(lines[1]).toMatch(/^SE15HABCDHOUSE12345 /);
    expect(lines[1].slice(59, 67)).toBe('00000100');
  });

  it('sends an air waybill without an issuer or a hyphen, and no vessel', () => {
    const lines = wire(body({}, (b) => {
      b.modeOfTransport = '40';
      b.manifest[0].bill = { type: 'M', mBOL: '020-12345675', hBOL: '020-12345675', groupBOL: 'N' };
      b.manifest[0].carrier = { code: 'LH' };
    }));
    expect(lines.find((l) => l.startsWith('SE15'))).toMatch(/^SE15R {4}02012345675 /);
    expect(lines.join('\n')).not.toContain('EVER GIVEN');
  });

  it('sends a truck bill as a simple bill under the carrier, and refuses a house bill', () => {
    const truck = (b: any) => { b.modeOfTransport = '30'; b.manifest[0].bill = { type: 'M', mBOL: 'PAPS123456', hBOL: '', groupBOL: 'N' }; b.manifest[0].carrier = { code: 'ABCD' }; };
    expect(wire(body({}, truck)).find((l) => l.startsWith('SE15'))).toMatch(/^SE15RABCDPAPS123456 /);
    expect(issues(body({}, (b) => { truck(b); b.manifest[0].bill.hBOL = 'H1'; }))).toContain('manifest[0].bill');
  });

  it.each([
    ['the prefix repeats the carrier', { mBOL: 'ABCDPAPS1234' }, 'ABCD', 'ABCDPAPS1234'],
    ['the issuer was typed', { mBOL: 'PAPS1234', issuerCode: 'wxyz' }, 'ABCD', 'WXYZPAPS1234'],
    ['the issuer was typed and is in the number', { mBOL: 'WXYZPAPS1234', issuerCode: 'WXYZ' }, 'ABCD', 'WXYZPAPS1234'],
  ])('names the issuer of a truck bill once: %s', (_name, bill, carrier, sent) => {
    const lines = wire(body({}, (b) => { b.modeOfTransport = '30'; b.manifest[0].bill = { type: 'M', groupBOL: 'N', ...bill }; b.manifest[0].carrier = { code: carrier }; }));
    expect(lines.find((l) => l.startsWith('SE15'))).toMatch(new RegExp(`^SE15R${sent} `));
  });

  it('refuses a FIRMS code that is not 4 characters', () => {
    expect(issues(body({}, (b) => { b.firms = 'Y12345'; }))).toEqual(['firms']);
  });

  it('carries a single transaction bond with its surety and amount, or says they are missing', () => {
    const lines = wire(body({}, (b) => { b.bond = { type: '9', suretyCode: '123', taxId: '', stbAmount: 90000 }; }));
    expect(lines).toEqual(expect.arrayContaining(['SE20V1 123', 'SE20AMT90000']));
    expect(issues(body({}, (b) => { b.bond = { type: '9', suretyCode: '123', taxId: '' }; }))).toEqual(['bond']);
  });

  it('declares the importer like the summary does, only once CBP takes it', () => {
    const forPrincipal = (b: any) => { Object.assign(b.ior, { usImporterOfRecord: false, brokerActingAsIor: true, principalOnPoa: '12-3456789' }); };
    expect(wire(body({}, forPrincipal)).filter((l) => /^SE20(UIR|BIC|PPA|PPT)/.test(l))).toEqual(['SE20UIRN', 'SE20BICY', 'SE20PPA12-3456789', 'SE20PPTEI']);
    expect(issues(body({}, (b) => { delete b.ior.usImporterOfRecord; }))).toEqual(['ior.usImporterOfRecord']);
    expect(wire(body(), { requireIorDeclaration: false }).join('\n')).not.toContain('SE20');
  });

  it('writes importer, buyer and consignee numbers in the form CBP takes', () => {
    const lines = wire(body({}, (b) => { b.ior.number = '123456789'; b.entryConsignee.taxId = '987654321'; }));
    expect(lines[0]).toContain('EI 12-3456789');
    expect(lines).toEqual(expect.arrayContaining([expect.stringMatching(/^SE30BY +EI 12-3456789$/), expect.stringMatching(/^SE30CN +EI 98-7654321$/)]));
  });

  it('adds up the values as the summary rounds them, line by line', () => {
    const lines = wire(body({ value: 100.5 }, (b) => { const { items } = b.manifest[0].invoices[0]; items.push({ ...items[0], values: { ...items[0].values, totalValueOfGoods: 200.4 } }); }));
    expect(lines[0].slice(39, 49)).toBe('0000000301');
    expect(lines.filter((l) => l.startsWith('SE60')).map((l) => Number(l.slice(14, 24)))).toEqual([101, 200]);
  });

  it('names every problem at once', () => {
    const found = issues(body({ hts: '850760', value: 0 }, (b) => {
      b.entryConsignee.taxId = ''; b.location.portOfEntry = ''; b.manifest[0].quantity = '0'; b.manifest[0].carrier.vesselName = ''; b.bond.type = '';
    }), { contact: { name: '', phone: '' } });
    expect(found).toEqual(expect.arrayContaining(['entryConsignee.taxId', 'location.portOfEntry', 'manifest[0].quantity', 'manifest.carrier.vesselName', 'bond.type', 'contact', 'lines[0].htsNumber', 'lines[0].value']));
  });

  it('refuses what cannot go before its summary', () => {
    expect(issues(body({ entryType: '86' }))).toContain('entryType');
    expect(issues(body({ entryType: '11', value: 2501 }))).toEqual(['entryType']);
    expect(wire(body({ entryType: '11', value: 2500 }))).toBeTruthy();
    expect(issues(body({ entryType: '11', value: 2501, hts: '9801001012' }))).toEqual([]);
    expect(issues(body({}, (b) => { b.modeOfTransport = '60'; }))).toContain('modeOfTransport');
  });

  it('says which line has no complete manufacturer', () => {
    const out = map(body({}, (b) => { const { items } = b.manifest[0].invoices[0]; items.push({ ...items[0], parties: [SELLER] }); }));
    expect(out).toMatchObject({ ok: false, issues: [{ field: 'parties', message: expect.stringMatching(/^Line 2 needs a manufacturer/) }] });
  });
});
