/** Routes `/clients/new` and `/clients/:id`. */
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { AlertTriangle } from '@/components/icons';
import { ClientBonds } from '@/components/clients/ClientBonds';
import { ClientForm } from '@/components/clients/ClientForm';
import { ClientChanges, ClientDocuments, ClientFilings } from '@/components/clients/ClientHistory';
import { ClientPowers } from '@/components/clients/ClientPowers';
import { ClientSuppliers } from '@/components/clients/ClientSuppliers';
import { ImporterChecks } from '@/components/clients/ImporterChecks';
import { PageLoading } from '@/components/PageLoading';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/hooks/useAuth';
import { useClient } from '@/hooks/useClients';
import { cn } from '@/lib/utils';
import NotFound from './NotFound';

const PAGE = 'flex flex-col gap-5 pb-24 sm:pb-12';

const VIEWS = [['details', 'Details'], ['filings', 'Filings'], ['documents', 'Documents'], ['changes', 'Changes']] as const;
type View = (typeof VIEWS)[number][0];

/** Links, so Back goes to the view before and a view can be opened in its own tab. */
function Views({ id, open }: { id: string; open: View }) {
  return (
    <nav aria-label="Client" className="mt-4 flex gap-4 overflow-x-auto border-b border-border [scrollbar-width:none]">
      {VIEWS.map(([view, label]) => (
        <Link key={view} to={`/clients/${id}${view === 'details' ? '' : `?view=${view}`}`} aria-current={view === open ? 'page' : undefined}
          className={cn('-mb-px shrink-0 border-b-2 pb-2.5 pt-1 text-[13px] font-medium outline-none transition-colors duration-150 focus-visible:underline', view === open ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground can-hover:hover:text-foreground')}>
          {label}
        </Link>
      ))}
    </nav>
  );
}

export default function ClientPage() {
  const { id } = useParams();
  const { hash, key } = useLocation();
  const [params, setParams] = useSearchParams();
  const view = VIEWS.find(([v]) => v === params.get('view'))?.[0] ?? 'details';
  const { data: user } = useCurrentUser();
  const on = !!user?.features?.clientFiles;
  const client = useClient(on ? id : undefined);
  if (!user) return <PageLoading />;
  const canEdit = user.role !== 'viewer';
  if (!on || (!id && !canEdit)) return <NotFound />;
  if (!id) return <div className={PAGE}><ClientForm key="new" canEdit userId={user.id} /></div>;
  if (client.data) {
    return (
      <div className={PAGE}>
        <ClientForm key={id} client={client.data} canEdit={canEdit} userId={user.id} reload={async () => (await client.refetch({ throwOnError: true })).data}
          nav={<Views id={id} open={view} />} hidden={view !== 'details'} onShow={() => setParams({})} />
        {view === 'details' && (
          <>
            {/* Below the long form, so a reminder links straight to it. */}
            <ClientPowers key={`${id}-powers`} client={client.data} role={user.role} goTo={hash === '#powers' ? key : undefined} />
            <ClientBonds key={`${id}-bonds`} client={client.data} role={user.role} />
            <ClientSuppliers key={`${id}-suppliers`} client={client.data} role={user.role} />
            <ImporterChecks key={`${id}-checks`} client={client.data} user={user} />
          </>
        )}
        {view === 'filings' && <ClientFilings key={`${id}-filings`} clientId={id} />}
        {view === 'documents' && <ClientDocuments key={`${id}-documents`} clientId={id} role={user.role} />}
        {view === 'changes' && <ClientChanges key={`${id}-changes`} clientId={id} />}
      </div>
    );
  }
  if ((client.error as { status?: number } | null)?.status === 404) return <NotFound />;
  if (!client.isError) return <PageLoading />;
  return (
    <div className="px-4 py-14 text-center">
      <AlertTriangle className="mx-auto h-5 w-5 text-urgent" aria-hidden />
      <p className="mt-3 text-[13px] font-medium">We could not load this client.</p>
      <Button size="sm" className="mt-4" onClick={() => client.refetch()}>Try again</Button>
    </div>
  );
}
