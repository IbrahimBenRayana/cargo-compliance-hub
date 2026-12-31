/** Route `/approvals`: only while the server has approvals on for this user. */
import { ApprovalQueue } from '@/components/approvals/ApprovalQueue';
import { PageLoading } from '@/components/PageLoading';
import { useCurrentUser } from '@/hooks/useAuth';
import NotFound from './NotFound';

export default function ApprovalsPage() {
  const { data: user } = useCurrentUser();
  if (!user) return <PageLoading />;
  return user.features?.approvals ? <ApprovalQueue /> : <NotFound />;
}
