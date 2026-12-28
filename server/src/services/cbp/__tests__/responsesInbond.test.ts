/**
 * In-bond responses in the shared summary shape (docs/specs/native-inbond.md):
 * QT (in-bond add/delete), WT (arrival/export/transfer/diversion), NS
 * (status notifications). Fixtures use the chapter's own record layouts;
 * the chapter prints no sample responses.
 */
import { describe, it, expect } from 'vitest';
import { summarizeResponse } from '../responses.js';
import { writeRecord } from '../../../abi-engine/records/codec.js';
import { buildBatch } from '../../../abi-engine/envelope/batch.js';
import { QP10, QP30, QT95, WP10, WT95, NS10, NS30, NS50 } from '../../../abi-engine/inbond/recordDefs.js';

const batch = (appId: string, transactionLines: string[]) =>
  buildBatch({
    sender: { siteCode: '1303', idCode: 'S7P', password: 'X' },
    appId,
    blocks: [{ port: '1303', filerCode: 'S7P', userData: 'MCLABC', transactionLines }],
  });

const qp10 = (actionCode: string) =>
  writeRecord(QP10, actionCode === 'D'
    ? { actionCode, inBondNumber: '123456782' }
    : { actionCode, inBondEntryType: '61', inBondNumber: '123456782', inBondCarrierCode: 'ABCD', usPortOfDestination: '2704', value: '00025000', bondedCarrierId: '12-3456789', btaFdaIndicator: 'N' });
const qp30 = () => writeRecord(QP30, { actionCode: 'A', sequenceNumber: '0001', billIssuerCode: 'ABCD', billNumber: 'BILL00000001' });
const qt95 = (type: string, id: string, text: string) =>
  writeRecord(QT95, { narrativeMessageTypeCode: type, narrativeMessageId: id, narrativeMessage: text });
const wt95 = (type: string, id: string, text: string) =>
  writeRecord(WT95, { narrativeMessageTypeCode: type, narrativeMessageId: id, narrativeMessage: text });

describe('summarizeResponse: QT', () => {
  it('reads an accepted in-bond add with its in-bond number', () => {
    const s = summarizeResponse('QT', batch('QT', [qp10('A'), qp30(), qt95('02', '001', 'IN-BOND ADDED TO BILL')]));
    expect(s).toMatchObject({ application: 'QT', verdict: 'ACCEPTED', keys: { inbondNumber: '123456782' }, narrative: 'IN-BOND ADDED TO BILL' });
    expect(s.conditions).toEqual([]);
  });

  it('reads a rejection with CBP\'s message and where it points', () => {
    const s = summarizeResponse('QT', batch('QT', [qp10('A'), qp30(), qt95('01', 'B12', 'BILL NOT ON FILE')]));
    expect(s.verdict).toBe('REJECTED');
    expect(s.conditions[0]).toMatchObject({ source: 'inbond', code: 'B12', narrative: 'BILL NOT ON FILE', blocking: true });
    expect(s.conditions[0].pointers).toEqual([{ type: 'QP30', text: 'ABCD BILL00000001' }]);
  });

  it('keeps a warning on an accepted add, not blocking', () => {
    const s = summarizeResponse('QT', batch('QT', [qp10('A'), qp30(), qt95('03', 'W01', 'ACCEPTED WITH WARNING')]));
    expect(s.verdict).toBe('ACCEPTED');
    expect(s.conditions[0]).toMatchObject({ code: 'W01', blocking: false });
  });

  it('reads a whole in-bond delete', () => {
    const s = summarizeResponse('QT', batch('QT', [qp10('D'), qt95('02', 'D01', 'IN-BOND DELETED')]));
    expect(s).toMatchObject({ verdict: 'ACCEPTED', keys: { inbondNumber: '123456782' } });
  });

  it('treats a structure reject as a rejection for operations', () => {
    const s = summarizeResponse('QT', batch('QT', ['EA' + 'INVALID TRANSACTION HEADER'.padEnd(78, ' ')]));
    expect(s.verdict).toBe('REJECTED');
    expect(s.conditions[0]).toMatchObject({ code: 'EA', audience: 'operations', blocking: true });
  });
});

describe('summarizeResponse: WT', () => {
  const wp10 = writeRecord(WP10, { actionCode: '1', inBondNumber: '123456782', firmsCode: 'F123' });

  it('reads an accepted arrival', () => {
    const s = summarizeResponse('WT', batch('WT', [wp10, wt95('02', '001', 'IN-BOND ARRIVED')]));
    expect(s).toMatchObject({ verdict: 'ACCEPTED', keys: { inbondNumber: '123456782' } });
  });

  it('reads a rejected arrival with CBP\'s message', () => {
    const s = summarizeResponse('WT', batch('WT', [wp10, wt95('01', '157', 'FIRMS CODE REQUIRED')]));
    expect(s.verdict).toBe('REJECTED');
    expect(s.conditions[0]).toMatchObject({ code: '157', narrative: 'FIRMS CODE REQUIRED' });
  });
});

describe('summarizeResponse: NS', () => {
  it('reads a status notification as information with its disposition and in-bond number', () => {
    const s = summarizeResponse('NS', batch('NS', [
      writeRecord(NS10, { inBondEntryType: '62', inBondNumber: '123456782', usPortOfDestination: '2704', foreignDestination: '57069' }),
      writeRecord(NS30, { dispositionCode: '3W', billIssuerCode: 'ABCD', billNumber: 'BILL00000001', quantity: '0000000010', actionDate: '261207', actionTime: '1030', inBondCarrierCode: 'ABCD' }),
      writeRecord(NS50, { remarks: 'DIVERSION AUTHORIZED' }),
    ]));
    expect(s).toMatchObject({ verdict: 'INFO', keys: { inbondNumber: '123456782' } });
    expect(s.conditions[0]).toMatchObject({ source: 'inbond-status', code: '3W', blocking: false });
    expect(s.conditions[0].explanation).toBe('DIVERSION AUTHORIZED');
  });
});
