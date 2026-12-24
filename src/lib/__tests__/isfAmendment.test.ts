import { describe, it, expect } from 'vitest';
import { isfAmendment } from '../isfAmendment';

const seller = { name: 'Old Co', address1: '1 Road', city: 'Ningbo', country: 'CN' };
const base = {
  filingType: 'ISF-10', isfFilerMode: null, masterBol: 'MAEU1', houseBol: 'HLCU1', voyageNumber: '12E', estimatedLading: '2026-12-01',
  seller, commodities: [{ htsCode: '847130', countryOfOrigin: 'CN', description: 'Laptops' }], containers: [{ number: 'MSCU1234567', type: '40' }],
};

describe('isfAmendment', () => {
  it('finds nothing when nothing changed, even where the form fills a key with undefined', () => {
    expect(isfAmendment(base, { ...base, consigneeName: undefined })).toEqual({ edits: {}, changes: [], blocked: [] });
  });

  it('sends only what changed, and shows it as it was and as it will be', () => {
    const r = isfAmendment(base, { ...base, seller: { ...seller, name: 'New Co' } });
    expect(r.edits).toEqual({ seller: { ...seller, name: 'New Co' } });
    expect(r.changes).toEqual([{ label: 'Seller', from: 'Old Co, 1 Road, Ningbo, CN', to: 'New Co, 1 Road, Ningbo, CN', toCbp: true }]);
  });

  it('sends a cleared field as empty, so it does not silently keep its old value', () => {
    const r = isfAmendment(base, { ...base, houseBol: undefined });
    expect(r.edits).toEqual({ houseBol: '' });
    expect(r.changes).toEqual([{ label: 'House bill', from: 'HLCU1', to: '', toCbp: true }]);
  });

  it('refuses to drop what an amendment cannot remove', () => {
    const r = isfAmendment(base, { ...base, estimatedLading: undefined, seller: undefined });
    expect(r.edits).toEqual({});
    expect(r.blocked).toEqual(['Seller', 'Est. lading date']);
  });

  it('says which changes an ISF does not carry', () => {
    const r = isfAmendment(base, { ...base, voyageNumber: '13E', commodities: [{ ...base.commodities[0], description: 'Notebooks' }] });
    expect(r.changes.map((c) => [c.label, c.toCbp])).toEqual([['Voyage', false], ['Commodities', false]]);
    const hts = isfAmendment(base, { ...base, commodities: [{ ...base.commodities[0], htsCode: '847141' }] });
    expect(hts.changes).toMatchObject([{ label: 'Commodities', toCbp: true, from: '847130 CN, Laptops', to: '847141 CN, Laptops' }]);
  });

  it('sends a lone manufacturer with changed lines, so lines stored under it do not block them', () => {
    const manufacturer = [{ ...seller, name: 'Maker' }];
    const commodities = [{ htsCode: '847141', countryOfOrigin: 'CN' }];
    const r = isfAmendment({ ...base, manufacturer }, { ...base, manufacturer, commodities });
    expect(r.edits).toEqual({ commodities, manufacturer });
    expect(r.changes.map((c) => c.label)).toEqual(['Commodities']);
  });

  it('never changes the filing type or who files it: CBP holds the ISF under one filer code', () => {
    expect(isfAmendment(base, { ...base, filingType: 'ISF-5', isfFilerMode: 'CLIENT' }).edits).toEqual({});
  });

  it('changes only the ISF-5 details that were edited and keeps the rest as stored', () => {
    const before = { ...base, filingType: 'ISF-5', isf5Data: { bookingPartyName: 'A', bookingPartyTaxID: '1', bondHolderID: 'derived' } };
    const after = { ...before, isf5Data: { bookingPartyName: 'B', bondHolderID: 'derived' } };
    const r = isfAmendment(before, after, { bookingPartyName: 'A', bookingPartyTaxID: '1', placeOfDelivery: '58023' });
    expect(r.edits).toEqual({ isf5Data: { bookingPartyName: 'B', bookingPartyTaxID: '', placeOfDelivery: '58023' } });
    expect(r.changes.map((c) => c.label)).toEqual(['Booking party name', 'Booking party tax ID']);
  });
});
