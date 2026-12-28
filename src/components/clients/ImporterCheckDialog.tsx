/** Adding and correcting a U.S. importer check. */
import { useState } from 'react';
import { importerChecksApi } from '@/api/client';
import type { Client, ImporterCheck, ImporterCheckInput } from '@/types/client';
import { ChooseField, LongField, PickField, TextField } from './fields';
import { BASES, RECORDS } from './importerCheckWords';
import { FileField, Shell } from './RecordDialog';
import { useRecordForm } from './recordForm';

const RESULTS = [{ value: 'QUALIFIES', label: 'It qualifies as a U.S. importer of record' }, { value: 'NOT_PROVEN', label: 'It does not, or it did not prove it' }];
const options = <K extends string>(words: Record<K, { label: string }>) => (Object.keys(words) as K[]).map((value) => ({ value, label: words[value].label }));

export function ImporterCheckDialog({ client, check, me, onClose }: { client: Client; check?: ImporterCheck; me: string; onClose: () => void }) {
  const [draft, setDraft] = useState({
    checkedOn: check?.checkedOn ?? '', checkedBy: check?.checkedBy ?? me, result: check?.result ?? '', basis: check?.basis ?? '', otherRecords: check?.otherRecords ?? '', note: check?.note ?? '', nextCheckOn: check?.nextCheckOn ?? '',
  });
  const [records, setRecords] = useState<string[]>(check?.records ?? []);
  // What does not apply is not sent: nobody could see what is wrong with it.
  const input = { ...draft, basis: draft.result === 'QUALIFIES' ? draft.basis : '', otherRecords: records.includes('OTHER') ? draft.otherRecords : '', records } as ImporterCheckInput;
  const { errors, setFile, shell } = useRecordForm({ clientId: client.id, api: importerChecksApi, record: check, input, done: check ? 'Check saved.' : 'Check added.', onClose });
  const text = (name: keyof typeof draft) => ({ value: draft[name], onChange: (v: string) => setDraft((d) => ({ ...d, [name]: v })), error: errors[name] });
  const qualifies = draft.result !== 'NOT_PROVEN';
  return (
    <Shell
      {...shell} title={check ? 'Correct this check' : 'Add a U.S. importer check'} submit={check ? 'Save changes' : 'Add'}
      about={check ? 'Only to correct what was typed. If something changed since, add a new check instead. The history keeps what it said before.' : `What you found for ${client.name}. For your own records: it is not sent to CBP, and we do not check it.`}
    >
      <PickField label="What you found" required empty="Choose" className="sm:col-span-2" options={RESULTS} {...text('result')} />
      {draft.result === 'QUALIFIES' && <PickField label="How it qualifies" required empty="Choose" className="sm:col-span-2" options={options(BASES)} hint={BASES[draft.basis as keyof typeof BASES]?.means} {...text('basis')} />}
      <TextField label="Checked by" required {...text('checkedBy')} />
      <TextField label="Date of the check" required type="date" {...text('checkedOn')} />
      <ChooseField label="What you looked at" required={qualifies} className="sm:col-span-2" options={options(RECORDS)} value={records} onChange={setRecords} error={errors.records} />
      {records.includes('OTHER') && <TextField label="What else" required className="sm:col-span-2" {...text('otherRecords')} />}
      <LongField label={qualifies ? 'Note' : 'Why not, or what is missing'} required={!qualifies} className="sm:col-span-2" {...text('note')} />
      <TextField label="Check again on" type="date" hint="CBP expects you to keep checking and sets no date. We show yours here, without a reminder." {...text('nextCheckOn')} />
      {!check && <FileField label="Copy of a record" note="Add more after saving. Viewers on your team cannot open them." onChange={setFile} />}
    </Shell>
  );
}
