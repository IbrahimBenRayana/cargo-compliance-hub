/** Routes `/statements` and `/statements/:id`: only while the server shows CBP statements to this user. */
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft } from '@/components/icons';
import { PageLoading } from '@/components/PageLoading';
import { StatementList } from '@/components/statements/StatementList';
import { StatementView } from '@/components/statements/StatementView';
import { Button } from '@/components/ui/button';
import { useCurrentUser } from '@/hooks/useAuth';
import { useStatement } from '@/hooks/useStatements';
import NotFound from './NotFound';

function OneStatement({ id }: { id: string }) {
  const { data, isError, error, refetch } = useStatement(id);
  const missing = isError && /not found|404/i.test(String((error as Error)?.message));
  return (
    <div className="dash-enter mx-auto flex max-w-[1200px] flex-col gap-5 pb-16">
      <Link to="/statements" className="inline-flex w-fit items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" aria-hidden />Statements</Link>
      {data ? <StatementView statement={data} /> : missing ? <p className="text-[13px]">This statement is not here.</p> : isError ? (
        <div className="flex items-center gap-3 text-[13px]"><p>We could not load the statement.</p><Button size="sm" variant="outline" onClick={() => refetch()}>Try again</Button></div>
      ) : <div role="status" aria-label="Loading the statement" className="dash-sk h-48 w-full" />}
    </div>
  );
}

export default function StatementsPage() {
  const { id } = useParams();
  const { data: user } = useCurrentUser();
  if (!user) return <PageLoading />;
  if (!user.features?.cbpStatements) return <NotFound />;
  return id ? <OneStatement id={id} /> : <StatementList />;
}
