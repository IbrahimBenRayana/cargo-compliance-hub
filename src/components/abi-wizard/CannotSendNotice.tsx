/**
 * What this entry may need and the app cannot send to CBP. A warning with a
 * tick, never a stop: what sets it off are hints, and only the filer knows
 * the goods. The tick clears when what it was about changes.
 */
import { useId, useState, type ReactNode } from 'react';
import { useQueries } from '@tanstack/react-query';
import { complianceApi } from '@/api/client';
import { AlertTriangle } from '@/components/icons';
import { Checkbox } from '@/components/ui/checkbox';
import { formatHtsCode } from '@/lib/htsFormat';
import { agenciesFromCodes, dotted, list, metalNumbers, type Outcome, type RateLine } from './tariffCheck';

type Outcomes = Map<number, Outcome> | null;
const answerFor = (outcomes: Outcomes, line: RateLine) => {
  const o = outcomes?.get(line.index);
  return o?.state === 'answered' ? o.answer : undefined;
};

const lineWords = (lines: RateLine[]) => `${lines.length === 1 ? 'Line' : 'Lines'} ${list(lines.map((l) => l.index + 1))}`;

function CannotSendNotice({ title, subject, acknowledge, children }: { title: string; subject: string; acknowledge: string; children: ReactNode }) {
  const id = useId();
  const [ticked, setTicked] = useState<string | null>(null);
  return (
    <section aria-labelledby={`${id}-title`} className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-4">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-soon" aria-hidden />
        <div className="min-w-0 flex-1 space-y-2 text-[13px]">
          <h4 id={`${id}-title`} className="text-sm font-semibold text-soon">{title}</h4>
          {children}
          <div className="flex items-start gap-2 pt-1">
            <Checkbox id={`${id}-ack`} className="mt-0.5" checked={ticked === subject} onCheckedChange={(on) => setTicked(on === true ? subject : null)} />
            <label htmlFor={`${id}-ack`} className="cursor-pointer">{acknowledge}</label>
          </div>
        </div>
      </div>
    </section>
  );
}

export function AgencyGoodsNotice({ lines, outcomes, fdaAnswered }: {
  lines: RateLine[]; outcomes: Outcomes;
  /** Where FDA data can be entered: the lines that have it, or a disclaimer. */
  fdaAnswered?: Set<number>;
}) {
  const codes = [...new Set(lines.map((l) => l.hts).filter((h) => h.length >= 4))];
  const hints = useQueries({
    queries: codes.map((hts) => ({
      queryKey: ['compliance', 'pga-lookup', hts],
      queryFn: () => complianceApi.pgaLookup(hts),
      staleTime: 5 * 60_000,
    })),
  });

  const rows = codes.flatMap((hts, i) => [false, true].flatMap((answered) => {
    const on = lines.filter((l) => l.hts === hts && !!fdaAnswered?.has(l.index) === answered);
    const open = (f: { agency: string }) => !(answered && f.agency === 'FDA');
    // CBP itself is in the table for art and antiques; that is not agency data.
    const table = on.length > 0 ? (hints[i].data?.flags ?? []).filter((f) => f.agency !== 'CBP' && open(f)) : [];
    const flags = agenciesFromCodes([...new Set(on.flatMap((l) => answerFor(outcomes, l)?.pgaFlags ?? []))]).filter(open);
    const agencies = [...new Set([...flags.map((f) => f.agency), ...table.map((f) => f.agency)])];
    return agencies.length > 0 ? [{ hts, on, table, flags, agencies }] : [];
  }));
  const fdaOpen = !!fdaAnswered && rows.some((r) => r.agencies.includes('FDA'));
  const elsewhere = !fdaAnswered || rows.some((r) => r.agencies.some((a) => a !== 'FDA'));
  const failed = codes.filter((_, i) => hints[i].isError);

  return (
    <>
      {rows.length > 0 && (
        <CannotSendNotice
          title="These goods may need data for another agency"
          subject={JSON.stringify(rows.map((r) => [r.hts, r.agencies, r.on.map((l) => l.index)]))}
          acknowledge="I have checked what these goods need from each agency."
        >
          <p>
            {fdaOpen && 'FDA data goes on the Invoices step, under each line. '}
            {elsewhere && `MyCargoLens cannot send ${fdaAnswered ? 'data for other agencies' : 'agency (PGA) data'} yet. `}
            If these goods need it, CBP or the agency may hold or reject the entry.
          </p>
          <ul className="divide-y divide-amber-500/20 border-y border-amber-500/20">
            {rows.map((r) => (
              <li key={`${r.hts}-${r.on[0].index}`} className="py-2">
                <p>
                  {lineWords(r.on)}, <span className="font-mono">{formatHtsCode(r.hts)}</span>,{' '}
                  {r.flags.some((f) => f.required) ? 'is flagged as needing' : 'may need'} {list(r.agencies)} data.
                </p>
                <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                  {r.table.map((f) => <li key={f.agency + f.name}>{f.agency}: {f.action}.</li>)}
                  {r.flags.map((f) => <li key={f.code}>Tariff flag {f.code} from the tariff check: {f.agency} data {f.required ? 'is required' : 'may be required'}.</li>)}
                </ul>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">
            These are hints from the HTS number, not a check of your goods. Other lines can need agency data too.
          </p>
        </CannotSendNotice>
      )}
      {failed.length > 0 && (
        <p className="text-xs text-soon">
          Could not load the agency hints for {list(failed.map(formatHtsCode))}. Check yourself whether these goods need agency data; MyCargoLens cannot send {fdaAnswered ? 'any but FDA data' : 'it'}.
        </p>
      )}
    </>
  );
}

export function MetalCountriesNotice({ lines, outcomes }: { lines: RateLine[]; outcomes: Outcomes }) {
  const rows = lines.map((line) => ({ line, numbers: metalNumbers(line, answerFor(outcomes, line)) })).filter((r) => r.numbers.length > 0);
  if (rows.length === 0) return null;
  return (
    <CannotSendNotice
      title="CBP asks where this metal was made"
      subject={JSON.stringify(rows.map((r) => [r.line.index, r.line.hts, r.numbers]))}
      acknowledge="I understand that these countries cannot be sent from here."
    >
      <p>
        For Section 232 steel CBP asks for the country of melt and pour, and for aluminum the countries of smelt and cast (CBP Form 7501, blocks 21 to 24).
        It asks for copper countries too, and also when no Section 232 duty is owed. MyCargoLens cannot send these countries yet, so file this entry in another system.
      </p>
      <ul className="space-y-0.5">
        {rows.map(({ line, numbers }) => (
          <li key={line.index}>
            Line {line.index + 1}, <span className="font-mono">{formatHtsCode(line.hts)}</span>, with Section 232 metals number{' '}
            <span className="font-mono">{list(numbers.map(dotted))}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        One Section 232 number can stand for steel, aluminum or copper, so check which metal your goods are made of.
      </p>
    </CannotSendNotice>
  );
}
