/**
 * A delete sends the 10-record alone, so it is built from the entry's
 * identity and nothing else: a half-typed edit elsewhere cannot stop it.
 */
import { RecordCodecError } from '../records/codec.js';
import type { AeEntrySummaryInput } from '../ae/builder.js';
import type { AbiDocumentBody } from '../../services/abi/types.js';
import { splitV1EntryNumber } from './migrateV1.js';

export function entryDeleteInput(v1: Partial<Pick<AbiDocumentBody, 'entryNumber' | 'entryType' | 'location'>>): AeEntrySummaryInput {
  const { filerCode, entryNumber } = splitV1EntryNumber(String(v1.entryNumber ?? ''));
  const districtPortOfEntry = v1.location?.portOfEntry ?? '';
  const entryTypeCode = v1.entryType ?? '';
  const missing = [
    ...(/^\d{4}$/.test(districtPortOfEntry) ? [] : [{ record: 'Entry', field: 'location.portOfEntry', message: 'The port of entry CBP has for this entry is needed to delete it.' }]),
    ...(/^\d{2}$/.test(entryTypeCode) ? [] : [{ record: 'Entry', field: 'entryType', message: 'The entry type CBP has for this entry is needed to delete it.' }]),
  ];
  if (missing.length > 0) throw new RecordCodecError(missing);
  return { action: 'D', filerCode, entryNumber, districtPortOfEntry, entryTypeCode };
}
