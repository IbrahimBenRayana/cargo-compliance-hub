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

const blank = { importerName: '', importerNumber: '', consigneeName: '', consigneeNumber: '', consigneeAddress: { address1: '', address2: '', city: '', state: '', zip: '', country: '' } };
const ACME_ISF = {
  importerName: 'Acme Imports, Inc', importerNumber: '12-3456789', consigneeName: 'Acme Imports, Inc', consigneeNumber: '12-3456789',
  consigneeAddress: { address1: '1 Main St', address2: 'Suite 4', city: 'Los Angeles', state: 'CA', zip: '90001', country: 'US' },
};

describe('an ISF', () => {
  it('takes everything into an empty form, without periods', () => {
    expect(fillIsf(blank, { file: file(), before: null })).toEqual({ form: ACME_ISF, report: { filled: ['importer', 'consignee'], kept: [] } });
  });

  it('leaves what somebody typed', () => {
    const typed = { ...blank, importerName: 'Mine', importerNumber: '55-5555555', consigneeName: 'Shop' };
    expect(fillIsf(typed, { file: file(), before: null })).toEqual({ form: typed, report: { filled: [], kept: ['importer', 'consignee'] } });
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
    const { form } = fillIsf(blank, { file: file({ name: 'A'.repeat(50), address1: '1'.repeat(36), state: 'Ontario', country: 'CA' }), before: null });
    expect(form.importerName).toHaveLength(35);
    expect(form.consigneeAddress).toMatchObject({ address1: '', state: '' });
  });

  it('for a carrier (ISF-5) names the filer', () => {
    expect(fillIsf5({ ISFFilerName: '', ISFFilerNumber: '', bondHolderID: 'x' }, { file: file({ name: 'Acme International Shipping Lines' }), before: null }).isf5)
      .toEqual({ ISFFilerName: 'Acme International Shippi', ISFFilerNumber: '12-3456789', bondHolderID: 'x' });
  });
});

describe('an entry', () => {
  const fill = (draft: ABIDocumentDraft, f = file(), before: ClientFile | null = null, numberId?: string) => fillEntry(draft, { file: f, before, numberId });
  const ACME: ABIDocumentDraft = {
    ior: { number: '12-3456789', name: 'Acme Imports, Inc' }, bond: { type: '8', taxId: '12-3456789', suretyCode: '036' }, payment: { typeCode: 7 },
    entryConsignee: { name: 'Acme Imports, Inc', taxId: '12-3456789', address: '1 Main St', city: 'Los Angeles', state: 'CA', postalCode: '90001', country: 'US' },
  };

  it('takes importer, bond, payment type and consignee, and never answers the U.S. question', () => {
    const { patch, report } = fill({});
    expect(patch).toEqual(ACME);
    expect(patch.ior).not.toHaveProperty('usImporterOfRecord');
    expect(report).toEqual({ filled: ['importer', 'bond', 'payment type', 'consignee'], kept: [] });
  });

  it('writes nothing when everything is there, or was typed', () => {
    expect(fill(ACME)).toEqual({ patch: {}, report: { filled: [], kept: [] } });
    const typed: ABIDocumentDraft = { ior: { number: '55-5555555', name: 'Us' }, bond: { type: '9' }, payment: { typeCode: 1 }, entryConsignee: { city: 'Reno' } };
    expect(fill(typed)).toEqual({ patch: {}, report: { filled: [], kept: ['importer', 'payment type', 'consignee'] } });
  });

  it('another client takes the first one\'s bond, payment type and U.S. answer away', () => {
    const { patch } = fill({ ...ACME, ior: { ...ACME.ior, usImporterOfRecord: true, usIorAttested: true }, payment: { typeCode: 7, periodicStatementMonth: '03', preliminaryStatementDate: '20270301' } }, other, file());
    expect(patch.ior).toEqual({ number: '98-7654321', name: 'Other Co', usImporterOfRecord: undefined, usIorAttested: undefined, ctpatStatus: undefined });
    expect(patch.bond).toEqual({});
    expect(patch.payment).toEqual({ typeCode: undefined, periodicStatementMonth: undefined, preliminaryStatementDate: undefined });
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
