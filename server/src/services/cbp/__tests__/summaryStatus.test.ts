/** What each entry summary status notification (UC) says to the people of the entry, in plain words. */
import { describe, it, expect } from 'vitest';
import { writeRecord } from '../../../abi-engine/records/codec.js';
import { UC_DISPOSITION_TYPE_CODES, UC_E1, UC_E2, UC_E3, UC_E4, UC_SO70, UC_SO71, UC_SO72 } from '../../../abi-engine/apps/uc/recordDefs.js';
import { summarizeResponse } from '../responses.js';

const e1 = (code: string, extra: object = {}) =>
  writeRecord(UC_E1, { dispositionTypeCode: code, sourceOfActionCode: '1', dateOfAction: '102926', entryFilerCode: 'S7P', entryNumber: '00006102', ...extra });
const uc = (...lines: string[]) => summarizeResponse('UC', ['A1101S7P', 'B1101S7P  UC', ...lines, 'Y1101S7P  UC', 'Z1101S7P']);
const told = (s: ReturnType<typeof uc>) => ({ title: s.notices![0].title, text: s.conditions[0].guidance });

describe('an entry summary status notification', () => {
  it('names the entry, the date and what CBP did', () => {
    const s = uc(e1('6'));
    expect(s).toMatchObject({ application: 'UC', verdict: 'INFO', keys: { entryNumber: 'S7P00006102' } });
    expect(s.parseError).toBeUndefined();
    expect(s.notices).toMatchObject([{ code: '6', date: '102926', title: 'CBP cancelled the summary of entry S7P00006102' }]);
    expect(s.conditions).toMatchObject([{ source: 'entry-summary-status', code: '6', narrative: 'Entry summary canceled', blocking: true, audience: 'filer' }]);
  });

  const ENTRY = 'entry S7P00006102';
  const TITLES: Record<string, string> = {
    1: `CBP wants the invoices of ${ENTRY}`, 2: `CBP wants the documents of ${ENTRY}`, 3: `CBP wants documents for ${ENTRY}`,
    4: `CBP rejected the summary of ${ENTRY} or a correction to it`, 5: `CBP inactivated the summary of ${ENTRY}`, 6: `CBP cancelled the summary of ${ENTRY}`,
    8: `Another filer corrected ${ENTRY}`, P: `An agency sent a status for ${ENTRY}`, Q: `CBP answered the quota request of ${ENTRY}`,
    E: `CBP denied the TIB extension of ${ENTRY}`, R: `CBP reverted the correction to ${ENTRY}`, C: `CBP ended the detention of ${ENTRY}`, D: `CBP started a detention process for ${ENTRY}`,
  };
  it.each(Object.keys(UC_DISPOSITION_TYPE_CODES))('says in plain words what code %s means', (code) => {
    const s = uc(e1(code));
    expect(s.conditions[0].narrative).toBe(UC_DISPOSITION_TYPE_CODES[code]);
    expect(s.notices![0].title).toBe(TITLES[code]);
    expect(s.conditions[0].guidance).not.toContain('do not know');
  });

  it('gives the reason, the remarks, who to call and how long there is after a rejection', () => {
    const s = uc(
      e1('4', { notificationReasonCode: '003' }),
      writeRecord(UC_E2, { cbpUser: 'DOE JOHN', telephoneNumber: '2025551234', telephoneExtensionNumber: '12', actionIdentificationNumber: 'S7P00006102' }),
      writeRecord(UC_E3, { remarks: 'WRONG CLASS ON LINE 001' }),
    );
    expect(told(s).title).toBe(TITLES['4']);
    expect(told(s).text).toContain('2 working days');
    expect(told(s).text).toContain('Reason: Classification.');
    expect(told(s).text).toContain('CBP wrote: "WRONG CLASS ON LINE 001".');
    expect(told(s).text).toContain('Contact at CBP: DOE JOHN, 2025551234 ext. 12.');
  });

  it('shows a reason code we do not know', () => {
    expect(told(uc(e1('R', { notificationReasonCode: '777' }))).text).toContain('Reason: code 777.');
  });

  it('says which documents CBP asks for, about which line, and which team asks', () => {
    const text = told(uc(e1('3', { importSpecialistTeam: '110', lineItemIdentifier: '002' }), writeRecord(UC_E3, { remarks: 'SEND MILL CERTIFICATE' }))).text;
    expect(text).toContain('SEND MILL CERTIFICATE');
    expect(text).toContain('Line 002.');
    expect(text).toContain('Import specialist team 110.');
  });

  const quota = (statusCode: string, extra: object = {}) =>
    writeRecord(UC_E4, { lineItemIdentifier: '001', quotaLineStatusCode: statusCode, quotaLineStatusDescription: 'AS CBP SAYS IT', requestedQuotaQuantity: '100000', quotaRequestedUomCode: 'KG', ...extra });

  it('tells about a quota that is not granted in full, and the 5 days to file again', () => {
    const s = uc(e1('Q'), quota('Q01'), quota('Q02', { lineItemIdentifier: '002', reservedQuotaQuantity: '25050', reservedQuotaUomCode: 'KG' }));
    expect(told(s).title).toBe('CBP answered the quota request of entry S7P00006102');
    expect(told(s).text).toContain('Line 002: AS CBP SAYS IT, 250.5 KG reserved of 1000 KG asked.');
    expect(told(s).text).toContain('within 5 days');
  });

  it('only records a quota that is granted', () => {
    const s = uc(e1('Q'), quota('Q01'), quota('Q27'));
    expect(told(s).title).toBeUndefined();
    expect(told(s).text).toContain('Line 001: AS CBP SAYS IT');
    expect(told(s).text).not.toContain('5 days');
  });

  const agency = (extra: object) => writeRecord(UC_SO70, { governmentAgencyCode: 'FDA', governmentAgencyProgramCode: 'DEV', ...extra });

  it('only records that an agency reviews the goods or lets them proceed', () => {
    const s = uc(e1('P'), agency({ pgaEntryLevelStatusCode: '01', pgaEntryLevelStatusMessage: 'DATA UNDER PGA REVIEW' }), agency({ pgaEntryLevelStatusCode: '07', pgaEntryLevelStatusMessage: 'MAY PROCEED', pgaLineLevelStatusCode: '07' }));
    expect(told(s).title).toBeUndefined();
    expect(told(s).text).toContain('FDA (DEV): MAY PROCEED.');
  });

  it.each([
    ['another status', { pgaEntryLevelStatusCode: '02', pgaEntryLevelStatusMessage: 'HOLD INTACT' }],
    ['another status on a line', { pgaEntryLevelStatusCode: '07', pgaEntryLevelStatusMessage: 'MAY PROCEED', pgaLineLevelStatusCode: '02', beginningCbpLine: '3' }],
    ['a hold', { pgaEntryLevelStatusCode: '01', pgaEntryHoldType: '2' }],
    ['a document it needs', { pgaEntryLevelStatusCode: '01', documentTypeCode: 'FDA01' }],
    ['no status we can read', {}],
  ])('tells about an agency that has %s', (_what, fields) => {
    expect(told(uc(e1('P'), agency(fields))).title).toBe('An agency sent a status for entry S7P00006102');
  });

  it('tells about what an agency writes, whatever its status', () => {
    const s = uc(e1('P'), agency({ pgaEntryLevelStatusCode: '07', pgaEntryLevelStatusMessage: 'MAY PROCEED' }), writeRecord(UC_SO72, { commentsToTrade: 'SEND THE PRIOR NOTICE' }));
    expect(told(s).title).toBe(TITLES.P);
  });

  it('keeps apart two statuses of one day: by time, lines and reasons', () => {
    const { text } = told(uc(e1('P'),
      agency({ statusActionDate: '102926', statusActionTime: '0905', pgaLineLevelStatusCode: '02', statusReasonCode: '22', beginningCbpLine: '3', endingCbpLine: '5' }),
      writeRecord(UC_SO71, { referenceIdNumber: 'PN123', subReasonCode1: '188', subReasonCode2: '101' })));
    expect(text).toContain('FDA (DEV): status 02, reason code 22, further reason codes 188 101, reference PN123, lines 3 to 5, 10/29/26 09:05.');
  });

  it('keeps the words of a remark apart where CBP starts a new record', () => {
    const first = `${'X'.repeat(70)} LINES`;
    expect(told(uc(e1('3'), writeRecord(UC_E3, { remarks: first }), writeRecord(UC_E3, { remarks: 'BEFORE FRIDAY' }))).text).toContain('LINES BEFORE FRIDAY');
  });

  it('gives what the agency wrote, the line, and the document it needs', () => {
    const { text } = told(uc(e1('P'), agency({ pgaLineLevelStatusCode: '02', beginningCbpLine: '3', documentTypeCode: 'FDA01' }), writeRecord(UC_SO72, { commentsToTrade: 'CALL THE DISTRICT OFFICE' })));
    expect(text).toContain('FDA (DEV): status 02, line 3, needs document type FDA01, "CALL THE DISTRICT OFFICE".');
  });

  it('tells about a code CBP has added since', () => {
    const s = uc(e1('Z'));
    expect(told(s).title).toBe('CBP sent a notice about entry S7P00006102');
    expect(s.conditions[0]).toMatchObject({ code: 'Z', narrative: 'Status Z' });
  });

  it('has no entry when CBP refused or garbled the message', () => {
    expect(uc('garbage').keys.entryNumber).toBeUndefined();
    expect(uc('garbage').conditions).toEqual([]);
  });
});
