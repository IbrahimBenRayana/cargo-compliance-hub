/**
 * Test-only NHTSA adapter: the generality test of the shared PGA engine
 * (FDA PGA spec, task 3). It carries just enough of NHTSA's HS-7 set to
 * rebuild certification scenario 085 (off-road vehicle, box 8) and is not
 * a supported agency.
 */
import type { PgaDataSet } from '../../../abi-engine/pga/builder.js';
import type { PgaAdapter, PgaContactData, PgaDeclaration, PgaPartyData } from '../types.js';

export interface NhtsaStubData {
  tradeName: string;
  model: string;
  vin: string;
  /** PG10 OFFTYP category, e.g. OFF1. */
  offRoadType: string;
  /** PG10 V06, CCYY. */
  modelYear: string;
  importer: PgaPartyData;
  importerContact: PgaContactData;
  /** Certifying individual (role CI). */
  certifier: { name: string; phone?: string };
  /** HS-7 box declared. */
  box: string;
  signedMMDDCCYY: string;
}

function toSets(decl: PgaDeclaration): PgaDataSet[] {
  const d = decl.data as NhtsaStubData;
  const signature = { entityRoleCode: 'CI', declarationCode: 'NH1', declarationCertification: 'Y' as const, dateOfSignature: d.signedMMDDCCYY };
  return [
    {
      kind: 'data',
      agencyCode: 'NHT',
      programCode: decl.program ?? '',
      product: { codes: [] },
      item: { tradeName: d.tradeName, model: d.model, numberQualifier: 'AKG', number: d.vin },
      characteristics: [
        { categoryTypeCode: 'OFFTYP', categoryCode: d.offRoadType },
        { commodityQualifierCode: 'V06', characteristicQualifier: d.modelYear },
      ],
      entities: [
        {
          roleCode: 'IM',
          ...d.importer,
          contacts: [{ qualifier: 'IM', name: d.importerContact.name, telephone: d.importerContact.phone, emailOrFax: d.importerContact.email }],
        },
        { roleCode: 'CI', name: d.certifier.name, contacts: [{ qualifier: 'CI', name: d.certifier.name, telephone: d.certifier.phone }] },
      ],
      conformance: [
        { importersSubstantiatingDocument: 'Y', documentIdentifier: '946', conformanceDeclaration: d.box, ...signature },
        { importersSubstantiatingDocument: 'Y', documentIdentifier: '871', ...signature },
      ],
    },
  ];
}

export const nhtsaStubAdapter: PgaAdapter = {
  agency: 'NHT',
  flags: { NH1: 'may', NH2: 'required' },
  disclaimer: { codes: ['A'], onMayFlag: ['A'] },
  check: () => [],
  toSets,
};
