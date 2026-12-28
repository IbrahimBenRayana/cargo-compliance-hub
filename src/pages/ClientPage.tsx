/** Routes `/clients/new` and `/clients/:id`. */
import { useLocation, useParams } from 'react-router-dom';
import { AlertTriangle } from '@/components/icons';
import { ClientBonds } from '@/components/clients/ClientBonds';
import { ClientForm } from '@/components/clients/ClientForm';
import { ClientPowers } from '@/components/clients/ClientPowers';
import { ClientSuppliers } from '@/components/clients/ClientSuppliers';
import { ImporterChecks } from '@/components/clients/ImporterChecks';
import { PageLoading } from '@/components/PageLoading';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/hooks/useAuth';
import { useClient } from '@/hooks/useClients';
import NotFound from './NotFound';

const PAGE = 'flex flex-col gap-5 pb-24 sm:pb-12';

export default function ClientPage() {
  const { id } = useParams();
  const { hash, key } = useLocation();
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
        <ClientForm key={id} client={client.data} canEdit={canEdit} userId={user.id} reload={async () => (await client.refetch({ throwOnError: true })).data} />
        {/* Below the long form, so a reminder links straight to it. */}
        <ClientPowers key={`${id}-powers`} client={client.data} role={user.role} goTo={hash === '#powers' ? key : undefined} />
        <ClientBonds key={`${id}-bonds`} client={client.data} role={user.role} />
        <ClientSuppliers key={`${id}-suppliers`} client={client.data} role={user.role} />
        <ImporterChecks key={`${id}-checks`} client={client.data} user={user} />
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
