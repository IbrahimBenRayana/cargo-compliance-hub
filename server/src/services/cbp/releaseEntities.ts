/** The parties CBP needs to release goods, from the entry's own data. Used by a certified summary and by a release of its own. */
import type { AeCargoEntity } from '../../abi-engine/ae/builder.js';
import { wireText } from '../../abi-engine/payload/wireText.js';
import { canonicalImporterNumber } from '../../abi-engine/records/importerNumber.js';
import type { AbiDocumentBody, AbiParty } from '../abi/types.js';

const upper = (v: string | undefined | null) => (v ?? '').trim().toUpperCase();

/** A party by name and address (SE30/35/36, SE50/55/56), or undefined when part of it is missing. */
function namedEntity(code: 'SE' | 'MF', party: AbiParty | undefined): AeCargoEntity | undefined {
  const name = wireText(party?.name).slice(0, 35);
  const street = wireText(party?.address).slice(0, 35);
  const city = wireText(party?.city).slice(0, 35);
  if (!party?.country || !name || !street || !city) return undefined;
  // An ISO subdivision code or nothing: a province's name cut to three letters is neither.
  const subdivision = wireText(party.state);
  return {
    code,
    name,
    addressComponents: [{ qualifier: '15', information: street }],
    geography: {
      city,
      countrySubEntityCode: /^[A-Z0-9]{1,3}$/.test(subdivision) ? subdivision : undefined,
      postalCode: wireText(party.postalCode).replace(/\s/g, '').slice(0, 15) || undefined,
      countryCode: upper(party.country).slice(0, 2),
    },
  };
}

/**
 * Cargo-release entities from the entry's own parties. On the header, the
 * seller by name and address (SE30 Note 2: the identifier route is BY/ST only)
 * and the buyer as the importer's identifier. On each line, its manufacturer:
 * the 47-record MID alone gets SE90 11038 MISSING MANUFACTURER when CBP does
 * not have that MID on file. Never invented: a missing party is missing data.
 */
export function releaseEntities(body: AbiDocumentBody): { header: AeCargoEntity[]; lines: AeCargoEntity[] } | { missing: string } {
  // One entry line per item, in this order (migrateV1ToV2).
  const items = body.manifest?.flatMap((m) => m.invoices?.flatMap((inv) => inv.items ?? []) ?? []) ?? [];
  const seller = namedEntity('SE', items.flatMap((it) => it.parties ?? []).find((p) => p.type === 'seller' && p.name));
  if (!seller) {
    return { missing: 'A seller with name, street, city and country is required to certify the entry for cargo release (SE30-SE36).' };
  }
  const lines: AeCargoEntity[] = [];
  const noMaker: number[] = [];
  const noPostalCode: number[] = [];
  for (const [index, item] of items.entries()) {
    const maker = namedEntity('MF', item.parties?.find((p) => p.type === 'manufacturer' && p.name));
    if (!maker) noMaker.push(index + 1);
    // SE56 Note 1 (UFLPA region alert).
    else if (maker.geography?.countryCode === 'CN' && !/^\d{6}$/.test(maker.geography.postalCode ?? '')) noPostalCode.push(index + 1);
    else lines.push(maker);
  }
  const which = (n: number[]) => (n.length === 1 ? `Line ${n[0]} needs` : `Lines ${n.join(', ')} need`);
  const missing = [
    noMaker.length > 0 && `${which(noMaker)} a manufacturer with name, street, city and country. CBP does not release the goods without it.`,
    noPostalCode.length > 0 && `${which(noPostalCode)} the manufacturer's 6-digit Chinese postal code. CBP requires it for goods made in China.`,
  ].filter(Boolean).join(' ');
  if (missing) return { missing };
  const ior = upper(body.ior?.number);
  if (!ior) return { missing: 'The importer of record number is required.' };
  return { header: [seller, { code: 'BY', identifier: { qualifier: canonicalImporterNumber(ior)?.type ?? 'EI', value: ior } }], lines };
}
