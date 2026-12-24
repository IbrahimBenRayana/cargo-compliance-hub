/**
 * Why CBP rejected the entry, or a change to it: each error in plain words,
 * where it is, and a way to the step that fixes it (cbpErrors.ts).
 */
import { useState } from 'react';
import { ArrowRight, Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import type { ABIDocumentDraft, AbiDocument } from '@/api/client';
import { isEntryEditable } from '@/lib/entryLifecycle';
import { explainCondition, parseEntryError, type EntryIssue, type EntryStepId } from './cbpErrors';

const SHOWN = 8;
/** Transport internals say nothing to a filer. */
const TECHNICAL = /mq-?bridge|customs\s*city|ECONN|ETIMEDOUT|fetch failed/i;

function Issue({ issue, onFix }: { issue: EntryIssue; onFix?: (step: EntryStepId) => void }) {
  return (
    <li className="px-5 py-4">
      {issue.where && <p className="break-words text-[12.5px] text-foreground/75">{issue.where}</p>}
      <p className="text-[13.5px] font-semibold">{issue.what ?? issue.cbpText}</p>
      {!issue.what && issue.cbpExplanation && (
        <p className="mt-1 text-[13px] text-foreground/85">CBP&apos;s explanation: {issue.cbpExplanation}</p>
      )}
      {issue.next && <p className="mt-1 text-[13px]">{issue.next}</p>}
      <p className="mt-1.5 text-[12.5px] text-foreground/75">
        CBP code <span className="font-mono">{issue.code}</span>
        {issue.what && issue.cbpText && <>{': '}<span>{issue.cbpText}</span></>}
      </p>
      {onFix && issue.step && (
        <Button size="sm" variant="outline" className="mt-2.5" onClick={() => onFix(issue.step!.id)}>
          <span>Fix <span className="sr-only">error {issue.code} </span>in the {issue.step.label} step</span>
          <ArrowRight className="h-3.5 w-3.5" aria-hidden />
        </Button>
      )}
    </li>
  );
}

export function EntryRejection({ doc, onFix, onReopen, reopening = false }: {
  doc: AbiDocument;
  /** Opens the entry form on the step that holds the data. */
  onFix: (step: EntryStepId) => void;
  /** Puts the rejected replacement back in the form. */
  onReopen?: () => void;
  reopening?: boolean;
}) {
  const [all, setAll] = useState(false);
  if (doc.status === 'CANCELLED') return null;

  const held = doc.cbpState === 'ON_FILE';
  const waiting = held && !!doc.rejectedPayload;
  const error = parseEntryError(doc.lastError);
  if (!error && !waiting) return null;

  const conditions = error?.kind === 'cbp' ? error.conditions : [];
  const fromRelease = conditions.length > 0 && conditions.every((c) => c.source === 'cargo-release');
  // CBP accepted the release after rejecting it: the old reasons no longer stand.
  if (fromRelease && doc.cargoReleaseStatus === 'ACCEPTED' && !waiting) return null;

  // Read a refused replacement against what was sent, not what CBP holds.
  const payload = (doc.rejectedPayload ?? doc.payload) as ABIDocumentDraft;
  const issues = conditions.map((c) => explainCondition(c, payload));
  const errors = issues.filter((i) => i.blocking);
  const notices = issues.filter((i) => !i.blocking);
  const action = error?.kind === 'cbp' ? error.action : null;

  let title: string;
  let detail: string | null = null;
  if (error?.kind === 'text') {
    title = doc.pendingAction ? 'We could not confirm that CBP received this' : 'The last send did not go through';
    detail = !TECHNICAL.test(error.text) ? error.text
      : doc.pendingAction ? "CBP's answer will show here when it arrives." : 'We could not reach CBP. Try again in a few minutes.';
  } else if (held && action === 'DELETE') {
    title = 'CBP did not delete this entry';
    detail = 'CBP still holds the version it accepted.';
  } else if (waiting || (held && action === 'REPLACE')) {
    title = 'CBP rejected your replacement';
    detail = 'CBP still holds the version it accepted before.';
    if (waiting) detail += ' Reopen your changes to fix and send them again. This replaces any edits made since the rejection.';
  } else if (held && fromRelease) {
    title = 'CBP rejected the cargo release request';
    detail = 'CBP holds the entry summary. Correct the entry and send a replacement.';
  } else {
    title = errors.length > 0 ? `CBP found ${errors.length} error${errors.length === 1 ? '' : 's'} to fix` : 'CBP rejected this entry';
    if (errors.length === 0 && error?.kind === 'cbp') detail = error.summary;
  }

  const fix = isEntryEditable(doc) && action !== 'DELETE' ? onFix : undefined;
  const shown = all ? errors : errors.slice(0, SHOWN);

  return (
    <section aria-labelledby="rejection-title" className="overflow-hidden rounded-xl bg-urgent-tint">
      <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
        <div className="min-w-0 flex-1 basis-64">
          <h2 id="rejection-title" className="text-[15px] font-semibold">{title}</h2>
          {detail && <p className="mt-0.5 break-words text-[13px]">{detail}</p>}
        </div>
        {waiting && onReopen && !doc.pendingAction && (
          <Button size="sm" variant="outline" disabled={reopening} onClick={onReopen}>
            {reopening && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}
            Reopen rejected changes
          </Button>
        )}
      </div>
      {errors.length > 0 && (
        <ul className="divide-y divide-foreground/10 border-t border-foreground/10">
          {shown.map((issue, i) => <Issue key={i} issue={issue} onFix={fix} />)}
        </ul>
      )}
      {errors.length > shown.length && (
        <div className="border-t border-foreground/10 px-5 py-3">
          <Button size="sm" variant="outline" onClick={() => setAll(true)}>Show all {errors.length} errors</Button>
        </div>
      )}
      {notices.length > 0 && (
        <div className="border-t border-foreground/10">
          <p className="px-5 pt-4 text-[13px] font-medium">
            {errors.length > 0
              ? `CBP also sent ${notices.length} notice${notices.length === 1 ? '' : 's'}. ${notices.length === 1 ? 'It' : 'They'} did not cause the rejection.`
              : `CBP sent ${notices.length} notice${notices.length === 1 ? '' : 's'}.`}
          </p>
          <ul>{notices.map((issue, i) => <Issue key={i} issue={issue} onFix={fix} />)}</ul>
        </div>
      )}
    </section>
  );
}
