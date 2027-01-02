/** What CBP asked documents for, from its notices (docs/specs/dis.md, "How CBP asks"). */
import { describe, expect, it } from 'vitest';
import { writeRecord } from '../../../abi-engine/records/codec.js';
import { UC_E1, UC_E2 } from '../../../abi-engine/apps/uc/recordDefs.js';
import { buildBatch } from '../../../abi-engine/envelope/batch.js';
import { summarizeResponse } from '../../cbp/responses.js';
import { requestsIn } from '../requests.js';

const so = (...notices: object[]) => ({ application: 'SO', receivedAt: new Date(), parsed: { notices: notices.map((n) => ({ date: '122826', time: '1000', narrative: 'X', ...n })) } });
const uc = (code: string, over: object = {}) => ({ application: 'UC', receivedAt: new Date(), parsed: { notices: [{ code, date: '122826', time: '', narrative: 'X', ...over }] } });
const NO = 'S7P00006102';

describe('the requests of CBP', () => {
  it('are the notices a document answers, the newest first, and no other', () => {
    const found = requestsIn([so({ code: '03' }, { code: '84' }, { code: '85' }), uc('1'), uc('3'), uc('4'), so({ code: '96', documentType: 'CBP01' }), uc('2', { requestNumber: NO, manual: true })]);
    expect(found.map((r) => [r.what, r.label, r.number])).toEqual([
      ['the entry summary package', 'ENTRY_SUMMARY_PACKAGE', NO], ['a document (Packing list)', 'PACKING_LIST', null], ['the invoices', 'COMMERCIAL_INVOICE', null],
      ['a document for your cancellation', null, null], ['a document for your correction', null, null],
    ]);
    expect(found[0].askedOn).toBe('2026-12-28');
  });

  it('are one each, however often CBP repeats the notice', () => {
    expect(requestsIn([so({ code: '96' }), so({ code: '96' }, { code: '98' })])).toHaveLength(1);
    expect(requestsIn([so({ code: '96', documentType: 'CBP01' }, { code: '96', documentType: 'ZZ9' })]).map((r) => r.otherType)).toEqual(['ZZ9', null]);
  });

  it('get their number from the courtesy copy CBP sends later', () => {
    const [first] = requestsIn([uc('2')]);
    const both = requestsIn([uc('2'), uc('2', { date: '123026', requestNumber: NO })]);
    expect(both).toMatchObject([{ number: NO, askedOn: '2026-12-28', before: [first.key] }]);
    // The next copy, and the first one again, are still that request.
    expect(requestsIn([uc('2'), uc('2', { date: '123026', requestNumber: NO }), uc('2'), uc('2', { date: '123026', requestNumber: NO })])).toHaveLength(1);
  });

  it('of an officer on the same day and under the same number are two when the words differ', () => {
    const asked = (guidance: string) => { const m = uc('2', { requestNumber: NO, manual: true }); return { ...m, parsed: { ...m.parsed, conditions: [{ guidance }] } }; };
    expect(requestsIn([asked('Send page 1.'), asked('Send page 2.'), asked('Send page 1.')])).toHaveLength(2);
  });

  it('of an officer are new ones, also after one of the system', () => {
    expect(requestsIn([uc('2'), uc('2', { date: '123026', requestNumber: NO, manual: true })])).toHaveLength(2);
    expect(requestsIn([uc('2', { requestNumber: NO, manual: true }), uc('2', { date: '123026', requestNumber: NO, manual: true })])).toHaveLength(2);
  });

  it('are read from what CBP sends', () => {
    const message = (source: string, number?: string) => buildBatch({
      sender: { siteCode: '1303', idCode: 'S7P', password: 'X' } as never, appId: 'UC',
      blocks: [{ port: '1303', filerCode: 'S7P', transactionLines: [writeRecord(UC_E1, { dispositionTypeCode: '2', sourceOfActionCode: source, entryFilerCode: 'S7P', entryNumber: '00006102', dateOfAction: '122826' }), writeRecord(UC_E2, { cbpUser: 'DOE JOHN', actionIdentificationNumber: number })] }],
    } as never);
    expect(summarizeResponse('UC', message('1', NO)).notices![0]).toMatchObject({ code: '2', requestNumber: NO, manual: true });
    const automatic = summarizeResponse('UC', message('2')).notices![0];
    expect([automatic.requestNumber, automatic.manual]).toEqual([undefined, undefined]);
  });
});
