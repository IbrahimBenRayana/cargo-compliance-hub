import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { adminApi } from '@/api/client';
import type { AdminOrganization } from '@/api/client';
import { EntryBlocksSection } from './EntryBlocksSection';

/**
 * Set a client's CBP identity (native go-live Phase 2). This is what makes
 * their filings legal to transmit: their own filer code (never S7P), and the dates their CBP client rep approved
 * us: one for entries and ISF, one for in-bond.
 */
export function CbpSetupDialog({ org, onClose }: {
  org: AdminOrganization | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [filerCode, setFilerCode] = useState('');
  const [gateway, setGateway] = useState<'NATIVE' | 'CC'>('NATIVE');
  const [isfDefault, setIsfDefault] = useState<'SIGMA' | 'CLIENT'>('SIGMA');
  // S7P confirmed on purpose for a client who could file under their own code.
  const [keepSigma, setKeepSigma] = useState(false);
  const [originator, setOriginator] = useState('');
  const [approvedAt, setApprovedAt] = useState('');
  const [approvedBy, setApprovedBy] = useState('');
  // Null until edited here, so an open page never puts back a date someone else removed.
  const [inbondEdit, setInbondEdit] = useState<string | null>(null);
  const [notes, setNotes] = useState('');

  useEffect(() => {
    if (!org) return;
    setFilerCode(org.cbp?.filerCode ?? '');
    setGateway(org.cbp?.gateway ?? 'NATIVE');
    setIsfDefault(org.cbp?.isfFilerModeDefault ?? 'SIGMA');
    setKeepSigma(false);
    setOriginator(org.cbp?.airAmsOriginator ?? '');
    setApprovedAt(org.cbp?.serviceCenterApprovedAt ? org.cbp.serviceCenterApprovedAt.slice(0, 10) : '');
    setApprovedBy(org.cbp?.serviceCenterApprovedBy ?? '');
    setInbondEdit(null);
    setNotes(org.cbp?.notes ?? '');
  }, [org]);

  const code = filerCode.trim().toUpperCase();
  const codeError =
    code && !/^[A-Z0-9]{3}$/.test(code) ? 'Three letters or digits'
    : code === 'S7P' ? "S7P is Sigma's own filer code"
    : undefined;
  const orig = originator.trim().toUpperCase();
  const originatorError = orig && !/^[A-Z0-9]{7}$/.test(orig) ? 'Seven letters or digits' : undefined;
  // The default is ours, so a client with their own approved code would file
  // ISFs under S7P unless someone chooses.
  const mustChooseFiler = isfDefault === 'SIGMA' && !keepSigma && !!code && !codeError && !!approvedAt;
  // A demo company is set to CLIENT with no code of its own: not for this edit to fix.
  const isfAsSaved = org?.cbp?.isfFilerModeDefault === 'CLIENT' && code === (org.cbp.filerCode ?? '')
    && approvedAt === (org.cbp.serviceCenterApprovedAt?.slice(0, 10) ?? '');
  const clientModeBlocked = isfDefault === 'CLIENT' && (!code || !approvedAt) && !isfAsSaved;
  // CBP approves a filer code, so another code starts without the approval.
  const savedInbondAt = org?.cbp?.inbondApprovedAt?.slice(0, 10) ?? '';
  const otherCode = !!org?.cbp?.filerCode && code !== org.cbp.filerCode;
  const inbondAt = inbondEdit ?? (otherCode ? '' : savedInbondAt);

  const save = useMutation({
    mutationFn: () =>
      adminApi.setCbpSetup(org!.id, {
        gateway,
        filerCode: code || null,
        isfFilerModeDefault: isfDefault,
        airAmsOriginator: orig || null,
        serviceCenterApprovedAt: approvedAt || null,
        serviceCenterApprovedBy: approvedBy.trim() || null,
        ...((inbondEdit !== null || otherCode) && { inbondApprovedAt: inbondAt || null }),
        notes: notes.trim() || null,
      }),
    onSuccess: () => {
      toast.success(`CBP setup saved for ${org!.name}`);
      queryClient.invalidateQueries({ queryKey: ['admin', 'organizations'] });
      onClose();
    },
    onError: (err: unknown) => toast.error(err instanceof Error ? err.message : 'Could not save CBP setup'),
  });

  return (
    <Dialog open={!!org} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>CBP setup: {org?.name}</DialogTitle>
          <DialogDescription>
            Entries, in-bonds, and ISF filed under the client&apos;s own code transmit only with a filer code and
            the approval of the client&apos;s CBP rep.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="cbp-filer">Client filer code</Label>
              <Input
                id="cbp-filer"
                value={filerCode}
                onChange={(e) => setFilerCode(e.target.value.toUpperCase())}
                maxLength={3}
                placeholder="e.g. ABC"
                className="font-mono uppercase"
                aria-invalid={codeError ? true : undefined}
              />
              {codeError && <p className="text-xs text-urgent">{codeError}</p>}
            </div>
            <div className="space-y-1.5">
              <Label>Gateway</Label>
              <Select value={gateway} onValueChange={(v) => setGateway(v as 'NATIVE' | 'CC')}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="NATIVE">Native (our CBP connection)</SelectItem>
                  <SelectItem value="CC">CustomsCity (fallback)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 border-t border-border/70 pt-4 sm:grid-cols-2">
            <h3 className="text-[13px] font-semibold sm:col-span-2">Approval by the client&apos;s CBP rep</h3>
            <div className="space-y-1.5">
              <Label htmlFor="cbp-approved">Entries and ISF approved on</Label>
              <Input id="cbp-approved" type="date" value={approvedAt} onChange={(e) => setApprovedAt(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cbp-inbond-approved">In-bond approved on</Label>
              <Input id="cbp-inbond-approved" type="date" value={inbondAt} onChange={(e) => setInbondEdit(e.target.value)} aria-describedby="cbp-inbond-hint" />
            </div>
            <p id="cbp-inbond-hint" className="text-xs text-muted-foreground sm:col-span-2">
              CBP approves in-bond separately. Enter a date only when the rep confirmed in-bond (QP/WP) by name.
            </p>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="cbp-approver">Approved by (CBP rep)</Label>
              <Input id="cbp-approver" value={approvedBy} onChange={(e) => setApprovedBy(e.target.value)} placeholder="Name or email" />
            </div>
          </div>

          <div className="space-y-1.5 border-t border-border/70 pt-4">
            <Label htmlFor="cbp-air-originator">Air AMS originator</Label>
            <Input
              id="cbp-air-originator"
              value={originator}
              onChange={(e) => setOriginator(e.target.value.toUpperCase())}
              maxLength={7}
              placeholder="Assigned by CBP"
              className="font-mono uppercase sm:max-w-[12rem]"
              aria-invalid={originatorError ? true : undefined}
              aria-describedby="cbp-air-originator-hint"
            />
            {originatorError ? (
              <p className="text-xs text-urgent">{originatorError}</p>
            ) : (
              <p id="cbp-air-originator-hint" className="text-xs text-muted-foreground">
                The 7-character address CBP assigns this client for house air waybills. Air sends refuse until it is set.
              </p>
            )}
          </div>

          <div className="space-y-1.5 border-t border-border/70 pt-4">
            <Label htmlFor="cbp-isf-default">Default ISF filer</Label>
            <Select value={isfDefault} onValueChange={(v) => { setIsfDefault(v as 'SIGMA' | 'CLIENT'); setKeepSigma(v === 'SIGMA'); }}>
              <SelectTrigger id="cbp-isf-default"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="SIGMA">Sigma files as ISF filer (S7P)</SelectItem>
                <SelectItem value="CLIENT">Client files under their own code</SelectItem>
              </SelectContent>
            </Select>
            {mustChooseFiler && (
              <div role="status" className="space-y-2 rounded-lg bg-soon-tint px-4 py-3 text-[13px]">
                <p>
                  {code} is approved, but this client&apos;s ISFs still go out under S7P, with Sigma as the filer.
                  Choose who files them.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" onClick={() => setIsfDefault('CLIENT')}>File under {code}</Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => setKeepSigma(true)}>Keep S7P</Button>
                </div>
              </div>
            )}
            {clientModeBlocked && (
              <p className="rounded-lg bg-soon-tint px-4 py-3 text-[13px]">
                Filing under the client&apos;s code needs a filer code and an approval date for entries and ISF.
              </p>
            )}
          </div>

          {org && (
            <EntryBlocksSection
              key={org.id}
              orgId={org.id}
              savedCode={org.cbp?.filerCode ?? null}
              codeEdited={code !== (org.cbp?.filerCode ?? '')}
            />
          )}

          <div className="space-y-1.5 border-t border-border/70 pt-4">
            <Label htmlFor="cbp-notes">Notes</Label>
            <Textarea id="cbp-notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="LOI sent, rep contact, anything worth keeping" />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !!codeError || !!originatorError || clientModeBlocked || mustChooseFiler}>
            {save.isPending && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
