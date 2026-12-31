import { describe, expect, it } from 'vitest';
import { factWords, fieldWords, historyCsv, valueWords, whoDid } from '../historyWords';

describe('fieldWords', () => {
  it.each([
    ['vessel_name', 'Vessel'], ['master_bol', 'Master bill'], ['client_id', 'Client'], ['isf5_data.bookingPartyName', 'Booking party name'],
    ['commodities.2.htsCode', 'Commodities 2, HTS code'],
    ['payload.manifest.1.carrier.vesselName', 'Manifest 1, carrier, vessel name'], ['payload.conveyance', 'Conveyance'],
  ])('%s', (path, words) => expect(fieldWords(path)).toBe(words));
});

describe('valueWords', () => {
  it.each([
    [undefined, 'empty'], ['', 'empty'], [[], 'empty'], [{}, 'empty'], [true, 'yes'], [0, '0'], ['MAEU', 'MAEU'],
    ['2026-12-20', 'Dec 20, 2026'], ['2026-12-20T00:00:00+00:00', 'Dec 20, 2026'],
    [{ zip: '78701', city: 'Austin', name: 'ACME', state: '', address1: '2 Main St' }, 'ACME, 2 Main St, Austin, 78701'], [{ quantity: 2, htsCode: '9503' }, 'quantity 2, HTS code 9503'], [[{ number: 'A1' }, { number: 'B2' }], 'number A1; number B2'],
  ])('%j', (v, words) => expect(valueWords(v)).toBe(words));
});

describe('whoDid', () => {
  const line = { by: 'Ann Broker', via: 'APP' as const, apiKey: null, action: 'filing.updated' };
  it('names the person, the key, CBP or us', () => {
    expect(whoDid(line)).toBe('Ann Broker');
    expect(whoDid({ ...line, via: 'API', apiKey: 'Warehouse' })).toBe('API key Warehouse, made by Ann Broker');
    expect(whoDid({ ...line, via: 'STAFF', by: null })).toBe('MyCargoLens');
    expect(whoDid({ ...line, via: 'SYSTEM', by: null, action: 'cbp.answered' })).toBe('CBP');
    expect(whoDid({ ...line, via: 'SYSTEM', by: null })).toBe('The app');
    expect(whoDid({ ...line, via: null, by: null })).toBe('Someone whose account is gone');
  });
});

it('factWords says the rest in sentences', () => {
  expect(factWords({ facts: { verdict: 'REJECTED' } })).toEqual(['Rejected.']);
  expect(factWords({ facts: { sentAs: 'EMERGENCY', withWarnings: 1, note: 'Truck is waiting' } })).toEqual(['Without approval, as an emergency.', 'Sent with 1 warning on it.', '“Truck is waiting”']);
  expect(factWords({ facts: {} })).toEqual([]);
});

it('historyCsv: one row for each, nothing a spreadsheet would run', () => {
  const csv = historyCsv([{
    id: '1', at: '2026-12-30T10:00:00.000Z', by: '=HYPERLINK("x")', via: 'APP', apiKey: null, action: 'filing.updated', more: 2, facts: { note: 'a, b' },
    about: { kind: 'filing', id: 'f', label: 'HOUSE1' }, changes: [{ field: 'vessel_name', from: 'OLD', to: 'NEW' }],
  }]);
  const [head, row] = csv.split('\r\n');
  expect(head).toBe('\uFEFF"Time (UTC)","Who","Through","What","About","Changes","Details"');
  expect(row).toBe('"2026-12-30T10:00:00.000Z","\'=HYPERLINK(""x"")","App","Filing changed","ISF HOUSE1","Vessel: was OLD, now NEW\nand 2 more changes","“a, b”"');
});
