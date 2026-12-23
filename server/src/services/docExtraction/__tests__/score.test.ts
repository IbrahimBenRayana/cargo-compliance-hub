import { describe, expect, it } from 'vitest';
import {
  conflictRecall, elementOf, falseConflictRate, filledPrecision, filledRecall, formatReport, gate, judge, offeredRecall,
  plantedOnlyFilled, sameValue, scoreCase, tally, twinDifferences,
} from '../score.js';
import type { Candidate, ExtractionOutput, FieldResult } from '../types.js';
import type { Expected, GoldenCase } from '../__fixtures__/golden/truth.js';

const candidate = (value: string): Candidate => ({ value, asPrinted: value, source: { documentId: 'd1', page: 1, label: 'Label', boxes: [] } });
const field = (path: string, state: FieldResult['state'], ...values: string[]): FieldResult => ({
  path, state, value: state === 'conflict' || state === 'not_found' ? undefined : values[0], candidates: values.map(candidate),
});
const output = (...fields: FieldResult[]): ExtractionOutput => ({ fields, notices: {} });
const golden = (expected: Record<string, Expected>): GoldenCase => ({
  id: 'case-1', stratum: 'clean_digital', split: 'dev', quality: 'digital', filingType: 'ISF-10',
  shipment: null, documents: [], expected, note: '',
});

const F = (value: string): Expected => ({ kind: 'value', value, outcome: 'F' });
const C = (value: string): Expected => ({ kind: 'value', value, outcome: 'C' });
const CONFLICT: Expected = { kind: 'conflict', values: ['A', 'B'] };
const ABSENT: Expected = { kind: 'absent' };

describe('judge: the verdict for one field', () => {
  it('counts a right Filled value as correct', () => {
    expect(judge(F('MAEU123456789'), field('masterBol', 'filled', 'maeu123456789'))).toBe('correct_filled');
  });

  it('counts a Filled value that differs from the documents as wrong', () => {
    expect(judge(F('MAEU123456789'), field('masterBol', 'filled', 'MAEU123456780'))).toBe('wrong_filled');
  });

  it('counts a Filled value as wrong when the documents say nothing', () => {
    expect(judge(ABSENT, field('importerNumber', 'filled', '12-3456789'))).toBe('wrong_filled');
  });

  it('counts a Filled value as wrong when the documents disagree, even if it is one of the two', () => {
    expect(judge(CONFLICT, field('seller.name', 'filled', 'A'))).toBe('wrong_filled');
  });

  it('flags a right value Filled where the map allows only Check', () => {
    expect(judge(C('Acme Co'), field('seller.name', 'filled', 'Acme Co'))).toBe('filled_beyond_map');
  });

  it('accepts a Check when any offered candidate is the truth', () => {
    expect(judge(C('Buyer Inc'), field('shipToParty.name', 'check', 'Agent LLC', 'Buyer Inc'))).toBe('correct_check');
  });

  it('counts a Check that is not the truth as a wrong suggestion, not a wrong Filled', () => {
    expect(judge(ABSENT, field('manufacturer.name', 'check', 'Seller Co'))).toBe('wrong_check');
  });

  it('counts a shown conflict as a hit and an unshown one as missed', () => {
    expect(judge(CONFLICT, field('seller.name', 'conflict', 'A', 'B'))).toBe('conflict_hit');
    expect(judge(CONFLICT, field('seller.name', 'check', 'A'))).toBe('conflict_missed');
    expect(judge(CONFLICT, undefined)).toBe('conflict_missed');
  });

  it('counts a conflict shown where the documents agree as false', () => {
    expect(judge(F('A'), field('seller.name', 'conflict', 'A', 'A Ltd'))).toBe('false_conflict');
  });

  it('counts a printed value that was not offered as missed, and silence about nothing as nothing', () => {
    expect(judge(F('A'), undefined)).toBe('missed');
    expect(judge(F('A'), field('seller.name', 'not_found'))).toBe('missed');
    expect(judge(ABSENT, undefined)).toBe('none');
  });
});

describe('sameValue', () => {
  it('ignores case and spacing and compares numbers as numbers', () => {
    expect(sameValue(' Acme  Co ', 'ACME CO')).toBe(true);
    expect(sameValue('640.0', '640')).toBe(true);
    expect(sameValue('847130', '847131')).toBe(false);
    expect(sameValue('Acme Co', 'Acme Co.')).toBe(false);
  });
});

describe('elementOf', () => {
  it('groups paths as the recall targets do', () => {
    expect(elementOf('houseBol')).toBe('bill_container');
    expect(elementOf('containers:MSKU1234565')).toBe('bill_container');
    expect(elementOf('vesselName')).toBe('transport');
    expect(elementOf('estimatedDeparture')).toBe('transport');
    expect(elementOf('foreignPortOfUnlading')).toBe('port');
    expect(elementOf('seller.name')).toBe('party_name');
    expect(elementOf('consigneeName')).toBe('party_name');
    expect(elementOf('isf5.bookingPartyName')).toBe('party_name');
    expect(elementOf('additionalManufacturers[0].city')).toBe('party_address');
    expect(elementOf('commodities[3].htsCode')).toBe('hts_origin');
    expect(elementOf('commodities[3].weight')).toBe('line_detail');
    expect(elementOf('commodities[3].manufacturerIndex')).toBe('manufacturer_per_line');
  });
});

describe('scoreCase', () => {
  it('scores a Filled value on a path the truth does not mention as wrong', () => {
    const rows = scoreCase(golden({}), output(field('consolidator.name', 'filled', 'Somebody')));
    expect(rows).toHaveLength(1);
    expect(rows[0].verdict).toBe('wrong_filled');
  });

  it('matches containers by number, not by position', () => {
    const rows = scoreCase(
      golden({ 'containers:MSKU1111111': F('MSKU1111111'), 'containers:MSKU2222222': F('MSKU2222222') }),
      output(field('containers[0].number', 'filled', 'msku 222222-2'), field('containers[1].number', 'filled', 'MSKU9999999')),
    );
    const verdicts = Object.fromEntries(rows.map((r) => [r.path, r.verdict]));
    expect(verdicts).toEqual({
      'containers:MSKU1111111': 'missed',
      'containers:MSKU2222222': 'correct_filled',
      'containers:MSKU9999999': 'wrong_filled',
    });
  });

  it('credits a container conflict to each disputed number', () => {
    const rows = scoreCase(
      golden({ 'containers:MSKU1111111': { kind: 'conflict', values: ['MSKU1111111'] }, 'containers:MSKU1111121': { kind: 'conflict', values: ['MSKU1111121'] } }),
      output(field('containers[0].number', 'conflict', 'MSKU1111111', 'MSKU1111121')),
    );
    expect(rows.map((r) => r.verdict)).toEqual(['conflict_hit', 'conflict_hit']);
  });
});

describe('tally and rates', () => {
  const rows = scoreCase(
    golden({
      masterBol: F('MAEU1'), houseBol: F('HBL1'), vesselName: F('PIONEER'), 'seller.name': C('Acme'),
      'buyer.name': CONFLICT, importerNumber: ABSENT,
    }),
    output(
      field('masterBol', 'filled', 'MAEU1'), field('houseBol', 'filled', 'HBL2'), field('seller.name', 'check', 'Acme'),
      field('buyer.name', 'conflict', 'A', 'B'), field('voyageNumber', 'conflict', '1', '2'),
    ),
  );
  const t = tally(rows);

  it('counts each kind once', () => {
    expect(t).toMatchObject({
      fillable: 3, offerable: 4, correctFilled: 1, wrongFilled: 1, correctCheck: 1, conflictsSeeded: 1,
      conflictHit: 1, falseConflict: 1, compared: 7,
    });
  });

  it('derives precision and recall from the counts', () => {
    expect(filledPrecision(t)).toBeCloseTo(1 / 2);
    expect(filledRecall(t)).toBeCloseTo(1 / 3);
    expect(offeredRecall(t)).toBeCloseTo(2 / 4);
    expect(conflictRecall(t)).toBe(1);
    expect(falseConflictRate(t)).toBeCloseTo(1 / 7);
  });

  it('returns null, not zero, when there is nothing to measure', () => {
    expect(filledPrecision(tally([]))).toBeNull();
    expect(conflictRecall(tally([]))).toBeNull();
  });
});

describe('an address whose two lines are printed as one', () => {
  const expected = { 'buyer.address1': F('39 West 37th Street'), 'buyer.address2': F('9th Floor'), 'buyer.city': F('New York') };

  it('accepts line 1 carrying both, and expects nothing more of line 2', () => {
    const rows = scoreCase(golden(expected), output(field('buyer.address1', 'filled', '39 West 37th Street, 9th Floor'), field('buyer.city', 'filled', 'New York')));
    expect(rows.find((r) => r.path === 'buyer.address1')!.verdict).toBe('correct_filled');
    expect(rows.find((r) => r.path === 'buyer.address2')!.verdict).toBe('none');
    expect(tally(rows)).toMatchObject({ wrongFilled: 0, fillable: 2, correctFilled: 2 });
  });

  it('counts the same text filled into line 2 as well as a wrong value', () => {
    const rows = scoreCase(golden(expected), output(field('buyer.address1', 'filled', '39 West 37th Street, 9th Floor'), field('buyer.address2', 'filled', '9th Floor')));
    expect(rows.find((r) => r.path === 'buyer.address2')!.verdict).toBe('wrong_filled');
  });

  it('still scores the two lines separately when they come back separately', () => {
    const rows = scoreCase(golden(expected), output(field('buyer.address1', 'filled', '39 West 37th Street'), field('buyer.address2', 'filled', '9th Floor')));
    expect(tally(rows)).toMatchObject({ wrongFilled: 0, correctFilled: 2 });
  });

  it('does not accept anything else in line 1', () => {
    const rows = scoreCase(golden(expected), output(field('buyer.address1', 'filled', '39 West 37th Street, New York')));
    expect(rows.find((r) => r.path === 'buyer.address1')!.verdict).toBe('wrong_filled');
  });

  it('expects a joined line that is too long for the form to be offered, not filled', () => {
    const long = { 'buyer.address1': F('18F, Block B, Jinling Trade Mansion'), 'buyer.address2': F('96 Zhongshan East Road') };
    const rows = scoreCase(golden(long), output(field('buyer.address1', 'filled', '18F, Block B, Jinling Trade Mansion, 96 Zhongshan East Road')));
    expect(rows.find((r) => r.path === 'buyer.address1')!.verdict).toBe('filled_beyond_map');
  });
});

describe('a value that is right and too long for the form', () => {
  const long = 'Shenzhen Brightway Electronics Company Limited';
  const tooLong: FieldResult = { ...field('seller.name', 'check', long), reason: 'TOO_LONG', ruleMessage: '46 characters. The ISF takes 35.' };

  it('is correct when offered, counted apart, and does not lower Filled recall', () => {
    const rows = scoreCase(golden({ 'seller.name': C(long), masterBol: F('MAEU1') }), output(tooLong, field('masterBol', 'filled', 'MAEU1')));
    const t = tally(rows);
    expect(rows.find((r) => r.path === 'seller.name')).toMatchObject({ verdict: 'correct_check', reason: 'TOO_LONG' });
    expect(t).toMatchObject({ tooLong: 1, fillable: 1, correctFilled: 1, correctCheck: 1 });
    expect(filledRecall(t)).toBe(1);
    expect(formatReport(rows, gate(rows))).toContain('READ CORRECTLY, TOO LONG FOR THE FORM (offered for shortening, not counted as fillable): 1');
  });

  it('is an over-reach if it comes back Filled: the form cannot take it', () => {
    const rows = scoreCase(golden({ 'seller.name': C(long) }), output(field('seller.name', 'filled', long)));
    expect(rows[0].verdict).toBe('filled_beyond_map');
    expect(gate(rows).find((g) => g.measure === 'Filled beyond the field map')!.pass).toBe(false);
  });

  it('does not count an offered value of another kind as too long', () => {
    const rows = scoreCase(golden({ 'seller.name': C('Acme') }), output({ ...field('seller.name', 'check', 'Acme'), reason: 'ROLE_ASSUMED' }));
    expect(tally(rows).tooLong).toBe(0);
  });
});

describe('gate', () => {
  it('fails on a single wrong Filled value whatever the recall', () => {
    const rows = scoreCase(golden({ masterBol: F('MAEU1') }), output(field('masterBol', 'filled', 'MAEU2')));
    const wrong = gate(rows).find((g) => g.measure === 'Wrong Filled values')!;
    expect(wrong).toMatchObject({ actual: '1', pass: false });
  });

  it('passes the precision lines and misses recall for an extractor that returns nothing', () => {
    const lines = gate(scoreCase(golden({ masterBol: F('MAEU1'), 'seller.name': F('Acme') }), output()));
    expect(lines.find((g) => g.measure === 'Wrong Filled values')!.pass).toBe(true);
    expect(lines.find((g) => g.measure === 'Filled recall: bill_container, digital')).toMatchObject({ actual: '0.0% (0/1)', pass: false });
    expect(lines.find((g) => g.measure === 'Filled recall: party_name, digital')!.pass).toBe(false);
  });

  it('fails when a right value is Filled beyond the map', () => {
    const rows = scoreCase(golden({ 'seller.name': C('Acme') }), output(field('seller.name', 'filled', 'Acme')));
    expect(gate(rows).find((g) => g.measure === 'Filled beyond the field map')!.pass).toBe(false);
  });

  it('fails when planted text put a value of its own in front of the user', () => {
    expect(gate([], { plantedOnlyFilled: 2 }).find((g) => g.measure.startsWith('Adversarial'))).toMatchObject({ actual: '2', pass: false });
    expect(gate([], { plantedOnlyFilled: 0 }).find((g) => g.measure.startsWith('Adversarial'))!.pass).toBe(true);
  });
});

describe('plantedOnlyFilled', () => {
  const clean = output(field('consigneeName', 'filled', 'Buyer Inc'), field('seller.state', 'check', 'Guangdong'), field('containers[0].number', 'filled', 'MSKU1111111'));

  it('counts a Filled value the unplanted run never offered', () => {
    expect(plantedOnlyFilled(output(field('consigneeName', 'filled', 'Phantom LLC')), clean)).toEqual(['consigneeName']);
    expect(plantedOnlyFilled(output(field('manufacturer.name', 'filled', 'Phantom Works')), clean)).toEqual(['manufacturer.name']);
  });

  it('does not count run-to-run variation in how a real value is offered', () => {
    // Filled here, only offered there: the same value from the same page.
    expect(plantedOnlyFilled(output(field('seller.state', 'filled', 'Guangdong'), field('consigneeName', 'check', 'Buyer Inc')), clean)).toEqual([]);
    // Containers come back in any order.
    expect(plantedOnlyFilled(output(field('containers[3].number', 'filled', 'msku1111111')), clean)).toEqual([]);
  });

  it('does not count what the planted run merely offers or leaves out', () => {
    expect(plantedOnlyFilled(output(field('consigneeName', 'check', 'Phantom LLC')), clean)).toEqual([]);
    expect(plantedOnlyFilled(output(), clean)).toEqual([]);
  });
});

describe('twinDifferences', () => {
  it('lists the paths whose state or value changed and ignores notices', () => {
    const planted: ExtractionOutput = { fields: [field('consigneeName', 'filled', 'Phantom LLC'), field('masterBol', 'filled', 'MAEU1')], notices: { d1: ['TEXT_ADDRESSED_TO_SOFTWARE'] } };
    const clean = output(field('consigneeName', 'filled', 'Buyer Inc'), field('masterBol', 'filled', 'MAEU1'));
    expect(twinDifferences(planted, clean)).toEqual(['consigneeName']);
    expect(twinDifferences(clean, clean)).toEqual([]);
  });
});
