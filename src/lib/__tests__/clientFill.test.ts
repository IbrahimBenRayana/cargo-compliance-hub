import { describe, expect, it } from 'vitest';
import type { ABIDocumentDraft } from '@/api/client';
import type { Bond, Client } from '@/types/client';
import { fillEntry, fillIsf, fillIsf5, numberOn, type ClientFile } from '../clientFill';

const bond = (over: Partial<Bond> = {}) => ({ id: 'b', numberId: 'n1', type: 'CONTINUOUS', activity: '1', suretyCode: '036', status: 'active', ...over }) as Bond;
const file = (over: Partial<Client> = {}, bonds: Bond[] = [bond()]): ClientFile => ({
  client: {
    id: 'acme', name: 'Acme Imports, Inc.', address1: '1 Main St', address2: 'Suite 4', city: 'Los Angeles', state: 'California', postalCode: '90001', country: 'US', paymentType: '7',
    numbers: [{ id: 'n1', number: '12-3456789', numberType: 'EI', nameOnFile: null, isMain: true }, { id: 'n2', number: '12-3456789AB', numberType: 'EI', nameOnFile: 'ACME WEST', isMain: false }],
    contacts: [], ...over,
  } as Client,
  bonds,
});
const other = file({ id: 'other', name: 'Other Co', address1: '9 Side St', address2: null, city: 'Reno', state: 'NV', postalCode: '89501', paymentType: null, numbers: [{ id: 'o1', number: '98-7654321', numberType: 'EI', nameOnFile: null, isMain: true }] }, []);

const fill = (draft: ABIDocumentDraft, f = file(), before: ClientFile | null = null, numberId?: string) => fillEntry(draft, { file: f, before, numberId });
const said = (filled: string[] = [], kept: string[] = []) => ({ filled, kept, emptied: [], left: [] });
const blank = { importerName: '', importerNumber: '', consigneeName: '', consigneeNumber: '', consigneeAddress: { address1: '', address2: '', city: '', state: '', zip: '', country: '' } };
const ACME_ISF = {
  importerName: 'Acme Imports, Inc', importerNumber: '12-3456789', consigneeName: 'Acme Imports, Inc', consigneeNumber: '12-3456789',
  consigneeAddress: { address1: '1 Main St', address2: 'Suite 4', city: 'Los Angeles', state: 'CA', zip: '90001', country: 'US' },
};

describe('an ISF', () => {
  it('takes everything into an empty form, without periods', () => {
    expect(fillIsf(blank, { file: file(), before: null })).toEqual({ form: ACME_ISF, report: said(['importer', 'consignee'], []) });
  });

  it('leaves what somebody typed', () => {
    const typed = { ...blank, importerName: 'Mine', importerNumber: '55-5555555', consigneeName: 'Shop' };
    expect(fillIsf(typed, { file: file(), before: null })).toEqual({ form: typed, report: said([], ['importer', 'consignee']) });
    // A name typed before choosing stays beside the number, and that is said.
    expect(fillIsf({ ...blank, importerName: 'ACME' }, { file: file(), before: null })).toMatchObject({ form: { importerName: 'ACME', importerNumber: '12-3456789' }, report: { kept: ['importer name'] } });
  });

  it('completes the name of a number that is on the file, however it was typed', () => {
    expect(fillIsf({ ...blank, importerNumber: '12-3456789ab' }, { file: file(), before: null }).form).toMatchObject({ importerNumber: '12-3456789ab', importerName: 'ACME WEST', consigneeNumber: '12-3456789AB' });
    expect(numberOn(file().client, '12-345678900')?.id).toBe('n1');
  });

  it('another client replaces what the first one filled in, and nothing typed since', () => {
    expect(fillIsf(ACME_ISF, { file: other, before: file() }).form).toEqual({
      importerName: 'Other Co', importerNumber: '98-7654321', consigneeName: 'Other Co', consigneeNumber: '98-7654321',
      consigneeAddress: { address1: '9 Side St', address2: '', city: 'Reno', state: 'NV', zip: '89501', country: 'US' },
    });
    const moved = { ...ACME_ISF, consigneeAddress: { ...ACME_ISF.consigneeAddress, address1: '2 Dock Rd' } };
    expect(fillIsf(moved, { file: other, before: file() })).toMatchObject({ form: { importerNumber: '98-7654321', consigneeName: 'Acme Imports, Inc', consigneeAddress: { address1: '2 Dock Rd', city: 'Los Angeles' } }, report: { kept: ['consignee'] } });
    // One without a number does not leave the first one's behind.
    expect(fillIsf(ACME_ISF, { file: file({ id: 'new', name: 'New Co', numbers: [] }), before: file() }).form).toMatchObject({ importerName: 'New Co', importerNumber: '', consigneeNumber: '' });
  });

  it('goes over to another number of the same client when asked', () => {
    expect(fillIsf(ACME_ISF, { file: file(), before: null, numberId: 'n2' }).form).toMatchObject({ importerNumber: '12-3456789AB', importerName: 'ACME WEST', consigneeNumber: '12-3456789AB' });
  });

  it('leaves out what does not fit rather than cutting an address', () => {
    const { form, report } = fillIsf(blank, { file: file({ name: 'A'.repeat(50), address1: '1'.repeat(36), state: 'Ontario', country: 'CA' }), before: null });
    expect(form.importerName).toHaveLength(35);
    expect(form.consigneeAddress).toMatchObject({ address1: '', state: '' });
    expect(report.left).toEqual(['street', 'state']);
    expect(fill({}, file({ address2: 'Building 12, Warehouse District' })).report.left).toEqual(['address line 2']);
  });

  it('for a carrier (ISF-5) names the filer', () => {
    const empty = { ISFFilerName: '', ISFFilerLastName: '', ISFFilerNumber: '', bondHolderID: '' };
    const long = file({ name: 'Acme International Shipping Lines' });
    const { isf5 } = fillIsf5(empty, { file: long, before: null });
    expect(isf5).toEqual({ ...empty, ISFFilerName: 'Acme International Shippi', ISFFilerNumber: '12-3456789' });
    // Saved, the empty ones came back as the filer's: they go along with the next client, a typed one stays.
    const saved = { ...isf5, ISFFilerLastName: isf5.ISFFilerName, bondHolderID: '12-3456789' };
    expect(fillIsf5(saved, { file: other, before: long }).isf5).toEqual({ ...empty, ISFFilerName: 'Other Co', ISFFilerNumber: '98-7654321' });
    expect(fillIsf5({ ...saved, bondHolderID: '55-5555555' }, { file: other, before: long }).isf5.bondHolderID).toBe('55-5555555');
    // CBP takes only an EIN here.
    const ani = file({ numbers: [{ id: 'x', number: '261303-12345', numberType: 'ANI', nameOnFile: null, isMain: true }] });
    expect(fillIsf5(empty, { file: ani, before: null }).isf5.ISFFilerNumber).toBe('');
  });
});

describe('an entry', () => {
  const ACME: ABIDocumentDraft = {
    ior: { number: '12-3456789', name: 'Acme Imports, Inc' }, bond: { type: '8', taxId: '12-3456789', suretyCode: '036' }, payment: { typeCode: 7 },
    entryConsignee: { name: 'Acme Imports, Inc', taxId: '12-3456789', address: '1 Main St, Suite 4', city: 'Los Angeles', state: 'CA', postalCode: '90001', country: 'US' },
  };

  it('takes importer, bond, payment type and consignee, and never answers the U.S. question', () => {
    const { patch, report } = fill({});
    expect(patch).toEqual(ACME);
    expect(patch.ior).not.toHaveProperty('usImporterOfRecord');
    expect(report).toEqual({ ...said(['importer', 'bond', 'payment type', 'consignee']), left: [] });
  });

  it('writes nothing when everything is there, or was typed', () => {
    expect(fill(ACME)).toEqual({ patch: {}, report: said([], []) });
    const typed: ABIDocumentDraft = { ior: { number: '55-5555555', name: 'Us' }, bond: { type: '9' }, payment: { typeCode: 1 }, entryConsignee: { city: 'Reno' } };
    expect(fill(typed)).toEqual({ patch: {}, report: said([], ['importer', 'payment type', 'consignee']) });
  });

  it('another client takes the first one\'s bond, payment type and U.S. answer away', () => {
    const { patch, report } = fill({ ...ACME, ior: { ...ACME.ior, usImporterOfRecord: true, usIorAttested: true }, payment: { typeCode: 7, periodicStatementMonth: '03', preliminaryStatementDate: '20270301' } }, other, file());
    expect(patch.ior).toEqual({ number: '98-7654321', name: 'Other Co', usImporterOfRecord: undefined, usIorAttested: undefined, ctpatStatus: undefined });
    // Named as undefined: the form merges what it gets.
    expect(Object.keys(patch.bond!)).toEqual(['type', 'taxId', 'suretyCode']);
    expect(patch.bond).toEqual({});
    expect(report).toMatchObject({ emptied: ['bond', 'payment type'] });
    expect(patch.payment).toEqual({ typeCode: undefined, periodicStatementMonth: undefined, preliminaryStatementDate: undefined });
  });

  it('the statement branch comes from the client with a statement type, and goes with the next client', () => {
    const blankEntry: ABIDocumentDraft = { ior: {}, payment: {} };
    const { patch, report } = fill(blankEntry, file({ statementBranch: 'A1' }));
    expect(patch.payment).toMatchObject({ typeCode: 7, statementBranch: 'A1' });
    expect(report.filled).toContain('statement branch');
    const next = fill({ ...blankEntry, payment: patch.payment }, file({ id: 'west', paymentType: '3', statementBranch: null }), file({ statementBranch: 'A1' }));
    expect(next.patch.payment).toMatchObject({ typeCode: 3, statementBranch: undefined });
  });

  it('a branch someone typed stays, and type 1 has none', () => {
    const typed = fill({ ior: {}, payment: { typeCode: 7, statementBranch: 'Z9' } }, file({ statementBranch: 'A1' }));
    expect(typed.patch.payment).toBeUndefined();
    expect(typed.report.kept).toContain('statement branch');
    expect(fill({ ior: {}, payment: {} }, file({ paymentType: '1', statementBranch: 'A1' })).patch.payment).toEqual({ typeCode: 1 });
  });

  it('a client without a number takes the first one\'s bond away too', () => {
    const { patch, report } = fill(ACME, file({ id: 'new', name: 'New Co', numbers: [] }, []), file());
    expect(patch).toMatchObject({ ior: { number: '', name: 'New Co' } });
    expect(patch.bond).toEqual({});
    expect(report.emptied).toContain('bond');
    // One typed for another importer stays.
    const typed: ABIDocumentDraft = { ior: { number: '55-5555555', name: 'Us' }, bond: { type: '8', taxId: '55-5555555', suretyCode: '211' } };
    expect(fill(typed, other, file()).patch).not.toHaveProperty('bond');
  });

  it('an answer given for the client before goes, also when no number was there yet', () => {
    const nameOnly = file({ id: 'new', name: 'New Co', numbers: [] });
    expect(fill({ ior: { name: 'New Co', number: '', usImporterOfRecord: false } }, other, nameOnly).patch.ior).toEqual({ number: '98-7654321', name: 'Other Co' });
    expect(fill({ ior: { number: '55-5555555', brokerActingAsIor: true, usImporterOfRecord: false } }, nameOnly, file({ id: 'x', numbers: [] })).patch.ior).toEqual({ number: '55-5555555', brokerActingAsIor: true });
    // Without a client before, it was given for this filing.
    expect(fill({ ior: { usImporterOfRecord: false } }).patch.ior).toMatchObject({ usImporterOfRecord: false });
  });

  it('replaces the consignee that came with the ISF of the client before', () => {
    const fromIsf = { ...ACME.entryConsignee, address: '1 Main St, Suite 4', country: 'US' };
    const acme = file({ country: null });
    expect(fill({ ...ACME, entryConsignee: fromIsf }, other, acme).patch.entryConsignee).toMatchObject({ name: 'Other Co', address: '9 Side St' });
  });

  it.each([
    ['ended', [bond({ status: 'ended' })]], ['not started', [bond({ status: 'upcoming' })]], ['for something else', [bond({ activity: '2' })]], ['a single one', [bond({ type: 'SINGLE', status: 'single' })]],
    ['of another number', [bond({ numberId: 'n2' })]], ['two sureties', [bond(), bond({ suretyCode: '211' })]],
  ])('does not fill in a bond that is %s', (_what, bonds) => expect(fill({}, file({}, bonds)).patch).not.toHaveProperty('bond'));

  it('under the broker\'s own number names the client as principal, and leaves importer and bond', () => {
    const { patch, report } = fill({ ior: { number: '55-5555555', name: 'Us', brokerActingAsIor: true } });
    expect(patch.ior).toEqual({ number: '55-5555555', name: 'Us', brokerActingAsIor: true, principalOnPoa: '12-3456789', usIorAttested: undefined });
    expect(patch).not.toHaveProperty('bond');
    expect(report.filled).toEqual(["client's importer number", 'payment type', 'consignee']);
  });
});
