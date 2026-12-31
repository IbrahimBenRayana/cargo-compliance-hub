/** The dialog that adds or corrects a record kept on a client. */
import { useEffect, useId, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FINISH_DATE, unfinishedDate } from './clientDraft';
import { FILE_TYPES } from './recordForm';

/** Stays open when somebody clicks beside it: what was typed is not lost. */
export function Shell({ title, about, refusal, onRefuse, busy, submit, onSubmit, onClose, working = 'Saving…', blocked = false, children }: {
  title: string; about: string; refusal: string; onRefuse: (message: string) => void; busy: boolean; submit: string; onSubmit: () => void; onClose: () => void; /** While busy. */ working?: string; /** It cannot be done now. */ blocked?: boolean; children: React.ReactNode;
}) {
  const box = useRef<HTMLParagraphElement>(null);
  // It is at the top, and on a phone the button is far below it.
  useEffect(() => { if (refusal && !busy) box.current?.focus(); }, [refusal, busy]);
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{about}</DialogDescription>
        </DialogHeader>
        <form noValidate className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (busy || blocked) return; if (unfinishedDate(e.currentTarget)) onRefuse(FINISH_DATE); else onSubmit(); }}>
          {refusal && <p ref={box} role="alert" tabIndex={-1} className="scroll-mt-6 rounded-lg outline-none bg-urgent-tint px-3 py-2 text-[13px] text-urgent">{refusal}</p>}
          <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">{children}</fieldset>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" size="sm" disabled={busy || blocked}>{busy ? working : submit}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function FileField({ label, note, onChange }: { label: string; note: string; onChange: (file?: File) => void }) {
  const id = useId();
  return (
    <div className="min-w-0 sm:col-span-2">
      <label htmlFor={id} className="mb-1 block text-[13px] font-medium">{label}</label>
      <input id={id} type="file" accept={FILE_TYPES} aria-describedby={`${id}-note`} onChange={(e) => onChange(e.target.files?.[0])} className="block w-full min-w-0 text-[13px] file:mr-3 file:h-8 file:rounded-md file:border file:border-solid file:border-input file:bg-background file:px-3 file:text-[13px]" />
      <p id={`${id}-note`} className="mt-1 text-[12.5px] text-muted-foreground">PDF, JPEG or PNG, up to 10 MB. {note}</p>
    </div>
  );
}
