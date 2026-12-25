/** Raw CBP messages for the tests of answers that come after a send was marked not received. */
import { buildBatch, writeRecord } from '../../../abi-engine/index.js';
import { SF10, SF90 } from '../../../abi-engine/isf/recordDefs.js';

export const SN_ACCEPTED = (tag: string) => buildBatch({
  sender: { siteCode: '1303', idCode: 'S7P', password: 'X' },
  appId: 'SN',
  blocks: [{ port: '1303', filerCode: 'S7P', userData: tag, transactionLines: [
    writeRecord(SF10, { isfSubmissionType: '1', shipmentTypeCode: '01', actionCode: 'A', isfImporterNumberQualifier: 'EI', isfImporterNumber: '56-123456789', isfTransactionNumber: 'S7P-44714243754' }),
    writeRecord(SF90, { messageTypeCode: '02', narrativeMessageText: 'ISF ACCEPTED' }),
  ] }],
}).join('\n');

export const AIR_REFUSAL = (awb: string) => `\r\n\x01QK ABCDEFG\r\n.WASUSCR 01120000\r\n\x02${['FER', 'ERF/FRC 01120000', awb, 'ERR/000', 'ERR/021'].join('\r\n')}\r\n\x03`;
