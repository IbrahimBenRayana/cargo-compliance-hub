/**
 * Under the estimate on an entry's Review step: a check for chapter 99
 * numbers the entry may be missing, then what the app cannot send for these
 * goods. The check runs only when asked, and every number is added by the filer.
 */
import { useRef } from 'react';
import type { ABIDocumentDraft, DutyCalcItemResult, DutyEstimateResult } from '@/api/client';
import { AutoPartsQuestion } from '@/components/duty-calc/AutoPartsQuestion';
import { AlertCircle, Loader2, Plus, Search } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useDutyEstimate } from '@/hooks/useAbiDocument';
import { formatHtsCode } from '@/lib/htsFormat';
import { useCurrentUser } from '@/hooks/useAuth';
import { AgencyGoodsNotice, MetalCountriesNotice } from './CannotSendNotice';
import { linesOf } from './fda/lineData';
import { addNumber, compareLine, cottonFee, dotted, list, metalContentUnknown, type FailReason, type FoundNumber, type RateLine } from './tariffCheck';
import { useTariffCheck } from './useTariffCheck';

const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** Why nothing at all came back. */
const FAILED_ALL: Partial<Record<FailReason, string>> = {
  unreachable: 'The rate lookup did not answer. Nothing was checked. Try again.',
  busy: 'Too many checks in one minute. Nothing was checked. Wait a minute, then try again.',
  plan: 'The tariff check is not part of your plan. Nothing was checked.',
};
const FAILED_LINE: Record<FailReason, string> = {
  unreachable: 'Not checked. The rate lookup did not answer.',
  busy: 'Not checked. Too many checks in one minute.',
  plan: 'Not checked. The tariff check is not part of your plan.',
  refused: 'Not checked. The rate lookup did not accept this line.',
  unreadable: 'Not checked. The rate lookup gave an answer we could not read.',
  hts: 'Not checked. The rate lookup does not know this HTS number.',
  spi: 'Not checked. The rate lookup did not accept the trade program claim on this line.',
  quantity: 'Not checked. The rate lookup did not accept the quantity on this line.',
};

function effect(f: FoundNumber, currency: string): string {
  const rate = f.rate !== undefined ? `${f.rate}%` : f.exemption ? '0%' : null;
  // Another currency's amount would not match the entry's dollar estimate.
  const amount = f.duty === 0 ? 'no added duty' : currency === 'USD' ? `${usd(f.duty)} duty` : null;
  const facts = [rate, amount, f.csms && `CSMS ${f.csms}`].filter(Boolean).join(', ');
  return f.exemption ? `${facts}. An exemption number, reported on the line at 0%.` : facts;
}

function LineResult({ line, answer, estimate, onAdd }: {
  line: RateLine;
  answer: DutyCalcItemResult;
  estimate: DutyEstimateResult | undefined;
  onAdd: (number: string) => void;
}) {
  const { missing, notReturned } = compareLine(line.numbers, answer);
  const matched = line.numbers.filter((n) => !notReturned.includes(n));
  const cotton = cottonFee(answer);
  return (
    <div className="mt-2 space-y-2 text-[13px]">
      {missing.length > 0 ? (
        <div>
          <p>{missing.length === 1 ? 'This number may be missing:' : 'These numbers may be missing:'}</p>
          <ul className="mt-1 divide-y divide-border/60 rounded-md border">
            {missing.map((f) => (
              <li key={f.number} className="flex items-start justify-between gap-3 px-3 py-2">
                <div className="min-w-0">
                  <p className="flex flex-wrap gap-x-2">
                    <span className="font-mono font-medium">{dotted(f.number)}</span>
                    <span>{f.name}</span>
                  </p>
                  <p className="text-xs tabular-nums text-muted-foreground">{effect(f, line.currency)}</p>
                </div>
                <Button type="button" variant="outline" size="sm" className="shrink-0" aria-label={`Add ${dotted(f.number)} to line ${line.index + 1}`} onClick={() => onAdd(f.number)}>
                  <Plus aria-hidden />Add
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p>The check found no missing numbers on this line.</p>
      )}
      {matched.length > 0 && (
        <p className="text-xs text-muted-foreground">On the line, and the check returned {matched.length === 1 ? 'it' : 'them'} too: {list(matched.map(dotted))}.</p>
      )}
      {notReturned.length > 0 && (
        <p>
          Check this: {list(notReturned.map(dotted))} {notReturned.length === 1 ? 'is' : 'are'} on the line, but the check did not return {notReturned.length === 1 ? 'it' : 'them'}. The number can still be right.
        </p>
      )}
      {metalContentUnknown(line, answer) && (
        <p>
          This HTS number can be a steel, aluminum or copper article, and the line does not say how much metal is in it. The check can be wrong about Section 232 here. You can enter the metal content in the duty calculator.
        </p>
      )}
      {cotton > 0 && (
        <p className="flex items-start gap-2 rounded-md bg-soon-tint px-3 py-2">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-soon" aria-hidden />
          <span>
            CBP charges a cotton fee on these goods{line.currency === 'USD' ? `, about ${usd(cotton)}` : ''}. The estimate leaves it out, and MyCargoLens does not support entries with cotton fee goods yet.
          </span>
        </p>
      )}
      {missing.length === 0 && notReturned.length === 0 && <Agreement line={line} answer={answer} estimate={estimate} />}
    </div>
  );
}

/** Two engines, one line: says so when they agree, and when they do not. */
function Agreement({ line, answer, estimate }: { line: RateLine; answer: DutyCalcItemResult; estimate: DutyEstimateResult | undefined }) {
  if (line.currency !== 'USD' || estimate?.estimable !== true) return null;
  const priced = estimate.lines.find((l) => l.lineNumber === line.index + 1);
  // The estimate prices the last save; skip it until it is about this line as it is now.
  const wanted = [...line.numbers, line.hts].sort().join();
  if (!priced || [...priced.htsNumbers].sort().join() !== wanted || priced.valueDollars !== Math.round(line.goods.totalValue)) return null;
  const checked = (answer.duty || 0) + (answer.subheadingDuties || 0);
  const ours = priced.dutyCents / 100;
  // The estimate prices whole dollars, so cents can differ.
  return Math.abs(ours - checked) <= 1 ? (
    <p className="text-xs text-muted-foreground">The entry&apos;s estimate and the check agree on this line: {usd(ours)} duty.</p>
  ) : (
    <p>The entry&apos;s estimate has {usd(ours)} duty on this line and the check has {usd(checked)}. Look at this line again before you send.</p>
  );
}

export function EntryTariffReview({ docId, value, onChange }: {
  docId?: string;
  value: ABIDocumentDraft;
  onChange: (patch: ABIDocumentDraft) => void;
}) {
  const check = useTariffCheck(value);
  const fdaOn = useCurrentUser().data?.features?.fdaPga === true;
  const fdaAnswered = fdaOn ? new Set(linesOf(value).filter((l) => l.item.pga?.some((d) => d.agency === 'FDA')).map((l) => l.line)) : undefined;
  const estimate = useDutyEstimate(docId).data;
  const headings = useRef(new Map<number, HTMLElement | null>());
  const { lines, outcomes, ask, pending } = check;

  const failures = outcomes ? [...outcomes.values()] : [];
  const reasons = new Set(failures.map((o) => (o.state === 'failed' ? o.reason : null)));
  const allFailed = failures.length > 0 && reasons.size === 1 ? FAILED_ALL[[...reasons][0]!] : undefined;

  // Counts what is on screen: lines still waiting for the auto parts answer are left out.
  const shown = lines.flatMap((l) => {
    const o = outcomes?.get(l.index);
    return o?.state === 'answered' && !ask.includes(l.index) ? [compareLine(l.numbers, o.answer).missing.length] : [];
  });
  const count = shown.reduce((sum, n) => sum + n, 0);
  const summary = shown.length > 0 && `Checked ${shown.length} of ${lines.length} ${lines.length === 1 ? 'line' : 'lines'}: ${
    count === 0 ? 'found no missing numbers' : count === 1 ? '1 number may be missing' : `${count} numbers may be missing`}.`;

  const add = (line: RateLine, number: string) => {
    onChange(addNumber(value, line.index, number));
    // The button is gone once the number is on the line; keep the keyboard here.
    headings.current.get(line.index)?.focus();
  };

  return (
    <>
      <Card>
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 basis-64">
              <h4 className="text-sm font-semibold">Additional tariffs</h4>
              <p className="mt-0.5 text-[13px] text-muted-foreground">
                Look up the Section 301, Section 232 and other added tariffs for each line, and compare them with the numbers on this entry. Nothing is sent to CBP.
              </p>
            </div>
            <Button type="button" variant="outline" size="sm" disabled={pending || lines.length === 0} onClick={() => void check.start()}>
              {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Search aria-hidden />}
              {pending ? 'Checking' : 'Check additional tariffs'}
            </Button>
          </div>

          <div aria-live="polite" className="space-y-3 empty:hidden">
            {check.stale && !pending && <p className="text-[13px]">The lines changed since the last check. Check them again.</p>}
            {allFailed && !pending && (
              <p role="alert" className="flex items-start gap-2 text-[13px] text-urgent">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{allFailed}
              </p>
            )}
            {summary && !pending && <p className="text-[13px] font-medium">{summary}</p>}
          </div>

          {ask.length > 0 && (
            <AutoPartsQuestion
              key={ask.join()} result={check.result} lines={ask} busy={pending} onAnswer={check.answerAutoParts}
              title="One question before these results" submitLabel="Show the results"
            />
          )}

          {outcomes && !(allFailed && failures.length === lines.length) && (
            <>
              <ol className="divide-y divide-border/60 border-t border-border/70">
                {lines.map((line) => {
                  const outcome = outcomes.get(line.index);
                  return (
                    <li key={line.index} aria-label={`Line ${line.index + 1}`} className="py-3 last:pb-0">
                      <p
                        ref={(el) => { headings.current.set(line.index, el); }} tabIndex={-1}
                        className="flex flex-wrap items-baseline gap-x-2 rounded-sm text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="text-muted-foreground">Line {line.index + 1}</span>
                        <span className="font-mono font-medium">{formatHtsCode(line.hts)}</span>
                        <span className="min-w-0 text-muted-foreground">{[line.description, line.origin && `origin ${line.origin}`].filter(Boolean).join(', ')}</span>
                      </p>
                      {line.needs.length > 0 ? (
                        <p className="mt-1 text-[13px]">Not checked. This line needs {list(line.needs)}.</p>
                      ) : ask.includes(line.index) ? (
                        <p className="mt-1 text-[13px]">Answer the question above to see this line.</p>
                      ) : outcome?.state === 'answered' ? (
                        <LineResult line={line} answer={outcome.answer} estimate={estimate} onAdd={(n) => add(line, n)} />
                      ) : outcome?.state === 'failed' ? (
                        <p className="mt-1 text-[13px]">{FAILED_LINE[outcome.reason]}</p>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
              <p className="text-xs text-muted-foreground">This is a check to help you. It can miss numbers. You decide what goes on the entry.</p>
            </>
          )}
        </CardContent>
      </Card>

      <MetalCountriesNotice lines={lines} outcomes={outcomes} />
      <AgencyGoodsNotice lines={lines} outcomes={outcomes} fdaAnswered={fdaAnswered} />
    </>
  );
}
