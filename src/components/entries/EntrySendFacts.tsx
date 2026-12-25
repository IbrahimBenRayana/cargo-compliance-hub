import { useQuery } from '@tanstack/react-query';
import { organizationApi } from '@/api/client';
import { CBP_ENVIRONMENT } from '@/components/cbpEnvironment';
import { formatEntryNumber } from './formatEntryNumber';

/** What goes to CBP and which CBP system gets it, in the box that confirms an entry send. */
export function EntrySendFacts({ entryNumber, importer }: { entryNumber?: string | null; importer?: string | null }) {
  const { data, isError } = useQuery({ queryKey: ['org', 'cbp'], queryFn: () => organizationApi.cbpIdentity() });
  return (
    <dl className="grid grid-cols-[auto,minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-md border bg-muted/30 p-3 text-left text-sm">
      <dt className="text-muted-foreground">Entry</dt>
      <dd className="font-mono">{entryNumber ? formatEntryNumber(entryNumber) : 'No entry number yet'}</dd>
      <dt className="text-muted-foreground">Importer</dt>
      <dd className="break-words">{importer || 'No importer yet'}</dd>
      <dt className="text-muted-foreground">Sent to</dt>
      <dd>{data?.cbp.gateway === 'CC' ? 'CBP, through our gateway partner' : data ? CBP_ENVIRONMENT[data.cbp.environment] ?? 'CBP' : isError ? 'Could not look this up' : 'Checking'}</dd>
    </dl>
  );
}
