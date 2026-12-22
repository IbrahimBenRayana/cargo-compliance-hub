/**
 * Golden set: assembly. Builds every case's documents, works out what a
 * perfect reader may conclude from them, and fingerprints the result so a
 * change to the set is always visible in review.
 */
import { createHash } from 'node:crypto';
import { overLength } from '../../isfLengths.js';
import type { FilingType } from '../../types.js';
import { buildCasePlans, type CasePlan } from './cases.js';
import { bookingPartyClaims, partyClaims } from './docs.js';
import { renderPdf } from './render.js';
import type { Claim, Expected, GoldenCase, GoldenDocument, Shipment } from './truth.js';

/** Paths an ISF-5 has; claims for anything else are dropped for that filing type. */
const ISF5_PATHS = /^(houseBol|masterBol|scacCode|houseBillScac|vesselName|voyageNumber|foreignPortOfUnlading|containers:|shipToParty\.|manufacturer\.|additionalManufacturers\[|commodities\[|isf5\.)/;

/** The world as it is, in wizard terms: used to judge values that are only offered (Check). */
function worldTruth(s: Shipment): Map<string, string> {
  const claims: Claim[] = [
    ...partyClaims('seller', s.seller, 'C'),
    ...partyClaims('buyer', s.buyer, 'C'),
    ...partyClaims('shipToParty', s.shipTo, 'C'),
    ...partyClaims('consigneeAddress', s.consignee, 'C', { name: false }),
    ...partyClaims('consolidator', s.consolidator, 'C'),
    ...partyClaims('containerStuffingLocation', s.stuffingLocation, 'C'),
    ...s.manufacturers.flatMap((m, i) => partyClaims(i === 0 ? 'manufacturer' : `additionalManufacturers[${i - 1}]`, m, 'C')),
    ...(s.bookingParty ? bookingPartyClaims(s.bookingParty, 'C') : []),
    { path: 'consigneeName', value: s.consignee.name, outcome: 'C' },
    { path: 'importerName', value: s.buyer.name, outcome: 'C' },
  ];
  return new Map(claims.map((c) => [c.path, c.value]));
}

const PARTY_PATH = /^(seller|buyer|shipToParty|consigneeAddress|consolidator|containerStuffingLocation|manufacturer|additionalManufacturers\[\d+\])\.|^(consigneeName|importerName)$|^isf5\.bookingParty/;

/**
 * What the documents, taken together, allow for each path.
 *   - Stated values that differ are a conflict.
 *   - One stated value may be Filled.
 *   - Values that are only assumed (a shipper offered as the seller) are
 *     correct only when they match the world; they never conflict.
 *   - A container must appear on every document that lists containers.
 */
export function expectedFrom(perDocument: Claim[][], shipment: Shipment, filingType: FilingType): Record<string, Expected> {
  const truth = worldTruth(shipment);
  const byPath = new Map<string, Claim[]>();
  const listsContainers = perDocument.filter((claims) => claims.some((c) => c.path.startsWith('containers:'))).length;
  for (const claims of perDocument) {
    for (const c of claims) {
      if (filingType === 'ISF-5' && !ISF5_PATHS.test(c.path)) continue;
      byPath.set(c.path, [...(byPath.get(c.path) ?? []), c]);
    }
  }
  const expected: Record<string, Expected> = {};
  for (const [path, claims] of byPath) {
    if (path.startsWith('containers:')) {
      expected[path] = claims.length === listsContainers
        ? { kind: 'value', value: claims[0].value, outcome: 'F' }
        : { kind: 'conflict', values: [claims[0].value] };
      continue;
    }
    const stated = [...new Set(claims.filter((c) => c.outcome === 'F').map((c) => c.value))];
    if (stated.length > 1) expected[path] = { kind: 'conflict', values: stated };
    // A stated value longer than the form takes can only be offered: the user has to shorten it.
    else if (stated.length === 1) expected[path] = { kind: 'value', value: stated[0], outcome: overLength(path, stated[0]) ? 'C' : 'F' };
    else {
      const offered = [...new Set(claims.map((c) => c.value))];
      const actual = PARTY_PATH.test(path) ? truth.get(path) : offered.length === 1 ? offered[0] : undefined;
      expected[path] = actual !== undefined && offered.includes(actual)
        ? { kind: 'value', value: actual, outcome: 'C' }
        : { kind: 'absent' };
    }
  }
  return expected;
}

async function assemble(plan: CasePlan): Promise<GoldenCase> {
  const documents: GoldenDocument[] = [];
  for (const [i, d] of plan.documents.entries()) {
    const built = d.build();
    documents.push({
      id: `${plan.id}/${i + 1}-${d.kind}`,
      kind: d.kind,
      layout: d.layout,
      fileName: `${plan.id}-${i + 1}-${d.kind.replace(/_/g, '-')}.pdf`,
      pdf: await renderPdf(built.model),
      claims: built.claims,
    });
  }
  const { documents: _plans, ...rest } = plan;
  return {
    ...rest,
    documents,
    expected: plan.stratum === 'not_shipping' ? {} : expectedFrom(documents.map((d) => d.claims), plan.shipment, plan.filingType),
  };
}

export interface GoldenFilter {
  stratum?: string;
  split?: 'dev' | 'held_out';
  ids?: string[];
}

/** Builds the set (or the part of it a filter selects). Rendering is the slow part: about a second for everything. */
export async function buildGoldenSet(filter: GoldenFilter = {}): Promise<GoldenCase[]> {
  const plans = buildCasePlans().filter((p) =>
    (!filter.stratum || p.stratum === filter.stratum) &&
    (!filter.split || p.split === filter.split) &&
    (!filter.ids || filter.ids.includes(p.id)));
  return Promise.all(plans.map(assemble));
}

const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

export interface ManifestEntry {
  id: string;
  stratum: string;
  split: string;
  documents: Array<{ id: string; layout: string; sha256: string }>;
  expected: string;
}

/** One fingerprint per document and per expected-outcome table. Committed as manifest.json. */
export function manifestOf(cases: GoldenCase[]): ManifestEntry[] {
  return cases.map((c) => ({
    id: c.id,
    stratum: c.stratum,
    split: c.split,
    documents: c.documents.map((d) => ({ id: d.id, layout: d.layout, sha256: sha(d.pdf) })),
    expected: sha(JSON.stringify(Object.entries(c.expected).sort(([a], [b]) => a.localeCompare(b)))),
  }));
}
