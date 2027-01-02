/** Rows the database tests share: each call makes a new organization, so tests never see each other's data. */
import { randomUUID } from 'node:crypto';
import { prisma } from '../config/database.js';
import { computeEntryCheckDigit } from '../abi-engine/ae/checkDigit.js';
import { entryBody } from '../services/__tests__/fixtures/entryBody.js';

const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
/** Filer codes are unique across organizations: count up from AAA. */
const filerCode = (n: number): string => [n / letters.length ** 2, n / letters.length, n].map((d) => letters[Math.floor(d) % letters.length]).join('');

export async function makeOrg() {
  const org = await prisma.organization.create({ data: { name: 'Test Broker', phone: '2025550100' } });
  const user = await prisma.user.create({
    data: { orgId: org.id, email: `${randomUUID()}@example.test`, passwordHash: 'x', firstName: 'Test', lastName: 'Broker' },
  });
  const cbp = await prisma.orgCbpConfig.create({
    data: { orgId: org.id, filerCode: filerCode(await prisma.orgCbpConfig.count()), serviceCenterApprovedAt: new Date(), inbondApprovedAt: new Date() },
  });
  return { org, user, filerCode: cbp.filerCode! };
}

const party = (name: string, country: string) => ({ name, address1: '1 TEST RD', city: 'TESTVILLE', country });

export async function makeIsf(orgId: string, userId: string, over: Record<string, unknown> = {}) {
  // Its own bill: a second live ISF for one bill needs a reason.
  const houseBol = `TEST${Math.floor(Math.random() * 9e7) + 1e7}`;
  return prisma.filing.create({
    data: {
      orgId, createdById: userId, filingType: 'ISF-10', status: 'draft',
      importerName: 'ACME IMPORTS', importerNumber: '12-3456789', consigneeName: 'ACME IMPORTS', consigneeNumber: '12-3456789',
      masterBol: 'MAEU123456789', houseBol, scacCode: 'MAEU', houseBillScac: 'TEST', bondType: 'continuous',
      seller: party('SELLER CO', 'CN'), buyer: party('BUYER CO', 'US'), shipToParty: party('SHIP TO CO', 'US'),
      containerStuffingLocation: party('STUFFER CO', 'CN'), consolidator: party('CONSOLIDATOR CO', 'CN'),
      manufacturer: [party('MAKER CO', 'CN')], commodities: [{ htsCode: '8507600030', countryOfOrigin: 'CN', description: 'BATTERIES' }],
      containers: [{ number: 'MSKU1234565', type: '40HC' }],
      ...over,
    } as never,
  });
}

export async function makeEntry(orgId: string, userId: string, filer: string, over: Record<string, unknown> = {}) {
  await prisma.htsRateLine.upsert({
    where: { htsNumber: '8507600030' }, update: {},
    create: { htsNumber: '8507600030', description: 'Lithium-ion batteries', indent: 3, isRateLine: true, generalRate: '3.4%', specialRate: '', otherRate: '40%', units: ['No.'], revision: 'test' },
  });
  const seq = String(Math.floor(Math.random() * 9_000_000) + 1_000_000);
  const entryNumber = `${filer}-${seq}-${computeEntryCheckDigit(filer, seq)}`;
  const body = JSON.parse(JSON.stringify(entryBody()));
  // Its own bill: a second live entry for one bill needs a reason.
  body.manifest[0].bill.mBOL = body.manifest[0].bill.hBOL = `MAEU${entryNumber.replace(/\D/g, '').slice(-8)}${String(Math.floor(Math.random() * 1e4)).padStart(4, '0')}`;
  body.manifest[0].invoices[0].items[0].parties.push({ type: 'seller', name: 'SELLER CO', address: '1 TEST RD', city: 'SHENZHEN', country: 'CN' });
  const payload = {
    ...body, entryNumber,
    ior: { ...body.ior, usImporterOfRecord: true, brokerActingAsIor: false, usIorAttestedAt: new Date().toISOString(), usIorAttestedById: userId, usIorAttestedByEmail: 'x@example.test' },
  };
  return prisma.abiDocument.create({
    data: { orgId, userId, status: 'DRAFT', entryType: '01', modeOfTransport: '11', entryNumber, payload, ...over } as never,
  });
}

export async function makeInbond(orgId: string, userId: string, over: Record<string, unknown> = {}) {
  return prisma.inbondFiling.create({
    data: {
      orgId, createdById: userId, status: 'READY', entryType: '61', inbondNumber: '123456782', carrierCode: 'ABCD',
      payload: {
        entryType: '61', inBondNumber: '123456782', carrierCode: 'ABCD', usPortOfDestination: '2704', valueDollars: 25000,
        bondedCarrierId: '12-3456789', btaIndicator: 'N', bills: [{ issuerCode: 'ABCD', billNumber: 'BILL00000001' }],
      },
      ...over,
    } as never,
  });
}

export async function makeAirBill(orgId: string, userId: string, over: Record<string, unknown> = {}) {
  // CBP's air answers are matched on the bill number alone, so every test needs its own.
  const hawbNumber = `HAWB${Math.floor(Math.random() * 1e6)}`;
  const originators = await prisma.orgCbpConfig.count({ where: { airAmsOriginator: { not: null } } });
  await prisma.orgCbpConfig.updateMany({ where: { orgId, airAmsOriginator: null }, data: { airAmsOriginator: `TST${String(originators).padStart(4, '0')}` } });
  return prisma.airHouseWaybill.create({
    data: {
      orgId, createdById: userId, mawbPrefix: '999', mawbSerial: '12345675', hawbNumber,
      payload: {
        originAirport: 'NRT', pieces: 10, weightCode: 'K', weight: '2.125', description: 'WIDGETS',
        shipper: { name: 'Maker Ltd', street: '12 Test Court', city: 'Taipei', country: 'TW' },
        consignee: { name: 'Buyer Inc', street: '2779 High Street', city: 'Los Angeles', country: 'US', postal: '90045', phone: '2025550100' },
      },
      ...over,
    } as never,
  });
}
