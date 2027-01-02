import { describe, expect, it } from 'vitest';
import { buildDisMessage, DisValidationError, easternTime, type DisSubmission } from '../builder.js';
import { DIS_LABELS, disLabel } from '../labels.js';
import { schemaProblems } from './schemaCheck.js';

const FILE = Buffer.from('%PDF-1.4 invoice');
const base: DisSubmission = {
  messageId: 'MCL0123456789ABCDEF01',
  sentAt: new Date('2026-12-31T15:04:05Z'),
  transmitter: { filer: 'ABC', port: '3001' },
  preparer: { filer: 'XYZ', port: '1303' },
  action: 'ADD',
  transaction: { kind: 'entry', filer: 'XYZ', number: '12345678' },
  request: { kind: 'unsolicited' },
  sender: { name: 'Jo Smith', email: 'jo@example.com' },
  document: { id: 'MCLD-1', label: 'COMMERCIAL_INVOICE', fileName: 'MCLD-1.pdf', extension: 'PDF' },
};
const xml = (over: Partial<DisSubmission> = {}, file: Buffer | null = FILE) => buildDisMessage({ ...base, ...over }).withFile(file);
const problemsOf = (over: Partial<DisSubmission>): string[] => {
  try { buildDisMessage({ ...base, ...over }); } catch (err) { return (err as DisValidationError).issues.map((i) => i.field); }
  return [];
};

describe('buildDisMessage', () => {
  it('follows CBP\'s schema for each kind of submission', () => {
    const forms: Array<[Partial<DisSubmission>, Buffer | null]> = [
      [{}, FILE],
      [{ request: { kind: 'unknown' } }, FILE],
      [{ request: { kind: 'number', id: '123456789012' }, portCode: '1303' }, FILE],
      [{ transaction: { kind: 'entry', filer: 'XYZ', number: '12345678', reference: 'MCLR1' } }, FILE],
      [{ transaction: { kind: 'bill', scac: 'ABCD', number: '123456789', house: 'H1', reference: 'R1' } }, FILE],
      [{ action: 'REPLACE' }, FILE],
      [{ action: 'DELETE' }, null],
      [{ sender: { ...base.sender, phone: '3105550100' }, document: { ...base.document, description: 'Invoice 7', comment: 'Page 2 of the set', agencies: ['APH', 'FWS'] } }, FILE],
    ];
    for (const [over, file] of forms) expect(schemaProblems(xml(over, file))).toEqual([]);
  });

  it('the schema check itself finds a wrong order, a missing part and an unknown one', () => {
    const good = xml();
    const id = '<DIS:MessageID>MCL0123456789ABCDEF01</DIS:MessageID>';
    expect(schemaProblems(good.replace(id, ''))).not.toEqual([]);
    expect(schemaProblems(good.replace(id, '').replace('</DIS:MessageHeader>', `${id}</DIS:MessageHeader>`))).not.toEqual([]);
    expect(schemaProblems(good.replace(id, `${id}<DIS:Extra>1</DIS:Extra>`))).not.toEqual([]);
  });

  it('carries the file as base64, unchanged', () => {
    const object = xml().match(/<DIS:DocumentObject>(.*)<\/DIS:DocumentObject>/)![1];
    expect(Buffer.from(object, 'base64').equals(FILE)).toBe(true);
  });

  it('has a form for the log that names the file but does not contain it', () => {
    const logged = buildDisMessage(base).forLog({ sha256: 'a'.repeat(64), bytes: 16 });
    expect(logged).toContain(`<DIS:DocumentObject>[file: 16 bytes, sha256 ${'a'.repeat(64)}]</DIS:DocumentObject>`);
    expect(logged).not.toContain(FILE.toString('base64'));
  });

  it('says who asked: a number, unsolicited, or unknown', () => {
    expect(xml()).toContain('<DIS:CBPRequestID>UNSOLICITED</DIS:CBPRequestID>');
    expect(xml({ request: { kind: 'unknown' } })).toContain('<DIS:CBPRequestID>UNKNOWN</DIS:CBPRequestID>');
    expect(xml({ request: { kind: 'number', id: '123456789012' } })).toContain('<DIS:CBPRequestID>123456789012</DIS:CBPRequestID><DIS:CBPRequestType>ACEActionNumber</DIS:CBPRequestType>');
  });

  it('uses SINGLE_TXN for an entry and CONTINUOUS for a bill', () => {
    expect(xml()).toContain('SINGLE_TXN');
    expect(xml({ transaction: { kind: 'bill', scac: 'ABCD', number: '1' } })).toContain('CONTINUOUS');
  });

  it('names the agency that owns the document, and others once', () => {
    expect(xml()).toContain('<DIS:GovtAgencyList><DIS:GovtAgency>CBP</DIS:GovtAgency></DIS:GovtAgencyList>');
    expect(xml({ document: { ...base.document, agencies: ['APH', 'CBP'] } })).toContain('<DIS:GovtAgency>CBP</DIS:GovtAgency><DIS:GovtAgency>APH</DIS:GovtAgency></DIS:GovtAgencyList>');
  });

  it('a withdrawal has no file and says the document was sent before', () => {
    const deleted = xml({ action: 'DELETE' }, null);
    expect(deleted).toContain('<DIS:DocPreviouslySubmitted>Y</DIS:DocPreviouslySubmitted>');
    expect(deleted).toContain('<DIS:DocumentObject></DIS:DocumentObject>');
    expect(() => xml({ action: 'DELETE' }, FILE)).toThrow(/file/);
    expect(() => xml({}, null)).toThrow(/file/);
    expect(() => xml({}, Buffer.alloc(0))).toThrow(/file/);
  });

  it('writes any name safely, in plain ASCII', () => {
    const message = xml({ sender: { name: 'Zoë <b> & "Co" 😀', email: 'jo@example.com' } });
    expect(message).toContain('Zo&#235; &lt;b&gt; &amp; &quot;Co&quot; &#128512;');
    expect(message).toMatch(/^[\x20-\x7e]*$/);
    expect(schemaProblems(message)).toEqual([]);
  });

  it('refuses what CBP would refuse, all at once', () => {
    expect(problemsOf({ messageId: 'x'.repeat(51), transaction: { kind: 'entry', filer: 'XYZ', number: '1234567' } })).toEqual(['messageId', 'transaction.number']);
    expect(problemsOf({ document: { ...base.document, label: 'CBPF_28' } })).toEqual(['document.label']);
    expect(problemsOf({ document: { ...base.document, extension: 'TIF' as never, fileName: 'a.tif' } })).toEqual(['document.extension']);
    expect(problemsOf({ document: { ...base.document, fileName: 'a.png' } })).toEqual(['document.fileName']);
    for (const c of ['&', "'", '<', '>', '"', '%', '/', '\\', '\n']) expect(problemsOf({ document: { ...base.document, fileName: `a${c}b.pdf` } })).toEqual(['document.fileName']);
    expect(problemsOf({ sender: { name: ' ', email: 'nobody' } })).toEqual(['sender.name', 'sender.email']);
    expect(problemsOf({ request: { kind: 'number', id: '' } })).toEqual(['request.id']);
    expect(problemsOf({ document: { ...base.document, agencies: ['aphis'] } })).toEqual(['document.agencies']);
    expect(problemsOf({ document: { ...base.document, comment: 'a\u0001b' } })).toEqual(['document.comment']);
  });
});

describe('easternTime', () => {
  it('has the offset of the day, in winter and in summer', () => {
    expect(easternTime(new Date('2026-12-31T04:04:05Z'))).toBe('2026-12-30T23:04:05-05:00');
    expect(easternTime(new Date('2026-07-01T04:00:00Z'))).toBe('2026-07-01T00:00:00-04:00');
  });
});

describe('DIS_LABELS', () => {
  it('has each label and code once, within CBP\'s length', () => {
    expect(new Set(DIS_LABELS.map((l) => l.label)).size).toBe(DIS_LABELS.length);
    expect(new Set(DIS_LABELS.map((l) => l.code)).size).toBe(DIS_LABELS.length);
    expect(DIS_LABELS.every((l) => l.label.length <= 100)).toBe(true);
    expect(disLabel('PACKING_LIST')).toMatchObject({ code: 'CBP01', agency: 'CBP' });
  });
  it('does not offer what the trade may not send', () => {
    for (const label of ['CBPF_28', 'CBPF_29', 'GENERIC_DOCUMENT', 'NOTICE_OF_DETENTION', 'PHYTOSANITARY_CERTIFICATE']) expect(disLabel(label)).toBeUndefined();
  });
});

it('knows its length without putting the file in, also with a name outside ASCII', () => {
  for (const size of [1, 2, 3, 1000]) {
    const built = buildDisMessage({ ...base, sender: { name: 'Zoë Núñez', email: 'z@example.test' } });
    expect(built.lengthWith(size)).toBe(Buffer.byteLength(built.withFile(Buffer.alloc(size, 7))));
  }
});
