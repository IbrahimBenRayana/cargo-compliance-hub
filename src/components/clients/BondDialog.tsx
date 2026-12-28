/** Adding, correcting and ending a customs bond. */
import { useState } from 'react';
import { bondsApi } from '@/api/client';
import type { Bond, BondInput, Client } from '@/types/client';
import { ACTIVITIES, dollars, lowest } from './bondWords';
import { PickField, TextField } from './fields';
import { FileField, Shell } from './RecordDialog';
import { useRecordForm } from './recordForm';

const TYPES = [{ value: 'CONTINUOUS', label: 'Continuous' }, { value: 'SINGLE', label: 'Single transaction' }];
const PURPOSES = (['1', '16', '1A', '2', '3', '3A', '4'] as const).map((value) => ({ value, label: `${value}: ${ACTIVITIES[value]}` }));

export function BondDialog({ client, bond, onClose }: { client: Client; bond?: Bond; onClose: () => void }) {
  const numbers = client.numbers.map((n) => ({ value: n.id, label: n.nameOnFile ? `${n.number}, ${n.nameOnFile}` : n.number }));
  const [draft, setDraft] = useState({
    // One that was removed from the client has to be chosen again.
    numberId: bond ? (numbers.some((n) => n.value === bond.numberId) ? bond.numberId! : '') : numbers.length === 1 ? numbers[0].value : '',
    type: bond?.type ?? 'CONTINUOUS', activity: bond?.activity ?? '1', suretyCode: bond?.suretyCode ?? '', bondNumber: bond?.bondNumber ?? '', amount: bond ? bond.amount.toLocaleString('en-US') : '',
    effectiveOn: bond?.effectiveOn ?? '', terminatedOn: bond?.terminatedOn ?? '', usedFor: bond?.usedFor ?? '',
  });
  const continuous = draft.type === 'CONTINUOUS';
  const numberGone = bond?.numberId === null;
  // What does not apply is not sent: nobody could see what is wrong with it.
  const input = { ...draft, numberId: draft.numberId || (numberGone ? null : ''), terminatedOn: continuous ? draft.terminatedOn : '', usedFor: continuous ? '' : draft.usedFor } as BondInput;
  const { errors, setFile, shell } = useRecordForm({ clientId: client.id, api: bondsApi, record: bond, input, done: bond ? 'Bond saved.' : 'Bond added.', onClose });
  const text = (name: keyof typeof draft) => ({ value: draft[name], onChange: (v: string) => setDraft((d) => ({ ...d, [name]: v })), error: errors[name] });
  const least = lowest(draft.type, draft.activity);
  return (
    <Shell {...shell} title={bond ? 'Edit bond' : 'Add a bond'} about="For your own records: it is not sent to CBP." submit={bond ? 'Save changes' : 'Add'}>
      <PickField label="Importer number" required={!numberGone} empty="Choose" hint={numberGone ? 'The number this bond was for was removed from the client. Choose one if it still applies.' : undefined} className="sm:col-span-2" options={numbers} {...text('numberId')} />
      <PickField label="Kind" required empty="Choose" options={TYPES} {...text('type')} />
      <PickField label="For" required empty="Choose" options={PURPOSES} {...text('activity')} />
      <TextField label="Amount in dollars" required hint={least ? `CBP's usual lowest amount is ${dollars(least)}.` : undefined} {...text('amount')} />
      <TextField label="Surety code" required mono hint="3 characters." {...text('suretyCode')} />
      <TextField label="Bond number" mono {...text('bondNumber')} />
      <TextField label={continuous ? 'In effect from' : 'Date of the bond'} required type="date" {...text('effectiveOn')} />
      {continuous
        ? <TextField label="Terminated on" type="date" hint="Only if it is ending. It counts through this day." {...text('terminatedOn')} />
        : <TextField label="Used for" hint="The entry number or bill of lading." {...text('usedFor')} />}
      {!bond && <FileField label="Copy of the bond" note="You can also add it later." onChange={setFile} />}
    </Shell>
  );
}
