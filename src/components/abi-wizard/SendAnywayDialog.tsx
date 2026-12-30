/**
 * "Send anyway?": the server answers 409 CBP_WARNINGS_UNACKNOWLEDGED when it
 * expects CBP to warn about or reject the entry (foreign IOR rule), or when
 * the client's file says something against it, and each message says which. The user can go back and
 * fix it, or send anyway, which the server records in the audit log.
 */
import { useState } from 'react';
import { AlertTriangle } from '@/components/icons';
import type { SendWarning } from '@/lib/sendWarnings';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';

export function SendAnywayDialog({
  warnings,
  about,
  asking = false,
  onCancel,
  onSendAnyway,
}: {
  warnings: SendWarning[] | null;
  /** Which one of several it is about. */
  about?: string;
  /** Approval is being asked for: nothing is sent yet. */
  asking?: boolean;
  onCancel: () => void;
  onSendAnyway: () => void;
}) {
  const [sure, setSure] = useState(false);
  const client = warnings?.find((w) => w.clientId)?.clientId;
  return (
    <AlertDialog
      open={warnings !== null}
      onOpenChange={(open) => {
        if (!open) {
          setSure(false);
          onCancel();
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-soon" />
            Check this before you send
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="text-left space-y-2">
              {about && <p className="break-words font-medium text-foreground">{about}</p>}
              {warnings?.map((w) => (
                <p key={w.code}>{w.message}</p>
              ))}
              {warnings?.some((w) => w.code.startsWith('CTPAT_') || w.code === 'PRINCIPAL_MISSING') && (
                <p>
                  CBP checks CTPAT itself. If your CTPAT answers are out of date, fix them on the Importer step or in
                  Settings instead.
                </p>
              )}
              {/* A new tab: this one still holds what is being sent. */}
              {client && (
                <a href={`/clients/${client}`} target="_blank" rel="noreferrer" className="inline-block font-medium text-foreground underline underline-offset-2">
                  Open the client&apos;s file
                </a>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex items-start gap-3">
          <Checkbox id="send-anyway" checked={sure} onCheckedChange={(c) => setSure(c === true)} className="mt-0.5 rounded-[4px]" />
          <Label htmlFor="send-anyway" className="cursor-pointer text-sm font-normal leading-snug">
            {asking ? 'I understand, ask for approval anyway. The approver sees this.' : 'I understand, send it anyway. This is recorded.'}
          </Label>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Go back</AlertDialogCancel>
          <AlertDialogAction
            disabled={!sure}
            onClick={() => {
              setSure(false);
              onSendAnyway();
            }}
          >
            {asking ? 'Ask for approval' : 'Send anyway'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
