/** Route `/clients/from-filings`. */
import { FromFilings } from '@/components/clients/FromFilings';
import { PageLoading } from '@/components/PageLoading';
import { useCurrentUser } from '@/hooks/useAuth';
import NotFound from './NotFound';

export default function ClientsFromFilingsPage() {
  const { data: user } = useCurrentUser();
  if (!user) return <PageLoading />;
  return user.features?.clientFiles && user.role !== 'viewer' ? <FromFilings /> : <NotFound />;
}
