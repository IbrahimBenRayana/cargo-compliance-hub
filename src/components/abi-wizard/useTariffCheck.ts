/** Runs the tariff check for one entry and drops its results as soon as a line changes. */
import { useMemo, useRef, useState } from 'react';
import { dutyCalculationApi, type ABIDocumentDraft, type DutyCalcItemResult } from '@/api/client';
import { linesToAsk } from '@/components/duty-calc/AutoPartsQuestion';
import { rateKey, rateLines, runCheck, type Outcome } from './tariffCheck';

interface Check {
  /** The lines these results are about; other lines make them stale. */
  key: string;
  outcomes: Map<number, Outcome>;
  /** The filer's answers to the auto parts question. */
  autoParts: Set<number>;
  notAutoParts: Set<number>;
}

export function useTariffCheck(draft: ABIDocumentDraft) {
  const lines = useMemo(() => rateLines(draft), [draft]);
  const key = useMemo(() => rateKey(lines), [lines]);
  const [check, setCheck] = useState<Check | null>(null);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const latest = useRef(0);

  const current = check?.key === key ? check : null;

  const run = async (which: typeof lines, notAutoParts: Set<number>, autoParts: Set<number>, keep: Map<number, Outcome>) => {
    const id = ++latest.current;
    setPendingKey(key);
    const found = await runCheck(which, notAutoParts, (body) => dutyCalculationApi.calculate(body));
    if (id !== latest.current) return;
    setCheck({ key, outcomes: new Map([...keep, ...found]), autoParts, notAutoParts });
    setPendingKey(null);
  };

  /** Results by line position, in the shape the auto parts question reads. */
  const result = {
    items: lines.map((l) => {
      const o = current?.outcomes.get(l.index);
      return o?.state === 'answered' ? o.answer : ({} as DutyCalcItemResult);
    }),
  };

  return {
    lines,
    result,
    outcomes: current?.outcomes ?? null,
    ask: current ? linesToAsk(result, current.autoParts) : [],
    stale: check !== null && !current,
    pending: pendingKey === key,
    start: () => run(lines, current?.notAutoParts ?? new Set(), current?.autoParts ?? new Set(), new Map()),
    answerAutoParts: (answers: Record<number, boolean>) => {
      if (!current) return;
      const said = Object.keys(answers).map(Number);
      const autoParts = new Set([...current.autoParts, ...said.filter((i) => answers[i])]);
      const no = said.filter((i) => !answers[i]);
      if (no.length === 0) {
        setCheck({ ...current, autoParts });
        return;
      }
      void run(lines.filter((l) => no.includes(l.index)), new Set([...current.notAutoParts, ...no]), autoParts, current.outcomes);
    },
  };
}
