/**
 * FDA product code suggestions (FDA PGA spec task 11): the code around the
 * model, which is what keeps a suggestion from being silently wrong.
 */
import { describe, it, expect, vi } from 'vitest';
import { industriesFor, rankCandidates, terms } from '../retrieve.js';
import { intendedUseCodes, QUESTIONS, realEvidence, suggestProductCode, type Ask } from '../suggest.js';
import { onlyRepeatsCode, programOf, readAlertDescriptions, selectRows, splitOf } from '../goldenCli.js';
import { score, type Scored } from '../evalCli.js';

const POOL = [
  { code: '16A--04', description: 'Bass' },
  { code: '16A--99', description: 'Fish, N.E.C.' },
  { code: '16J--01', description: 'Shrimp & Prawns' },
  { code: '02D--02', description: 'Rice, Plain (White or Polished) Processed (Packaged)' },
  { code: '33L--09', description: 'Marshmallow' },
  { code: '33L--99', description: 'Candy, Soft, N.E.C.' },
];

/** A fake model: answers by which prompt it is given. */
function model(replies: { understand?: unknown; rank?: unknown; second?: unknown }): Ask & ReturnType<typeof vi.fn> {
  return vi.fn(async (_u: string, system: string) => {
    if (system.includes('Do not pick a code')) return replies.understand ?? { sufficiency: 'enough', searchWords: ['bass', 'fish', 'shrimp'] };
    if (system.includes('double-check')) return replies.second ?? { code: '' };
    return replies.rank ?? { abstain: true };
  }) as never;
}
const deps = (ask: Ask) => ({ userId: 'u1', ask, knownCodes: vi.fn(async () => POOL) });

describe('retrieval', () => {
  it('stems and drops packing words', () => {
    expect(terms('FROZEN SHRIMPS 20 CTNS, cherries')).toEqual(['frozen', 'shrimp', 'cherry']);
  });

  it('ranks by rare shared words and adds the class N.E.C. code', () => {
    const c = rankCandidates(POOL, ['frozen seabass bass']).map((x) => x.code);
    expect(c[0]).toBe('16A--04');
    expect(c).toContain('16A--99');
    expect(c).not.toContain('02D--02');
  });

  it('reaches codes under a class the model named, even with no shared word', () => {
    expect(rankCandidates(POOL, ['zzz'], { prefixes: ['33L'] }).map((x) => x.code)).toEqual(['33L--99', '33L--09']);
  });

  it("knows each program's industries, with or without processing", () => {
    expect(industriesFor('COS')).toEqual(['50', '53']);
    expect(industriesFor('FOO')).toContain('16');
    expect(industriesFor('FOO', 'NOPE')).toEqual([]);
  });
});

describe('suggestProductCode', () => {
  const input = { description: 'FROZEN SEABASS FILLETS 10KG', program: 'FOO' };

  it('asks a fixed question, never guesses, when the line names no product', async () => {
    const ask = model({ understand: { sufficiency: 'too_vague', questions: ['what_product', 'made_up'] } });
    const r = await suggestProductCode({ description: 'FOOD PRODUCTS', program: 'FOO' }, deps(ask));
    expect(r).toMatchObject({ status: 'needs_detail', chips: [], questions: [{ code: 'what_product', text: QUESTIONS.what_product }] });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('shows at most three listed codes, with words really in the line, high only when the blind pass agrees', async () => {
    const ask = model({
      rank: { picks: [{ code: '16A--04', evidence: ['seabass', 'invented words'] }, { code: '16A--99', evidence: ['FILLETS'] }, { code: '16J--01', evidence: [] }, { code: '02D--02', evidence: [] }] },
      second: { code: '16A--99' },
    });
    const r = await suggestProductCode(input, deps(ask));
    expect(r.status).toBe('suggested');
    expect(r.chips).toEqual([
      { code: '16A--04', description: 'Bass', evidence: ['SEABASS'], confidence: 'high' },
      { code: '16A--99', description: 'Fish, N.E.C.', evidence: ['FILLETS'], confidence: 'check' },
      { code: '16J--01', description: 'Shrimp & Prawns', evidence: [], confidence: 'check' },
    ]);
    expect(r.candidates).toContain('16A--04');
  });

  it('marks the first chip Check when the blind pass picks another class', async () => {
    const ask = model({ rank: { picks: [{ code: '16A--04', evidence: ['SEABASS'] }] }, second: { code: '16J--01' } });
    expect((await suggestProductCode(input, deps(ask))).chips[0].confidence).toBe('check');
  });

  it('drops a code the model made up or took from outside the candidates', async () => {
    const ask = model({ rank: { picks: [{ code: '16A--77', evidence: ['SEABASS'] }, { code: '53A--01', evidence: [] }] } });
    expect(await suggestProductCode(input, deps(ask))).toMatchObject({ status: 'no_match', chips: [] });
  });

  it('never offers a code outside the industries the program allows', async () => {
    const ask = model({ rank: { picks: [{ code: '16A--04', evidence: ['SEABASS'] }] } });
    const d = deps(ask);
    const r = await suggestProductCode({ description: 'SEABASS LIPSTICK', program: 'COS' }, d);
    expect(d.knownCodes).toHaveBeenCalledWith(['50', '53']);
    expect(r.chips).toEqual([]);
  });

  it('passes on the abstention and its question', async () => {
    const ask = model({ rank: { abstain: true, questions: ['state'] } });
    expect(await suggestProductCode(input, deps(ask))).toMatchObject({ status: 'needs_detail', questions: [{ code: 'state' }] });
  });

  it('suggests an intended use only from the allowed list and only when the line says so', async () => {
    const research = { description: 'SEABASS SAMPLES FOR RESEARCH USE', program: 'FOO' };
    const ok = model({ rank: { picks: [{ code: '16A--04', evidence: ['SEABASS'] }], intendedUse: { code: '260.000', evidence: ['for research use'] } } });
    expect((await suggestProductCode(research, deps(ok))).intendedUse).toMatchObject({ code: '260.000', evidence: ['FOR RESEARCH USE'] });
    const unsaid = model({ rank: { picks: [{ code: '16A--04', evidence: ['SEABASS'] }], intendedUse: { code: '260.000', evidence: ['for human food'] } } });
    expect((await suggestProductCode(research, deps(unsaid))).intendedUse).toBeNull();
    const unknown = model({ rank: { picks: [{ code: '16A--04', evidence: ['SEABASS'] }], intendedUse: { code: '999.999', evidence: ['RESEARCH'] } } });
    expect((await suggestProductCode(research, deps(unknown))).intendedUse).toBeNull();
  });

  it('survives a model that answers nonsense', async () => {
    const ask = vi.fn(async () => 'not json') as never;
    expect((await suggestProductCode(input, deps(ask))).chips).toEqual([]);
  });
});

describe('helpers', () => {
  it('keeps only evidence present in the line, in the user\'s casing', () => {
    expect(realEvidence('Frozen  Basmati RICE', ['basmati rice', 'jasmine', 'x'])).toEqual(['Basmati RICE']);
  });

  it('lists the intended use codes SG allows', () => {
    expect(intendedUseCodes('FOO', 'NSF').map((c) => c.code)).toContain('260.000');
    expect(intendedUseCodes('NOPE')).toEqual([]);
  });
});

describe('golden set builder', () => {
  const PAGE = `<h1>Import Alert 99-08</h1><p>Published Date: 12/14/2026</p>
<div>02\u00a0D\u00a0-\u00a0-\u00a002  Rice, Plain (White or Polished) Processed (Packaged)</div>
<p>Date Published: 08/31/2022</p><p>Desc: Basmati Rice</p><p>Problems: X</p>
<div>02 D - - 02  Rice, Plain</div><p>Desc: Rice, Plain</p>
<div>16 A - - 04  Bass</div><p>Problems: Y</p><p>Desc: orphan</p>`;

  it('pairs each Desc with the code above it, and nothing else', () => {
    const r = readAlertDescriptions(PAGE);
    expect(r).toMatchObject({ alert: '99-08', published: '2026-12-14' });
    expect(r.rows.map((x) => [x.code, x.description])).toEqual([['02D--02', 'Basmati Rice'], ['02D--02', 'Rice, Plain'], ['16A--04', 'orphan']]);
  });

  it('drops descriptions that only repeat FDA wording', () => {
    expect(onlyRepeatsCode('Rice, Plain', 'Rice, Plain (White or Polished)')).toBe(true);
    expect(onlyRepeatsCode('Basmati Rice', 'Rice, Plain')).toBe(false);
  });

  it('assigns programs and a stable split', () => {
    expect(programOf('53A--01')).toBe('COS');
    expect(programOf('16A--04')).toBe('FOO');
    expect(splitOf('abc')).toBe(splitOf('abc'));
  });

  it('takes one row per code before a second', () => {
    const rows = ['a', 'b', 'c'].map((d) => ({ description: d, code: '16A--04', program: 'FOO', source: 's' }))
      .concat([{ description: 'd', code: '16A--05', program: 'FOO', source: 's' }]);
    const picked = selectRows(rows, { FOO: 2 });
    expect(picked.map((r) => r.code).sort()).toEqual(['16A--04', '16A--05']);
  });
});

describe('scoring', () => {
  const row = (code: string, chips: string[], conf: 'high' | 'check' = 'high'): Scored => ({
    row: { id: code, split: 'dev', description: '', code, program: 'FOO', source: '' },
    ms: 1,
    r: { status: chips.length ? 'suggested' : 'needs_detail', chips: chips.map((c) => ({ code: c, description: '', evidence: [], confidence: conf })), questions: [], intendedUse: null, model: '', verifyModel: '', version: '', candidates: [code] },
  });

  it('scores precision on shown lines only, at industry plus class', () => {
    const s = score([row('16A--04', ['16A--99']), row('16A--04', ['16J--01', '16A--04']), row('16A--04', ['53A--01']), row('16A--04', [])], []);
    expect(s).toMatchObject({ coverage: '75.0%', firstChipIndustryClassPrecision: '33.3%', exactWithinChips: '33.3%', misleadingRows: 1, industryViolations: 1 });
    expect(s.gate.noIndustryViolations).toBe(false);
  });

  it('counts a code a reviewing broker also accepted as right', () => {
    const x = row('28C--08', ['28B--08']);
    expect(score([x], []).firstChipIndustryClassPrecision).toBe('0.0%');
    x.row.alsoAccept = ['28B--08'];
    expect(score([x], [])).toMatchObject({ firstChipIndustryClassPrecision: '100.0%', exactWithinChips: '100.0%', adjudicatedRows: 1 });
  });
});
