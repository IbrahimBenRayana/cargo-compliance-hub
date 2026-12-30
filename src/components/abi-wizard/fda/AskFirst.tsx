/** Asks before a step on the line. What was pressed can be gone by then, so the keyboard goes on from the FDA heading. */
import { useRef, type ReactElement, type ReactNode, type RefObject } from 'react';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';

export function AskFirst({ trigger, title, children, action, onConfirm, focusAfter }: {
  trigger: ReactElement; title: string; children: ReactNode; action: string; onConfirm: () => void; focusAfter: RefObject<HTMLElement>;
}) {
  const confirmed = useRef(false);
  return (
    <AlertDialog onOpenChange={(open) => { if (open) confirmed.current = false; }}>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent onCloseAutoFocus={(e) => { if (confirmed.current) { e.preventDefault(); focusAfter.current?.focus(); } }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{children}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => { confirmed.current = true; onConfirm(); }}>{action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
