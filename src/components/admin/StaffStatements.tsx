/** Staff: every CBP statement stored here, held ones first with why, whatever CBP_STATEMENTS says. */
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Loader2 } from '@/components/icons';
import { StatementView } from '@/components/statements/StatementView';
import { StatusTag } from '@/components/statements/StatusTag';
import { KIND, day, usd } from '@/components/statements/words';
import { useStaffStatement, useStaffStatements } from '@/hooks/useStatements';

function StatementSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data: s } = useStaffStatement(id);
  return (
    <Sheet open={!!id} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-3xl">
        <SheetHeader>
          <SheetTitle>Statement {s?.statementNumber ?? ''}</SheetTitle>
          <SheetDescription>{s ? (s.heldReason ? `Held: ${s.heldReason}. No customer sees it.` : `Shown to ${s.orgName ?? 'its customer'} when CBP_STATEMENTS lets them.`) : 'Loading.'}</SheetDescription>
        </SheetHeader>
        {s ? (
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge variant="secondary">CBP {s.environment}</Badge>
              {s.filerCode && <Badge variant="outline" className="font-mono">filer {s.filerCode}</Badge>}
              <Badge variant="outline">version {s.version}</Badge>
            </div>
            <StatementView statement={s} linked={false} />
          </div>
        ) : id && <Loader2 className="m-6 h-5 w-5 animate-spin text-muted-foreground" />}
      </SheetContent>
    </Sheet>
  );
}

export function StaffStatements() {
  const [open, setOpen] = useState<string | null>(null);
  const { data: rows, isLoading, isError } = useStaffStatements();
  if (isLoading) return <Loader2 className="m-6 h-5 w-5 animate-spin text-muted-foreground" />;
  if (isError) return <p className="p-6 text-sm text-red-600">We could not load the statements.</p>;
  if (!rows?.length) return <p className="p-6 text-sm text-muted-foreground">No statements from CBP yet.</p>;
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Statement</TableHead>
            <TableHead>Kind</TableHead>
            <TableHead>Print date</TableHead>
            <TableHead className="text-right">Amount due</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Customer</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((s) => (
            <TableRow key={s.id} className="cursor-pointer" onClick={() => setOpen(s.id)}>
              <TableCell className="font-mono">
                <button type="button" aria-label={`Open statement ${s.statementNumber}`} className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{s.statementNumber}</button>
              </TableCell>
              <TableCell>{KIND[s.kind].short}</TableCell>
              <TableCell className="whitespace-nowrap tabular-nums">{day(s.printDate)}</TableCell>
              <TableCell className="text-right tabular-nums">{usd(s.amountDueCents)}</TableCell>
              <TableCell><StatusTag stage={s.stage} status={s.status} changed={s.changed} /></TableCell>
              <TableCell className="text-xs">{s.held ? <span className="text-amber-700 dark:text-amber-300">Held: {s.heldReason}</span> : s.orgName}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <StatementSheet id={open} onClose={() => setOpen(null)} />
    </>
  );
}
