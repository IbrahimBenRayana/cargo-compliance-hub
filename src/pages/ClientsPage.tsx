/** Route `/clients`: only while the server has client records on for this user. */
import { ClientsHome } from '@/components/clients/ClientsHome';
import { PageLoading } from '@/components/PageLoading';
import { useCurrentUser } from '@/hooks/useAuth';
import NotFound from './NotFound';

export default function ClientsPage() {
  const { data: user } = useCurrentUser();
  if (!user) return <PageLoading />;
  return user.features?.clientFiles ? <ClientsHome canEdit={user.role !== 'viewer'} isAdmin={['owner', 'admin'].includes(user.role)} /> : <NotFound />;
}
