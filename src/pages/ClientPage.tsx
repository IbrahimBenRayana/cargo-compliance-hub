/** Routes `/clients/new` and `/clients/:id`. */
import { useParams } from 'react-router-dom';
import { AlertTriangle } from '@/components/icons';
import { ClientForm } from '@/components/clients/ClientForm';
import { PageLoading } from '@/components/PageLoading';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/hooks/useAuth';
import { useClient } from '@/hooks/useClients';
import NotFound from './NotFound';

export default function ClientPage() {
  const { id } = useParams();
  const { data: user } = useCurrentUser();
  const on = !!user?.features?.clientFiles;
  const client = useClient(on ? id : undefined);
  if (!user) return <PageLoading />;
  const canEdit = user.role !== 'viewer';
  if (!on || (!id && !canEdit)) return <NotFound />;
  if (!id) return <ClientForm key="new" canEdit userId={user.id} />;
  if (client.data) return <ClientForm key={id} client={client.data} canEdit={canEdit} userId={user.id} reload={async () => (await client.refetch({ throwOnError: true })).data} />;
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
