/**
 * CBP's answers in plain words. The wire records are read by the server's own
 * parser, so these tests cover the path from CBP's message to the screen.
 */
import { describe, it, expect } from 'vitest';
import type { ABIDocumentDraft, CbpConditionView } from '@/api/client';
import { summarizeResponse } from '../../../../server/src/services/cbp/responses';
import { AE_ERROR_DICTIONARY } from '../../../../server/src/abi-engine/refdata/aeErrorDictionary';
import { ENTRY_SUMMARY_HELP, explainCondition, parseEntryError } from '../cbpErrors';

const pad = (s: string) => s.padEnd(80, ' ');
const e0 = (type: string, occ: number, text: string) => pad(`E0 ${type.padEnd(6)} ${String(occ).padStart(6, '0')} REF ID: ${text}`);
const e1 = (disposition: string, severity: string, code: string, text: string) => pad(`E1${disposition}${severity}${code}   ${text}`);
const env = (app: string, inner: string[]) => [
  pad(`A   LGB1ABCSECRET080526     ${app}`), pad(`B  2704ABC${app}`), ...inner, pad(`Y  2704ABC${app}`), pad('Z   LGB1ABC      080526'),
];
const ax = (...inner: string[]) =>
  summarizeResponse('AX', env('AX', [e0('SUMMRY', 1, 'ABC 12345676 REF001       001'), ...inner])).conditions as CbpConditionView[];
const sx = (type: string, code: string, text: string) =>
  summarizeResponse('SX', env('SX', [pad('SE10A  S7P  12345678 01'), pad('SE20CR MYREF001'), pad(`SE90${type}${code}${text}`)])).conditions as CbpConditionView[];

const item = (sku: string, htsNumber: string, additionalHtsNumbers?: string[]) => ({ sku, htsNumber, additionalHtsNumbers });
const payload = {
  manifest: [{ invoices: [
    { invoiceNumber: 'INV-1', items: [item('BAT-01', '8507600020'), item('BAT-02', '8507.60.0030')] },
    { invoiceNumber: 'INV-2', items: [item('CBL-09', '8544429090', ['99038803'])] },
  ] }],
} as unknown as ABIDocumentDraft;

describe('explainCondition: where the problem is', () => {
  it('names the invoice, the item and the tariff of the line CBP rejected', () => {
    const [c] = ax(e0('LINITM', 3, '003'), e0('TARIFF', 1, '8544429090'), e1(' ', 'F', '433', 'HTS NBR UNKNOWN'), e1('R', 'F', '998', 'TRANSACTION DATA REJECTED'));
    const x = explainCondition(c, payload);
    expect(x.where).toBe('Line 3 (invoice INV-2, item 1, CBL-09), tariff 8544.42.9090');
    expect(x.what).toMatch(/does not have this tariff number/i);
    expect(x.next).toBeTruthy();
    expect(x.step).toEqual({ id: 'invoices', label: 'Invoices' });
    expect(x).toMatchObject({ code: '433', cbpText: 'HTS Nbr Unknown', blocking: true });
  });

  it('finds a chapter 99 number on its line', () => {
    const [c] = ax(e0('LINITM', 3, '003'), e0('TARIFF', 1, '99038803'), e1(' ', 'F', '434', 'HTS NUMBER NOT ACTIVE'));
    expect(explainCondition(c, payload).where).toBe('Line 3 (invoice INV-2, item 1, CBL-09), tariff 9903.88.03');
  });

  it('does not name an invoice when the entry changed since: the tariff is no longer on that line', () => {
    const [c] = ax(e0('LINITM', 1, '001'), e0('TARIFF', 1, '6109100012'), e1(' ', 'F', '433', 'HTS NBR UNKNOWN'));
    expect(explainCondition(c, payload).where).toBe('Line 1, tariff 6109.10.0012');
  });

  it('names the party', () => {
    const [c] = ax(e0('LINITM', 2, '002'), e0('ARPART', 1, 'M CNSHEBATSHE'), e1(' ', 'F', '523', 'MFG CODE UNKNOWN'));
    expect(explainCondition(c, payload).where).toBe('Line 2 (invoice INV-1, item 2, BAT-02), manufacturer CNSHEBATSHE');
  });

  it('names the bill', () => {
    const [c] = ax(e0('BOLINB', 1, 'M 123456789012'), e1(' ', 'F', '322', 'MNFST CMPNT ID CANNOT CONTAIN SPEC CHAR'));
    expect(explainCondition(c, payload)).toMatchObject({ where: 'Master bill 123456789012', step: { id: 'manifest' } });
  });

  it('says nothing about where when CBP does not', () => {
    const [c] = ax(e1(' ', 'F', '204', 'PRELIM STMT DATE IS SAT SUN OR HOL'));
    expect(explainCondition(c, payload)).toMatchObject({ where: null, step: { id: 'importer' } });
  });
});

describe('explainCondition: codes we cannot explain', () => {
  it('shows CBP text as is and invents nothing', () => {
    const [c] = ax(e0('LINITM', 1, '001'), e0('TARIFF', 1, '8507600020'), e1(' ', 'F', '368', 'TARIFF NUMBER UNKNOWN'));
    expect(explainCondition(c, payload)).toMatchObject({ code: '368', cbpText: 'TARIFF NUMBER UNKNOWN', what: null, next: null, cbpExplanation: null, step: { id: 'invoices' } });
  });

  it('keeps an unknown release condition in CBP words', () => {
    const [c] = sx('11', '141', 'PORT OF ENTRY IS REQUIRED');
    expect(explainCondition(c, payload)).toMatchObject({ code: '141', cbpText: 'PORT OF ENTRY IS REQUIRED', what: null, next: null });
  });
});

describe('explainCondition: importer of record declaration', () => {
  it.each(['892', '897', '894'])('%s on an accepted summary is a notice, with the date it starts to reject', (code) => {
    const [c] = ax(e1(' ', 'I', code, 'X'), e1('A', 'I', '995', 'SUMMARY HAS BEEN ADDED'));
    const x = explainCondition(c, payload);
    expect(x.blocking).toBe(false);
    expect(x.what).toBeTruthy();
    expect(x.what).toMatch(/May 6, 2027/);
    expect(x.step?.id).toBe('importer');
  });

  it.each(['337', '338', '339', '346'])('%s on a release is a warning about the importer of record', (code) => {
    const [c] = sx('13', code, 'X');
    const x = explainCondition(c, payload);
    expect(x.blocking).toBe(false);
    expect(x.what).toMatch(/importer of record/i);
    expect(x.what).toMatch(/May 6, 2027/);
    expect(x.step?.id).toBe('importer');
  });

  it('never explains entry summary 337 with the release meaning of 337', () => {
    const [c] = ax(e1(' ', 'F', '337', 'PMS NOT ALLOWED-IOR ON SANCTION'));
    expect(explainCondition(c, payload).what ?? '').not.toMatch(/CTPAT|foreign/i);
  });
});

describe('our wording against CBP dictionary', () => {
  it('covers only codes CBP publishes', () => {
    // Census warnings are in their own table (Entry Summary Create/Update, Census warning codes), not the dictionary.
    const census = ['27J'];
    expect(Object.keys(ENTRY_SUMMARY_HELP).filter((code) => !AE_ERROR_DICTIONARY[code] && !census.includes(code))).toEqual([]);
  });
  it('uses no em-dash', () => {
    expect(JSON.stringify(ENTRY_SUMMARY_HELP)).not.toMatch(/\u2014/);
  });
});

describe('parseEntryError', () => {
  it('reads what the server stores for a rejection', () => {
    const errors = ax(e1(' ', 'F', '204', 'X'));
    const parsed = parseEntryError(JSON.stringify({ summary: 'TRANSACTION DATA REJECTED', action: 'REPLACE', errors }));
    expect(parsed).toMatchObject({ kind: 'cbp', action: 'REPLACE', conditions: [{ code: '204' }] });
  });
  it('puts what blocks the entry before warnings', () => {
    const errors = [{ code: '894', narrative: 'A', blocking: false }, { code: '204', narrative: 'B', blocking: true }];
    const parsed = parseEntryError(JSON.stringify({ errors }));
    expect(parsed?.kind === 'cbp' && parsed.conditions.map((c) => c.code)).toEqual(['204', '894']);
  });
  it('keeps a rejection with no conditions readable', () => {
    expect(parseEntryError('{"summary":"BATCH REJECTED","errors":[]}')).toMatchObject({ kind: 'cbp', summary: 'BATCH REJECTED', conditions: [] });
  });
  it('passes plain text through and never returns raw JSON', () => {
    expect(parseEntryError('Not sent')).toEqual({ kind: 'text', text: 'Not sent' });
    expect(parseEntryError('{"weird":1}')).toEqual({ kind: 'text', text: 'CBP rejected this entry without giving a reason we can read.' });
    expect(parseEntryError(null)).toBeNull();
  });
});
