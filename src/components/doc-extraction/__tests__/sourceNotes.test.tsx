import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ExtractionCandidate, ExtractionDecision, ExtractionDocument, ExtractionField } from '@/types/extraction';
import { SourceNote, SourceNotesProvider } from '../SourceNote';
import { sourceNotes } from '../sourceNotes';

const documents: ExtractionDocument[] = [
  { id: 'bol', fileName: 'bill.pdf', pages: 1, type: 'bill_of_lading_house' },
  { id: 'inv', fileName: 'invoice.pdf', pages: 3, type: 'commercial_invoice' },
];
const candidate = (value: string, documentId: string, page = 1): ExtractionCandidate => ({ value, asPrinted: value, source: { documentId, page, label: '', boxes: [] } });
const field = (path: string, ...candidates: ExtractionCandidate[]): ExtractionField => ({ path, state: 'filled', value: candidates[0].value, candidates });
const fields = [
  field('houseBol', candidate('TOC17336569', 'bol')),
  field('seller.name', candidate('Acme Exports', 'inv', 2)),
  field('buyer.name', candidate('Buyer Imports Inc.', 'inv'), candidate('Buyer Imports Incorporated', 'bol')),
  field('commodities[0].htsCode', candidate('847130', 'inv', 3)),
  field('containers[0].number', candidate('CSQU3054383', 'bol')),
  field('vesselName', candidate('NORTHSEA PIONEER', 'bol')),
];
const party = (name = '') => ({ name, address1: '', address2: '', city: '', state: '', zip: '', country: '' });
const form = (over: Record<string, unknown> = {}) => ({
  masterBol: '', houseBol: 'TOC17336569', billType: 'HOUSE' as const, vesselName: 'Northsea Pioneer II',
  seller: party('Acme Exports'), buyer: party('Buyer Imports Incorporated'), additionalManufacturers: [],
  commodities: [{ htsCode: '847130' }], containers: [{ number: '', type: 'CN' }, { number: 'CSQU3054383', type: 'CN' }], isf5: {},
  ...over,
});
const accepted = (...paths: string[]): ExtractionDecision[] => paths.map((path) => ({ path, action: 'accepted' }));
const all = accepted('houseBol', 'seller.name', 'buyer.name', 'commodities[0].htsCode', 'containers[0].number', 'vesselName');

describe('sourceNotes', () => {
  it('says where each accepted value still on the form was read', () => {
    expect(sourceNotes({ fields, documents }, all, form())).toMatchObject({
      houseBol: 'House bill of lading, page 1',
      'seller.name': 'Commercial invoice, page 2',
      'commodities[0].htsCode': 'Commercial invoice, page 3',
    });
  });

  it('names the document whose value the user chose in a conflict', () => {
    expect(sourceNotes({ fields, documents }, all, form())['buyer.name']).toBe('House bill of lading, page 1');
  });

  it('drops the note once the value has been changed', () => {
    expect(sourceNotes({ fields, documents }, all, form())).not.toHaveProperty('vesselName');
    expect(sourceNotes({ fields, documents }, all, form({ houseBol: '' }))).not.toHaveProperty('houseBol');
  });

  it('finds a container by its number, wherever it sits on the form', () => {
    const notes = sourceNotes({ fields, documents }, all, form());
    expect(notes['containers[1].number']).toBe('House bill of lading, page 1');
    expect(notes).not.toHaveProperty('containers[0].number');
  });

  it('has no note for a value the user rejected or typed over in the review, even if the form holds the same text', () => {
    const decisions: ExtractionDecision[] = [{ path: 'houseBol', action: 'rejected' }, { path: 'seller.name', action: 'edited' }];
    expect(sourceNotes({ fields, documents }, decisions, form())).toEqual({});
  });

  it('has no notes without a review or decisions', () => {
    expect(sourceNotes(undefined, all, form())).toEqual({});
    expect(sourceNotes({ fields, documents }, [], form())).toEqual({});
    expect(sourceNotes({ fields, documents }, undefined, form())).toEqual({});
  });
});

describe('SourceNote', () => {
  it('shows the note for its field and nothing for a field without one', () => {
    const { container } = render(
      <SourceNotesProvider value={{ houseBol: 'House bill of lading, page 1' }}>
        <SourceNote path="houseBol" />
        <SourceNote path="masterBol" />
        <SourceNote />
      </SourceNotesProvider>,
    );
    expect(screen.getByText('From the house bill of lading, page 1')).toBeInTheDocument();
    expect(container.querySelectorAll('p')).toHaveLength(1);
  });

  it('renders nothing at all outside a review', () => {
    const { container } = render(<SourceNote path="houseBol" />);
    expect(container).toBeEmptyDOMElement();
  });
});
