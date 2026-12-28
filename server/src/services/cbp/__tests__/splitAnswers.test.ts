/** One CBP message, several answers. */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { writeRecord } from '../../../abi-engine/records/codec.js';
import { buildBatch } from '../../../abi-engine/envelope/batch.js';
import { OUTPUT_E0, OUTPUT_E1 } from '../../../abi-engine/ae/responseDefs.js';
import { SE10, SE90, SO10 } from '../../../abi-engine/cargoRelease/recordDefs.js';
import { SF10, SF90 } from '../../../abi-engine/isf/recordDefs.js';
import { NS10, NS30, QP10, QT95, WP10, WT95 } from '../../../abi-engine/inbond/recordDefs.js';
import { summarizeResponse } from '../responses.js';
import { splitAnswers } from '../splitAnswers.js';

type Block = [tag: string | undefined, ...lines: string[]];
const message = (appId: string, ...blocks: Block[]) => buildBatch({
  sender: { siteCode: '1303', idCode: 'S7P', password: 'X' }, appId,
  blocks: blocks.map(([userData, ...transactionLines]) => ({ port: '1303', filerCode: 'S7P', userData, transactionLines })),
});
const summary = (entry: string) => writeRecord(OUTPUT_E0, { referenceDataTypeCode: 'SUMMRY', occurrencePosition: '1', refIdConstant: 'REF ID:', referenceDataText: `S7P ${entry} REF001       001` });
const settled = (ok: boolean) => writeRecord(OUTPUT_E1, ok
  ? { dispositionTypeCode: 'A', severityCode: ' ', conditionCode: 'S01', narrativeText: 'SUMMARY HAS BEEN ADDED' }
  : { dispositionTypeCode: 'R', severityCode: 'F', conditionCode: 'R01', narrativeText: 'TRANSACTION DATA REJECTED' });
const release = (entry: string, code: string) => [
  writeRecord(SE10, { actionCode: 'A', entryFilerCode: 'S7P', entryNumber: entry, entryType: '01', bondType: '8', estimatedEntryValue: '0000001000' }),
  writeRecord(SE90, { messageTypeCode: code, narrativeMessageText: 'X' })];
const isf = (n: string) => [
  writeRecord(SF10, { isfSubmissionType: '1', shipmentTypeCode: '01', actionCode: 'A', isfImporterNumberQualifier: 'EI', isfImporterNumber: '56-123456789', isfTransactionNumber: n }),
  writeRecord(SF90, { messageTypeCode: '02', narrativeMessageText: 'ISF ACCEPTED' })];

const read = (app: string, lines: string[]) => splitAnswers(app, lines)?.map((a) => {
  const s = summarizeResponse(app, a.lines);
  return [a.userDataTag, s.verdict, s.keys.entryNumber ?? s.keys.isfTransactionNumber ?? s.keys.inbondNumber];
});

describe('several answers in one message', () => {
  it('entry summaries in blocks of their own keep their own tags', () => {
    expect(read('AX', message('AX', ['MCLONE', summary('11111111'), settled(true)], ['MCLTWO', summary('22222222'), settled(false)])))
      .toEqual([['MCLONE', 'ACCEPTED', 'S7P11111111'], ['MCLTWO', 'REJECTED', 'S7P22222222']]);
  });

  it('entry summaries in one block', () => {
    expect(read('AX', message('AX', ['MCLONE', summary('11111111'), settled(true), summary('22222222'), settled(false)])))
      .toEqual([['MCLONE', 'ACCEPTED', 'S7P11111111'], ['MCLONE', 'REJECTED', 'S7P22222222']]);
  });

  it('releases, one of them refused', () => {
    expect(read('SX', message('SX', [undefined, ...release('11111111', '02'), ...release('22222222', '01')])))
      .toEqual([[null, 'ACCEPTED', 'S7P11111111'], [null, 'REJECTED', 'S7P22222222']]);
  });

  it('ISFs', () => {
    expect(read('SN', message('SN', ['MCLONE', ...isf('S7P-1')], ['MCLTWO', ...isf('S7P-2')]))).toEqual([['MCLONE', 'ACCEPTED', 'S7P-1'], ['MCLTWO', 'ACCEPTED', 'S7P-2']]);
  });

  it('in-bonds and their events', () => {
    const inbond = (n: string, ok: boolean) => [writeRecord(QP10, { actionCode: 'D', inBondEntryType: '61', inBondNumber: n }), writeRecord(QT95, { narrativeMessageTypeCode: ok ? '02' : '01', narrativeMessageId: '001', narrativeMessage: 'X' })];
    const event = (n: string, ok: boolean) => [writeRecord(WP10, { actionCode: '1', inBondNumber: n }), writeRecord(WT95, { narrativeMessageTypeCode: ok ? '02' : '01', narrativeMessageId: '001', narrativeMessage: 'X' })];
    expect(read('QT', message('QT', [undefined, ...inbond('123456782', true), ...inbond('223456782', false)]))).toEqual([[null, 'ACCEPTED', '123456782'], [null, 'REJECTED', '223456782']]);
    expect(read('WT', message('WT', [undefined, ...event('123456782', true), ...event('223456782', false)]))).toEqual([[null, 'ACCEPTED', '123456782'], [null, 'REJECTED', '223456782']]);
  });

  it('notices about in-bonds: those about the same one stay together', () => {
    const notice = (n: string, bill: string) => [
      writeRecord(NS10, { inBondEntryType: '62', inBondNumber: n, usPortOfDestination: '2704', foreignDestination: '57069' }),
      writeRecord(NS30, { dispositionCode: '3W', billIssuerCode: 'ABCD', billNumber: bill, quantity: '0000000010', actionDate: '261207', actionTime: '1030', inBondCarrierCode: 'ABCD' })];
    const parts = splitAnswers('NS', message('NS', [undefined, ...notice('123456782', 'B1'), ...notice('123456782', 'B2'), ...notice('223456782', 'B3')]))!;
    expect(parts.map((p) => { const s = summarizeResponse('NS', p.lines); return [s.keys.inbondNumber, s.conditions.length]; })).toEqual([['123456782', 2], ['223456782', 1]]);
  });

  it('notices about entries', () => {
    const so = (entry: string) => writeRecord(SO10, { districtPortOfEntry: '1303', entryFilerCode: 'S7P', entryNumber: entry, entryTypeCode: '01', importerOfRecordNumber: '56-123456789' });
    expect(read('SO', message('SO', [undefined, so('11111111'), so('22222222')]))).toEqual([[null, 'INFO', 'S7P11111111'], [null, 'INFO', 'S7P22222222']]);
  });
});

describe('a message that stays whole', () => {
  it.each(['so-25-warning-06102', 'so-26-23-cancelled-06102'])('one answer, as CBP really sent it (%s)', (file) => {
    expect(splitAnswers('SO', readFileSync(new URL(`./fixtures/${file}.txt`, import.meta.url), 'utf8').split('\n'))).toBeNull();
  });

  it('two groups of conditions about one entry', () => {
    const lines = message('AX', ['MCLONE', summary('11111111'), summary('11111111'), settled(true)]);
    expect(splitAnswers('AX', lines)).toBeNull();
    expect(summarizeResponse('AX', lines)).toMatchObject({ verdict: 'ACCEPTED', keys: { entryNumber: 'S7P11111111' } });
  });

  it('answers to a certification scenario', () => {
    expect(splitAnswers('AX', message('AX', ['SCENARIO 001', summary('11111111'), settled(true), summary('22222222'), settled(true)]))).toBeNull();
  });

  it('the refusal of the whole message', () => {
    const lines = message('AX', ['MCLONE', summary('11111111')], ['MCLTWO', summary('22222222')]);
    lines.splice(1, 0, 'X1RF999BATCH REJECTED');
    expect(summarizeResponse('AX', lines).verdict).toBe('REJECTED');
    expect(splitAnswers('AX', lines)).toBeNull();
  });

  it.each([['UC', ['garbage']], [null, ['garbage']], ['AX', ['garbage']], ['AX', []]])('anything we do not know or cannot read (%s)', (app, lines) => {
    expect(splitAnswers(app, lines)).toBeNull();
  });
});
