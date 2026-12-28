/**
 * CBP Form 7501-format PDF for entry documents. Rendered uncompressed in
 * tests so the content stream is grep-able for the block values.
 */
import { describe, it, expect } from 'vitest';
import { renderEntry7501Pdf } from '../entryPdf.js';
import { estimateDutyForBody } from '../dutyEstimate.js';
import { StaticRateSource } from '../../abi-engine/duty/engine.js';
import type { AbiDocumentBody } from '../abi/types.js';

function completeBody(): AbiDocumentBody {
  return {
    entryType: '01',
    modeOfTransport: '11',
    entryNumber: 'SP7-2000001-0',
    dates: { entryDate: '20260820', importDate: '20260815', arrivalDate: '20260814' },
    location: { portOfEntry: '2704', destinationStateUS: 'CA' },
    ior: { number: '26-164751100', name: 'SIGMA TECHNOLOGY PARTNERS LLC' },
    bond: { type: '8', suretyCode: '123', taxId: '26-164751100' },
    payment: { typeCode: 2, preliminaryStatementDate: '20260901' },
    firms: 'Y123',
    entryConsignee: {
      name: 'SIGMA TECHNOLOGY PARTNERS LLC',
      taxId: '26-164751100',
      address: '1 MAIN ST',
      city: 'LOS ANGELES',
      state: 'CA',
      postalCode: '90001',
      country: 'US',
    },
    manifest: [
      {
        bill: { type: 'M', mBOL: 'MAEU123456789012', hBOL: 'MAEU123456789012', groupBOL: 'N' },
        carrier: { code: 'MAEU' },
        ports: { portOfUnlading: '2704' },
        quantity: '100',
        quantityUOM: 'CTNS',
        invoices: [
          {
            purchaseOrder: 'PO-1',
            invoiceNumber: 'INV-1',
            exportDate: '20260801',
            relatedParties: 'N',
            countryOfExport: 'CN',
            currency: 'USD',
            exchangeRate: 1,
            items: [
              {
                sku: 'BAT-01',
                htsNumber: '8507600020',
                description: 'LITHIUM ION BATTERY PACKS',
                origin: { country: 'CN' },
                values: { currency: 'USD', exchangeRate: 1, totalValueOfGoods: 10000 },
                quantity1: '500 NO',
                weight: { gross: '2646', uom: 'L' },
                parties: [
                  { type: 'buyer', taxId: '26-164751100' },
                  { type: 'manufacturer', name: 'SHENZHEN BATTERY CO', city: 'SHENZHEN', country: 'CN' },
                ],
              },
            ],
          },
        ],
      },
    ],
  } as AbiDocumentBody;
}

const RATES = new StaticRateSource({ '8507600020': '3.4%' });
const rateText = async (hts: string) => (hts === '8507600020' ? '3.4%' : null);

/**
 * Decode the text pdfkit wrote into an uncompressed content stream.
 * Standard-font text lands as kerned hex arrays: `[<454e5452> 50 <59>] TJ`
 * — decode every <hex> run inside each TJ/Tj and join per operator, so
 * 'ENTR'+'Y SUMMAR'+'Y' greps as 'ENTRY SUMMARY'.
 */
function extractPdfText(raw: string): string {
  const out: string[] = [];
  const tjArrays = raw.matchAll(/\[((?:<[0-9a-fA-F]+>|\s|-?\d+(?:\.\d+)?)+)\]\s*TJ/g);
  for (const m of tjArrays) {
    const text = [...m[1].matchAll(/<([0-9a-fA-F]+)>/g)]
      .map(h => Buffer.from(h[1], 'hex').toString('latin1'))
      .join('');
    out.push(text);
  }
  for (const m of raw.matchAll(/<([0-9a-fA-F]+)>\s*Tj/g)) {
    out.push(Buffer.from(m[1], 'hex').toString('latin1'));
  }
  return out.join('\n');
}

type Filer = Parameters<typeof renderEntry7501Pdf>[0]['filer'];

async function render(status: string, edit?: (b: AbiDocumentBody) => void, filer?: Filer, onFileUncertain = false) {
  const body = completeBody();
  edit?.(body);
  const estimate = await estimateDutyForBody(body, RATES);
  const buffer = await renderEntry7501Pdf({
    doc: {
      id: 'doc-1',
      status,
      onFileUncertain,
      entryNumber: 'SP7-2000001-0',
      sentAt: status === 'DRAFT' ? null : new Date('2026-08-20T12:00:00Z'),
    },
    body,
    estimate,
    rateText,
    orgName: 'US Imports Inc.',
    filer,
    compress: false,
  });
  return extractPdfText(buffer.toString('latin1'));
}

describe('renderEntry7501Pdf', () => {
  it('never calls an entry accepted after a rejected replacement', async () => {
    const pdf = await render('ACCEPTED', undefined, undefined, true);
    expect(pdf).toContain('REPLACEMENT REJECTED, CHECK ACE');
    expect(pdf).not.toMatch(/MyCargoLens . ACCEPTED/);
  });

  it('renders the 7501 header blocks with entry identity', async () => {
    const pdf = await render('ACCEPTED');
    expect(pdf).toContain('ENTRY SUMMARY');
    expect(pdf).toContain('CBP Form 7501');
    expect(pdf).toContain('SP7-2000001-0');
    expect(pdf).toContain('SIGMA TECHNOLOGY PARTNERS LLC');
    // Block 2 entry type, block 6 port, block 8 carrier SCAC
    expect(pdf).toContain('01 - Consumption');
    expect(pdf).toContain('2704');
    expect(pdf).toContain('MAEU');
  });

  // ENT-07 (testing week): block 19 was always blank and type 03 had no name.
  it('prints the foreign port of lading in block 19', async () => {
    const pdf = await render('DRAFT', (b) => { b.manifest[0].ports.foreignPortOfLading = '57069'; });
    expect(pdf).toContain('57069');
  });

  it('names entry type 03', async () => {
    const pdf = await render('DRAFT', (b) => { b.entryType = '03'; });
    expect(pdf).toContain('03 - AD/CVD');
  });

  it('renders line items with HTS, origin, value, rate, and duty', async () => {
    const pdf = await render('ACCEPTED');
    expect(pdf).toContain('8507.60.0020');
    expect(pdf).toContain('LITHIUM ION BATTERY PACKS');
    expect(pdf).toContain('CN');
    expect(pdf).toContain('10,000');
    expect(pdf).toContain('3.4%');
    // 3.4% of $10,000 line duty
    expect(pdf).toContain('340.00');
  });

  it('prints each chapter 99 number above the base with its own rate and duty (MHT-10)', async () => {
    const body = completeBody();
    body.manifest[0].invoices[0].items[0].additionalHtsNumbers = ['99030531', '99038803'];
    const texts: Record<string, string> = {
      '8507600020': '3.4%',
      '99038803': 'The duty provided in the applicable subheading + 25%',
      '99030531': 'The duty provided in the applicable subheading + 12.5%',
    };
    const estimate = await estimateDutyForBody(body, new StaticRateSource(texts));
    const buffer = await renderEntry7501Pdf({
      doc: { id: 'doc-1', status: 'ACCEPTED', onFileUncertain: false, entryNumber: 'SP7-2000001-0', sentAt: new Date('2026-08-20T12:00:00Z') },
      body,
      estimate,
      rateText: async (hts) => texts[hts] ?? null,
      orgName: 'US Imports Inc.',
      compress: false,
    });
    const pdf = extractPdfText(buffer.toString('latin1'));
    expect(pdf).toContain('9903.88.03');
    expect(pdf).toContain('9903.05.31');
    expect(pdf).toContain('+ 25%');
    expect(pdf).toContain('2,500.00');
    expect(pdf).toContain('1,250.00');
    expect(pdf).toContain('340.00');
    // 301 before NT52 before the base, whatever order they were entered in.
    expect(pdf.indexOf('9903.88.03')).toBeLessThan(pdf.indexOf('9903.05.31'));
    expect(pdf.indexOf('9903.05.31')).toBeLessThan(pdf.indexOf('8507.60.0020'));
  });

  it('renders the fee summary (41-44) from the duty estimate', async () => {
    const pdf = await render('ACCEPTED');
    expect(pdf).toContain('34.64'); // MPF
    expect(pdf).toContain('12.50'); // HMF
    expect(pdf).toContain('387.14'); // grand total
  });

  it('prints the manufacturer MID the entry sends, and none when that could not be sent', async () => {
    const maker = (over: object) => (b: AbiDocumentBody) => { Object.assign(b.manifest[0].invoices[0].items[0].parties[1], { name: 'Ørsted Shoes', address: '25–27 Calle', city: 'Lisbon', country: undefined, ...over }); };
    expect(await render('ACCEPTED', maker({}))).toContain('CNORSSHO2527LIS');
    expect(await render('ACCEPTED', maker({ name: '深圳 Battery' }))).not.toContain('CNBATTER');
  });

  it('derives the manufacturer MID for block 13', async () => {
    const pdf = await render('ACCEPTED');
    expect(pdf).toContain('CNSHEBATSHE');
  });

  it('watermarks non-accepted statuses and not accepted ones', async () => {
    const draft = await render('DRAFT');
    expect(draft).toContain('DRAFT');
    expect(draft).toContain('NOT FILED');

    const accepted = await render('ACCEPTED');
    expect(accepted).not.toContain('NOT FILED');
  });

  it('leaves amounts out when the estimate is unavailable', async () => {
    const body = completeBody();
    const buffer = await renderEntry7501Pdf({
      doc: { id: 'doc-1', status: 'DRAFT', onFileUncertain: false, entryNumber: 'SP7-2000001-0', sentAt: null },
      body,
      estimate: { estimable: false, issues: [{ field: 'x', message: 'missing' }] },
      rateText: async () => null,
      orgName: 'US Imports Inc.',
      compress: false,
    });
    const pdf = extractPdfText(buffer.toString('latin1'));
    expect(pdf).toContain('ENTRY SUMMARY');
    expect(pdf).not.toContain('387.14');
  });

  it('says it is a data copy, not the official form, on every page', async () => {
    const pdf = await render('ACCEPTED', (b) => {
      const [item] = b.manifest[0].invoices[0].items;
      b.manifest[0].invoices[0].items = Array.from({ length: 40 }, () => ({ ...item }));
    });
    expect(pdf).toContain('ENTRY SUMMARY DATA COPY');
    expect(pdf.match(/Not the official CBP Form 7501/g)!.length).toBeGreaterThanOrEqual(2);
  });

  it('names the filer whose code is on the entry, with address and phone', async () => {
    const pdf = await render('ACCEPTED', undefined, {
      name: 'Harbor Test Brokerage', filerCode: 'SP7', phone: '310 555 0100',
      address: { street: '9 DOCK RD', city: 'LONG BEACH', state: 'CA', zip: '90802', country: 'US' },
    });
    expect(pdf).toContain('46. Broker/Filer Information Name (Last, First, M.I.) and Phone Number');
    expect(pdf).toContain('Harbor Test Brokerage');
    expect(pdf).toContain('9 DOCK RD, LONG BEACH, CA, 90802, US');
    expect(pdf).toContain('310 555 0100');
    expect(pdf).toContain('Filer code SP7');
  });

  it('does not present the account as the filer when the entry carries another filer code', async () => {
    const pdf = await render('DRAFT', undefined, { name: 'Harbor Test Brokerage', filerCode: 'ZZ9', phone: null, address: null });
    expect(pdf).not.toContain('Harbor Test Brokerage');
    expect(pdf).toContain('Filer code SP7');
    expect(pdf).toContain('Name not on record');
  });

  it('says what is not on record instead of leaving it out, and shows no signature', async () => {
    const pdf = await render('ACCEPTED', undefined, { name: 'Harbor Test Brokerage', filerCode: 'SP7', phone: null, address: null });
    expect(pdf).toContain('Address not on record');
    expect(pdf).toContain('Phone not on record');
    expect(pdf).toContain('45. Declarant Name (Last, First, M.I.), Title, Signature, Date');
    expect(pdf).toContain('Not signed. This is a data copy.');
  });

  it('prints the entry number with hyphens when only the bare number is stored', async () => {
    const pdf = await render('ACCEPTED', (b) => { b.entryNumber = 'SP720000010'; });
    expect(pdf).toContain('SP7-2000001-0');
  });

  it('numbers and names all 47 blocks as CBP Form 7501 (11/26) does', async () => {
    const pdf = await render('ACCEPTED');
    expect(pdf).toContain('block numbers of CBP Form 7501 (11/26)');
    for (const title of [
      '1. Filer Code/Entry Number', '2. Entry Type', '3. Summary Date', '4. Surety Number', '5. Bond Type', '6. Port Code', '7. Entry Date',
      '8. Importing Carrier', '9. Mode of Transport', '10. Country of Origin', '11. Import Date', '12. B/L or AWB Number', '13. Manufacturer ID',
      '14. Exporting Country', '15. Export Date', '16. I.T. Number', '17. I.T. Date', '18. Missing Docs', '19. Foreign Port of Lading',
      '20. U.S. Port of Unlading', '21. Country of Melt and Pour', '22. Primary Country of Smelt', '23. Secondary Country of Smelt',
      '24. Country of Cast', '25. Location of Goods/G.O. Number', '26. Consignee Number', '27. Importer Number', '28. Reference Number',
      '29. Ultimate Consignee Name (Last, First, M.I.) and Address', '30. Importer of Record Name and Address',
      '31. Line No.', '32. Description of Merchandise', '33. A. HTSUS No.', 'B. AD/CVD No.', '34. A. Gross Weight', 'B. Manifest Qty.',
      '35. Net Quantity in', '36. A. Entered Value', 'C. Relationship', '37. A. HTSUS Rate', 'B. AD/CVD Rate', '38. Duty and',
      'Other Fee Summary (for Block 43)', '39. Total Entered Value',
      '40. Declaration of Importer of Record (Owner or Purchaser) or Authorized Agent', '41. Duty', '42. Tax', '43. Other', '44. Total',
      '45. Declarant Name', '46. Broker/Filer Information', '47. Broker/Importer File Number',
    ]) expect(pdf.split('\n').some((l) => l.startsWith(title)), title).toBe(true);
  });

  /** The text runs printed directly after a label. */
  const after = (pdf: string, label: string) => {
    const lines = pdf.split('\n');
    return lines[lines.findIndex((l) => l.startsWith(label)) + 1];
  };

  it('prints the stored importer declaration in block 30', async () => {
    const pdf = await render('ACCEPTED', (b) => Object.assign(b.ior, { usImporterOfRecord: true, brokerActingAsIor: true, principalOnPoa: '12-3456789' }));
    expect(after(pdf, 'U.S. IOR Indicator')).toBe('Yes');
    expect(after(pdf, 'Acting on Behalf of')).toBe('Yes');
    expect(after(pdf, 'Principal Identifier Number')).toBe('12-3456789');
  });

  it('prints a "no" as no, and asks for no principal when the importer acts for itself', async () => {
    const pdf = await render('ACCEPTED', (b) => Object.assign(b.ior, { usImporterOfRecord: false, brokerActingAsIor: false }));
    expect(after(pdf, 'U.S. IOR Indicator')).toBe('No');
    expect(after(pdf, 'Acting on Behalf of')).toBe('No');
    expect(pdf).not.toContain('Not answered');
  });

  it('prints "Not answered" for an entry from before the declaration existed', async () => {
    const pdf = await render('ACCEPTED');
    for (const label of ['U.S. IOR Indicator', 'Acting on Behalf of', 'Principal Identifier Number']) expect(after(pdf, label)).toBe('Not answered');
  });

  it('prints what CBP receives when only the first question is answered: not acting for anyone', async () => {
    const pdf = await render('ACCEPTED', (b) => { b.ior.usImporterOfRecord = true; });
    expect(after(pdf, 'U.S. IOR Indicator')).toBe('Yes');
    expect(after(pdf, 'Acting on Behalf of')).toBe('No');
    expect(pdf).not.toContain('Not answered');
  });

  it('leaves blocks we hold no data for blank', async () => {
    const pdf = await render('ACCEPTED');
    expect(after(pdf, '21. Country of Melt')).toBe('22. Primary Country of Smelt');
    expect(after(pdf, '24. Country of Cast')).toBe('25. Location of Goods/G.O. Number');
    expect(pdf.split('\n')).not.toContain('-');
  });

  it('says tax is not calculated instead of printing zero', async () => {
    const pdf = await render('ACCEPTED');
    expect(after(pdf, '42. Tax')).toBe('Not calculated');
    expect(pdf.split('\n')).not.toContain('0.00');
  });

  const line = (b: AbiDocumentBody) => b.manifest[0].invoices[0].items[0];

  it('prints both quantities as typed, and never adds a unit nobody typed', async () => {
    const typed = await render('DRAFT', (b) => Object.assign(line(b), { quantity1: '500 NO', quantity2: '1200.5 KG' }));
    expect(typed).toContain('500 NO');
    expect(typed).toContain('1200.5 KG');
    const pdf = await render('DRAFT', (b) => { line(b).quantity1 = '512'; });
    expect(pdf.split('\n')).toContain('512');
  });

  it('prints AD/CVD cases with their rates, the manifest quantity and the relationship', async () => {
    const pdf = await render('DRAFT', (b) => {
      b.entryType = '03';
      line(b).adCvdCases = [{ caseNumber: 'A-570-967-000', bondOrCash: 'C', rateType: 'A', rate: 33.28 }];
    });
    expect(pdf).toContain('A-570-967-000');
    expect(pdf).toContain('33.28%');
    expect(pdf).toContain('100 CTNS');
    expect(pdf.split('\n')).toContain('N');
  });

  it('repeats the entry number on every continuation page', async () => {
    const pdf = await render('ACCEPTED', (b) => {
      const item = line(b);
      b.manifest[0].invoices[0].items = Array.from({ length: 40 }, () => ({ ...item }));
    });
    expect(pdf).toContain('1. Filer Code/Entry Number: SP7-2000001-0');
  });

  it('prints no em-dash', async () => {
    // WinAnsi 0x97 is the em-dash.
    expect(await render('DRAFT', (b) => { b.firms = undefined as never; })).not.toMatch(/[\u2014\u0097]/);
  });
});
