/**
 * The review step: every value read from the documents, where it came from,
 * and whether it will be used. Only values the server marked Filled start
 * ticked. Nothing reaches the form until Apply.
 *
 * Keyboard, from a row's tick box: Up and Down move between rows, Space ticks,
 * E edits the value, 1 to 9 choose one of the printed values.
 */
import { Fragment, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { FileText } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import type { AcceptedValue } from '@/lib/extractionApply';
import { cn } from '@/lib/utils';
import type { Extraction, ExtractionDecision, ExtractionField } from '@/types/extraction';
import { byFieldRank, describeField, documentName, explain, GROUPS, missingText, noticeText, sourceLine, STATE_WORDS, type FieldMeta } from './fields';
import { acceptedValues, alreadyOnForm, canApply, choose, counts, decisions, differsFromForm, edit, initialRows, reviewable, toggle, tooLong, type OnForm, type ReviewRows } from './reviewState';
import { SourceViewer } from './SourceViewer';

const STATE_STYLES: Record<ExtractionField['state'], string> = {
  filled: 'bg-done-tint text-done', check: 'bg-soon-tint text-soon', conflict: 'bg-urgent-tint text-urgent', not_found: 'bg-muted text-muted-foreground',
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function ExtractionReview({ extraction, onApply, onLeave, leaveLabel = 'Discard', onForm, draft, busy }: {
  extraction: Extraction;
  onApply: (values: AcceptedValue[], decided: ExtractionDecision[]) => void;
  /** Leaving without applying. "Discard" deletes the documents; "Close" keeps them. The caller decides which this is. */
  onLeave: () => void;
  leaveLabel?: 'Discard' | 'Close';
  /** What the form already holds at a path, so a value there is kept unless the user ticks to replace it. */
  onForm?: OnForm;
  /** The form belongs to a saved draft, which saves as it is edited. */
  draft?: boolean;
  busy?: boolean;
}) {
  const fields = useMemo(() => reviewable(extraction.fields), [extraction.fields]);
  const [rows, setRows] = useState<ReviewRows>(() => initialRows(extraction, onForm));
  const boxes = useRef(new Map<string, HTMLButtonElement>());
  const inputs = useRef(new Map<string, HTMLInputElement>());

  const grouped = useMemo(() => {
    const byGroup = new Map<string, Array<{ field: ExtractionField; meta: FieldMeta }>>();
    for (const field of fields) {
      const meta = describeField(field.path);
      byGroup.set(meta.group, [...(byGroup.get(meta.group) ?? []), { field, meta }]);
    }
    return GROUPS.filter((g) => byGroup.has(g)).map((g) => ({ group: g, items: byGroup.get(g)!.sort((x, y) => byFieldRank(x.field.path, y.field.path)) }));
  }, [fields]);
  const order = useMemo(() => grouped.flatMap((g) => g.items.map((i) => i.field.path)), [grouped]);
  // The first row as displayed, so the source shown at the start belongs to the row at the top.
  const [active, setActive] = useState<string | null>(() => order[0] ?? null);

  const tally = counts(extraction, rows);
  const activeField = fields.find((f) => f.path === active);
  const activeRow = active ? rows[active] : undefined;
  const activeCandidate = activeField ? activeField.candidates[activeRow?.chosen ?? 0] ?? activeField.candidates[0] ?? null : null;

  const onRowKey = (e: KeyboardEvent, field: ExtractionField) => {
    const at = order.indexOf(field.path);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      boxes.current.get(order[at + (e.key === 'ArrowDown' ? 1 : -1)])?.focus();
    } else if (e.key.toLowerCase() === 'e') {
      e.preventDefault();
      inputs.current.get(field.path)?.focus();
    } else if (/^[1-9]$/.test(e.key) && field.candidates.length > 1 && field.candidates[Number(e.key) - 1]) {
      e.preventDefault();
      setRows((r) => choose(r, field, Number(e.key) - 1));
    }
  };

  return (
    <div className="flex flex-col">
      <div className="space-y-3 border-b border-border/70 px-5 py-4 sm:px-6">
        <p role="status" className="text-[13.5px]">
          <span className="font-medium">{plural(tally.filled, 'value')} filled</span>
          {tally.check > 0 && <>, {tally.check} to check</>}
          {tally.tooLong > 0 && <>, {tally.tooLong} too long for the form</>}
          {tally.conflict > 0 && <>, {plural(tally.conflict, 'conflict')}</>}
          {tally.notFound > 0 && <>, {tally.notFound} not usable</>}
          . Ticked values go to the form when you apply.
          {tally.keptOnForm > 0 && <> {tally.keptOnForm === 1 ? '1 field already holds a different value and keeps it' : `${tally.keptOnForm} fields already hold a different value and keep it`} unless you tick {tally.keptOnForm === 1 ? 'it' : 'them'}.</>}
        </p>
        <ul aria-label="Documents read" className="flex flex-col gap-1.5">
          {extraction.documents.map((d) => (
            <li key={d.id} className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
              <FileText className="h-3.5 w-3.5 shrink-0 translate-y-0.5 text-muted-foreground" aria-hidden />
              <span className="font-medium">{documentName(d)}</span>
              <span className="min-w-0 truncate text-muted-foreground">{d.fileName}</span>
              {(extraction.notices[d.id] ?? []).map((code) => <span key={code} className="basis-full pl-5 text-[12.5px] text-soon">{noticeText(code)}</span>)}
            </li>
          ))}
        </ul>
        {extraction.crossChecks.filter((c) => !c.ok).map((c) => (
          <p key={c.code} className="text-[13px] text-urgent">
            {c.code === 'INVOICE_NUMBER_MATCHES' ? 'The packing list refers to a different invoice number' : 'The house bill refers to a different master bill number'}
            : {c.values.join(' and ')}. These documents may not belong to the same shipment.
          </p>
        ))}
      </div>

      {fields.length === 0 ? (
        <p className="px-5 py-8 text-[13.5px] text-muted-foreground sm:px-6">Nothing could be read from these documents.</p>
      ) : (
        // On a wide screen the table scrolls inside a fixed-height area and the source stays beside it.
        <div className="grid min-h-0 lg:h-[70vh] lg:min-h-[440px] lg:grid-cols-[minmax(0,1fr)_minmax(300px,40%)]">
          <div className="min-w-0 overflow-auto">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="sticky top-0 z-10 bg-card text-[12px] text-muted-foreground shadow-[inset_0_-1px_0_hsl(var(--border)/0.7)]">
                  <th scope="col" className="w-10 py-2 pl-5 font-medium sm:pl-6"><span className="sr-only">Use</span></th>
                  <th scope="col" className="w-[26%] px-2 py-2 font-medium">Field</th>
                  <th scope="col" className="px-2 py-2 font-medium">Value</th>
                  <th scope="col" className="w-[22%] px-2 py-2 font-medium max-md:hidden">Read from</th>
                  <th scope="col" className="w-20 py-2 pl-2 pr-5 font-medium">State</th>
                </tr>
              </thead>
              <tbody>
                {grouped.map(({ group, items }) => (
                  <Fragment key={group}>
                    <tr className="border-b border-border/70 bg-muted/40">
                      <th scope="colgroup" colSpan={5} className="px-5 py-1.5 text-[12.5px] font-semibold sm:px-6">{group}</th>
                    </tr>
                    {items.map(({ field, meta }, i) => {
                      const row = rows[field.path];
                      const over = tooLong(field.path, row.value);
                      const note = over ? `${over.length} characters. The ISF takes ${over.max}: shorten it to use it.` : explain(field, extraction.documents);
                      const shown = field.candidates[row.chosen ?? 0] ?? field.candidates[0];
                      // A value that was only too long is an ordinary filled value once it has been shortened.
                      const shownState = field.reason === 'TOO_LONG' ? 'filled' : field.state;
                      const label = meta.section ? `${meta.section}: ${meta.label}` : meta.label;
                      const newSection = meta.section && items[i - 1]?.meta.section !== meta.section;
                      return (
                        <Fragment key={field.path}>
                          {newSection && (
                            <tr className="border-b border-border/40">
                              <th scope="colgroup" colSpan={5} className="px-5 pb-1 pt-2.5 text-[12px] font-medium text-muted-foreground sm:px-6">{meta.section}</th>
                            </tr>
                          )}
                          <tr
                            data-path={field.path}
                            onFocusCapture={() => setActive(field.path)}
                            onClick={() => setActive(field.path)}
                            className={cn('border-b border-border/40 align-top', active === field.path && 'bg-muted/50')}
                          >
                            <td className="py-2 pl-5 sm:pl-6">
                              <Checkbox
                                ref={(el) => { if (el) boxes.current.set(field.path, el); else boxes.current.delete(field.path); }}
                                checked={row.checked}
                                // Not `disabled`: the row must stay reachable by keyboard so its value can be chosen or typed.
                                aria-disabled={!canApply(row) || undefined}
                                aria-label={`Use ${label}`}
                                onCheckedChange={(v) => setRows((r) => toggle(r, field.path, v === true))}
                                onKeyDown={(e) => onRowKey(e, field)}
                                className={cn('mt-1', !canApply(row) && 'cursor-not-allowed opacity-50')}
                              />
                            </td>
                            <th scope="row" className="px-2 py-2 font-normal text-foreground/90"><span className="mt-1 block">{meta.label}</span></th>
                            <td className="px-2 py-1.5">
                              <Input
                                ref={(el) => { if (el) inputs.current.set(field.path, el); else inputs.current.delete(field.path); }}
                                value={row.value}
                                onChange={(e) => setRows((r) => edit(r, field.path, e.target.value))}
                                aria-label={label}
                                aria-invalid={over ? true : undefined}
                                placeholder={field.state === 'conflict' ? 'Choose below or type' : ''}
                                className={cn('h-8 text-[13px]', over && 'border-urgent focus-visible:ring-urgent')}
                              />
                              {field.candidates.length > 1 && (
                                <fieldset className="mt-1.5 space-y-1">
                                  <legend className="sr-only">Values printed for {label}</legend>
                                  {field.candidates.map((c, n) => (
                                    <label key={`${c.source.documentId}-${n}`} className="flex cursor-pointer items-baseline gap-2 text-[12.5px]">
                                      <input
                                        type="radio" name={`candidate-${field.path}`} className="translate-y-0.5 accent-[hsl(var(--primary))]"
                                        checked={row.chosen === n && !row.edited}
                                        onChange={() => setRows((r) => choose(r, field, n))}
                                      />
                                      <span className="min-w-0"><span className="font-mono">{c.value}</span> <span className="text-muted-foreground">{sourceLine(c, extraction.documents)}</span></span>
                                    </label>
                                  ))}
                                </fieldset>
                              )}
                              {note && <p className={cn('mt-1 text-[12.5px] leading-snug', over || field.state === 'conflict' ? 'text-urgent' : 'text-muted-foreground')}>{note}</p>}
                              {differsFromForm(row) && (
                                <p className="mt-1 text-[12.5px] leading-snug text-foreground/85">
                                  {row.checked ? 'Replaces ' : 'The form has '}<span className="font-mono">{row.onForm}</span>{row.checked ? ' on the form.' : '. Tick this row to replace it.'}
                                </p>
                              )}
                              {alreadyOnForm(row) && <p className="mt-1 text-[12.5px] leading-snug text-muted-foreground">Already on the form.</p>}
                              {row.heldBack && !row.checked && !differsFromForm(row) && (
                                <p className="mt-1 text-[12.5px] leading-snug text-foreground/85">
                                  Left unticked: the form has a different {/^commodities/.test(field.path) ? 'cargo line' : 'party'} here.
                                </p>
                              )}
                            </td>
                            <td className="px-2 py-2 text-[12.5px] text-muted-foreground max-md:hidden"><span className="mt-1 block">{shown ? sourceLine(shown, extraction.documents) : ''}</span></td>
                            <td className="py-2 pl-2 pr-5">
                              {/* A value that does not fit the form cannot be used as read, whatever the server's state. */}
                              <span className={cn('mt-0.5 inline-block whitespace-nowrap rounded-md px-1.5 py-px text-[11.5px] font-medium', over ? STATE_STYLES.check : STATE_STYLES[shownState])}>
                                {over ? 'Too long' : STATE_WORDS[shownState]}
                              </span>
                            </td>
                          </tr>
                        </Fragment>
                      );
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <aside aria-label="Source" className="flex min-h-0 flex-col overflow-hidden border-border/70 max-lg:border-t lg:border-l">
            <SourceViewer
              extractionId={extraction.id} candidate={activeCandidate} documents={extraction.documents}
              fieldLabel={activeField ? describeField(activeField.path).label : undefined}
            />
          </aside>
        </div>
      )}

      {extraction.missing.length > 0 && (
        <section aria-labelledby="still-to-enter" className="border-t border-border/70 px-5 py-4 sm:px-6">
          <h3 id="still-to-enter" className="text-[13.5px] font-semibold">Still to enter</h3>
          <ul className="mt-2 grid gap-x-8 gap-y-1.5 text-[13px] sm:grid-cols-2">
            {extraction.missing.map((m) => (
              <li key={m.element}>
                <span className="font-medium">{m.element}.</span>{' '}
                <span className="text-muted-foreground">{missingText(m.reason)}{m.reason === 'NOT_IN_DOCUMENTS' ? ` Usually on the ${m.usualSource}.` : ''}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-b-xl border-t border-border/70 bg-card px-5 py-3 sm:px-6">
        <p className="text-[12.5px] text-muted-foreground">
          {draft ? 'Applying changes this draft, which saves as you edit.' : 'Nothing is saved until you create the filing.'} Nothing is sent to CBP.
        </p>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" onClick={onLeave} disabled={busy}>{leaveLabel}</Button>
          <Button type="button" onClick={() => onApply(acceptedValues(rows), decisions(rows))} disabled={busy || tally.ticked === 0}>
            Apply {plural(tally.ticked, 'value')} to the ISF
          </Button>
        </div>
      </div>
    </div>
  );
}
