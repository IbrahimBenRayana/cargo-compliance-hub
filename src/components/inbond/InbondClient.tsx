/** Whose in-bond this is. It names no importer, so somebody says so, also after it was sent. */
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { ClientPicker } from '@/components/clients/ClientPicker';
import { useCurrentUser } from '@/hooks/useAuth';
import { useClient } from '@/hooks/useClients';
import { useSetInbondClient } from '@/hooks/useInbond';

export function InbondClient({ id, clientId }: { id: string; clientId: string | null | undefined }) {
  const { data: user } = useCurrentUser();
  const on = !!user?.features?.clientFiles;
  const set = useSetInbondClient(id);
  const client = useClient(on && clientId ? clientId : undefined);
  if (!on) return null;
  const choose = (next: string | null) => set.mutate(next, {
    onError: (err: any) => { toast.error(err?.body?.error || 'The client was not saved. Check your connection and try again.'); },
  });
  const link = clientId && client.data && <Link to={`/clients/${clientId}?view=filings`} className="text-[13px] font-medium underline underline-offset-2">{user.role === 'viewer' ? client.data.name : 'See all filings of this client'}</Link>;
  if (user.role === 'viewer') return link ? <p className="text-[13px]">Client: {link}</p> : null;
  return (
    <div className="space-y-2 empty:hidden">
      <ClientPicker plain clientId={clientId} number="" onChoose={(file) => choose(file?.client.id ?? null)} />
      {link}
    </div>
  );
}
