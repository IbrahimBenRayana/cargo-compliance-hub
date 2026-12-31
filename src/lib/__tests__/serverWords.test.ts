/** The server makes the audit pack in the words of the screen, from copies of these files. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { INBOND_EVENT_ACTION_MAP } from '@/data/inbondEnums';
import { formatDay } from '../calendarDay';
import { isfFieldLabel } from '../isfAmendment';
import * as server from '../../../server/src/services/history/words/parts';

const read = (path: string) => readFileSync(path, 'utf8').replace(/^import .*\n/gm, '');

it.each(['auditWords', 'historyWords'])('%s.ts is the same on the server', (name) => {
  expect(read(`server/src/services/history/words/${name}.ts`)).toBe(read(`src/lib/${name}.ts`));
});

it('the names around them are the same too', () => {
  const fields = [...readFileSync('src/lib/isfAmendment.ts', 'utf8').matchAll(/\{ key: '(\w+)', label:/g)].map((m) => m[1]);
  expect(Object.keys(server.ISF_LABELS).sort()).toEqual([...new Set(fields)].sort());
  for (const f of fields) expect(server.isfFieldLabel(f)).toBe(isfFieldLabel(f));
  expect(server.INBOND_EVENT_ACTION_MAP).toEqual(Object.fromEntries(Object.entries(INBOND_EVENT_ACTION_MAP).map(([k, v]) => [k, { label: v.label }])));
  expect(server.formatDay('2026-02-28T00:00:00Z')).toBe(formatDay('2026-02-28T00:00:00Z'));
});
