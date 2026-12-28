/** Whether a client is a U.S. importer of record: each check the broker made, what it looked at, and the records. */
import { useState } from 'react';
import { importerChecksApi } from '@/api/client';
import { Pencil, Plus } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { useClientRecords } from '@/hooks/useClients';
import { formatDay } from '@/lib/calendarDay';
import type { Client, ImporterCheck, RecordFile } from '@/types/client';
import { BASES, RECORDS } from './importerCheckWords';
import { ImporterCheckDialog } from './ImporterCheckDialog';
import { can } from './recordForm';
import { AddFile, RecordFiles, RecordSection, RemoveDialog, StatusPill } from './RecordParts';

const STATUS = {
  qualifies: { tone: 'done', words: 'Found to qualify' },
  due: { tone: 'soon', words: 'Check again' },
  not_proven: { tone: 'urgent', words: 'Not proven' },
} as const;
const PEOPLE = ['INDIVIDUAL', 'SOLE_PROPRIETOR'];
/** What does not fit between the latest check and what the client page says above. */
function mismatch({ legalForm, nonResident }: Client, basis: ImporterCheck['basis']): string | null {
  if (!basis) return null;
  const known = legalForm && legalForm !== 'OTHER';
  const person = known ? PEOPLE.includes(legalForm) : basis === 'INDIVIDUAL';
  if (person !== (basis === 'INDIVIDUAL')) return person ? 'The latest check is for a company, but the legal form above is a person.' : 'The latest check is for a person, but the legal form above is a company. A company has to qualify itself, whoever owns it.';
  return nonResident && !person ? 'This client is marked above as not established in the United States. A company has to be located there to qualify.' : null;
}
type Open = { what: 'add' } | { what: 'edit' | 'remove'; check: ImporterCheck; file?: RecordFile };

export function ImporterChecks({ client, user }: { client: Client; user: { role: string; firstName: string; lastName: string } }) {
  const records = useClientRecords(client.id, importerChecksApi);
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  const { canEdit } = can(user.role);
  return (
    <>
      <RecordSection title="U.S. importer check" about="Before you tell CBP that this client is a U.S. importer of record, look at its records, and keep them for five years. What stands here is your own finding: we do not check it, and CBP is not told." what="checks" records={records}>
        {(checks) => (
          <>
            {checks.length === 0 && <p className="text-[13px]">Not checked yet.</p>}
            {checks[0] && mismatch(client, checks[0].basis) && <p className="mb-4 rounded-lg bg-soon-tint px-3 py-2 text-[13px]">{mismatch(client, checks[0].basis)}</p>}
            <ul className="divide-y divide-border/70">
              {checks.map((c, i) => <CheckRow key={c.id} client={client} check={c} earlier={i > 0} role={user.role} onOpen={setOpen} />)}
            </ul>
            {canEdit && <Button type="button" variant="outline" size="sm" className="mt-4" onClick={() => setOpen({ what: 'add' })}><Plus aria-hidden />Add a check</Button>}
          </>
        )}
      </RecordSection>
      {open?.what === 'add' && <ImporterCheckDialog client={client} me={`${user.firstName ?? ''} ${user.lastName ?? ''}`.trim()} onClose={close} />}
      {open?.what === 'edit' && <ImporterCheckDialog client={client} check={open.check} me="" onClose={close} />}
      {open?.what === 'remove' && <RemoveDialog clientId={client.id} api={importerChecksApi} id={open.check.id} file={open.file} title="Remove this check?" about="Only for one added by mistake. If something changed since, add a new check instead." onClose={close} />}
    </>
  );
}

function CheckRow({ client, check: c, earlier, role, onOpen }: { client: Client; check: ImporterCheck; earlier: boolean; role: string; onOpen: (open: Open) => void }) {
  const { canEdit, isAdmin } = can(role);
  const about = `the check of ${formatDay(c.checkedOn)}`;
  const { tone, words } = earlier ? { tone: 'calm' as const, words: 'Earlier check' } : STATUS[c.status];
  const lookedAt = c.records.map((r) => (r === 'OTHER' ? c.otherRecords : RECORDS[r].short));
  const line = 'mt-0.5 break-words text-[12.5px] text-muted-foreground';
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <p className="break-words text-[13px] font-medium">{c.basis ? BASES[c.basis].label : 'Not shown to be a U.S. importer of record'}</p>
          <p className={line}>Checked {formatDay(c.checkedOn)} by {c.checkedBy}{c.correctedOn && `, corrected ${formatDay(c.correctedOn)}`}</p>
          {lookedAt.length > 0 && <p className={line}>Looked at: {lookedAt.join(', ')}</p>}
          {c.note && <p className={`${line} whitespace-pre-wrap`}>{c.note}</p>}
          {!earlier && c.nextCheckOn && <p className={line}>Check again on {formatDay(c.nextCheckOn)}</p>}
          <p className={line}>Keep these records until at least {formatDay(c.keepUntil)}</p>
        </div>
        <StatusPill tone={tone}>{words}</StatusPill>
      </div>
      <RecordFiles clientId={client.id} api={importerChecksApi} id={c.id} files={c.files} role={role} none="No copies of the records added yet." onRemove={(file) => onOpen({ what: 'remove', check: c, file })} />
      {canEdit && (
        <div className="mt-2 flex flex-wrap gap-x-1 gap-y-1 -ml-2">
          <AddFile clientId={client.id} api={importerChecksApi} id={c.id} about={about} />
          <Button type="button" variant="ghost" size="sm" className="h-8 px-2" aria-label={`Correct ${about}`} onClick={() => onOpen({ what: 'edit', check: c })}><Pencil aria-hidden />Correct</Button>
          {isAdmin && <Button type="button" variant="ghost" size="sm" className="h-8 px-2" aria-label={`Remove ${about}`} onClick={() => onOpen({ what: 'remove', check: c })}>Remove</Button>}
        </div>
      )}
    </li>
  );
}
